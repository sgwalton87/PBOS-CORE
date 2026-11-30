import copy
import hashlib
import importlib.util
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch


DIRECTORY = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("readiness", DIRECTORY / "verify-existing-readiness.py")
r = importlib.util.module_from_spec(spec)
spec.loader.exec_module(r)


class TestExistingReadiness(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name) / "job.yaml"
        pinned = DIRECTORY.parents[1] / "infra/mb03/job.recovery-package.review-only.yaml"
        self.path.write_bytes(pinned.read_bytes())
        self.manifest = r.load_manifest(self.path)
        task = self.manifest["spec"]["template"]["spec"]["template"]["spec"]
        container = copy.deepcopy(task["containers"][0])
        for entry in container["env"]:
            if "valueFrom" in entry:
                ref = entry.pop("valueFrom")["secretKeyRef"]
                entry["valueSource"] = {"secretKeyRef": {"secret": ref["name"], "version": ref["key"]}}
        volumes = []
        for volume in task["volumes"]:
            if "csi" in volume:
                attrs = volume["csi"]["volumeAttributes"]
                volumes.append({"name": volume["name"], "gcs": {"bucket": attrs["bucketName"],
                                "readOnly": True, "mountOptions": attrs["mountOptions"].split(",")}})
            else:
                secret = volume["secret"]
                volumes.append({"name": volume["name"], "secret": {"secret": secret["secretName"],
                                "items": [{"version": i["key"], "path": i["path"]} for i in secret["items"]]}})
        self.old = {"metadata": {"generation": 5, "uid": r.UID, "namespace": "211508256780", "resourceVersion": "rv1"},
                    "status": {"observedGeneration": 5, "executionCount": 6, "latestCreatedExecution": {"name": r.PREVIOUS}}}
        self.ready = {"uid": r.UID, "generation": "6", "observedGeneration": "6", "etag": "etag2",
                      "terminalCondition": {"state": "CONDITION_SUCCEEDED"}, "executionCount": 6,
                      "latestCreatedExecution": {"name": r.PREVIOUS}, "template": {"taskCount": 1, "template": {
                          "maxRetries": 0, "serviceAccount": task["serviceAccountName"], "volumes": volumes,
                          "containers": [container]}}}
        self.operation = {"name": r.LOCATION + "/operations/fixture"}
        self.access = {"permissions": ["run.jobs.runWithOverrides", "run.executions.get"]}
        self.request = Mock(side_effect=[self.old, self.access, {}, self.ready, self.operation])

    def start(self):
        return r.update_and_start(self.manifest, self.request, lambda _: None)

    def test_exact_manifest_conditional_update_then_one_etag_bound_start(self):
        self.assertEqual(self.start(), self.operation)
        calls = [c.args for c in self.request.call_args_list]
        self.assertEqual([(c[0], c[1]) for c in calls],
                         [("GET", r.V1), ("POST", r.V2 + ":testIamPermissions"), ("PUT", r.V1), ("GET", r.V2), ("POST", r.V2 + ":run")])
        self.assertEqual(calls[2][2]["metadata"]["resourceVersion"], "rv1")
        self.assertEqual(calls[-1][2], {"etag": "etag2", "overrides": {"containerOverrides": [
            {"env": [{"name": "PBOS_GITHUB_APP_INSTALLATION_TOKEN", "valueSource": {
                "secretKeyRef": {"secret": "mb03-staging-reader-installation-token", "version": "2"}}}]}]}})

    def test_override_permission_checked_before_replacement(self):
        self.access["permissions"].remove("run.jobs.runWithOverrides")
        with self.assertRaisesRegex(ValueError, "permissions"):
            self.start()
        self.assertEqual(self.request.call_count, 2)

    def test_manifest_pins_active_trust_and_no_job_level_github_credentials(self):
        task = self.manifest["spec"]["template"]["spec"]["template"]["spec"]
        env = {entry["name"]: entry for entry in task["containers"][0]["env"]}
        self.assertFalse(any("GITHUB" in name for name in env))
        self.assertEqual(env["PBOS_MISSION_EXECUTION_APPROVED"]["value"], "false")
        self.assertEqual(env["PBOS_APPROVAL_PUBLIC_KEY_PEM"]["valueFrom"]["secretKeyRef"]["key"], "2")
        public = next(v for v in task["volumes"] if v["name"] == "operator-public-key")
        self.assertEqual(public["secret"]["items"], [{"key": "2", "path": "public.pem"}])

    def test_tampered_manifest_rejected(self):
        self.path.write_bytes(self.path.read_bytes() + b" ")
        with self.assertRaisesRegex(ValueError, "digest mismatch"):
            r.load_manifest(self.path)

    def test_updated_generation_cannot_be_replayed(self):
        self.old["metadata"]["generation"] = 4
        with self.assertRaisesRegex(ValueError, "has moved"):
            self.start()
        self.assertEqual(self.request.call_count, 1)

    def test_concurrent_execution_blocks_launch(self):
        self.ready["executionCount"] = 4
        with self.assertRaisesRegex(ValueError, "read-back mismatch"):
            self.start()
        self.assertEqual(self.request.call_count, 4)

    def test_task_retry_drift_blocks_launch(self):
        self.ready["template"]["template"]["maxRetries"] = 1
        with self.assertRaisesRegex(ValueError, "read-back mismatch"):
            self.start()
        self.assertEqual(self.request.call_count, 4)

    def test_lost_launch_response_not_retried(self):
        self.request.side_effect = [self.old, self.access, {}, self.ready, TimeoutError()]
        with self.assertRaises(TimeoutError):
            self.start()
        self.assertEqual(self.request.call_count, 5)

    def test_operation_readback_and_receipt_are_tied_to_exact_execution(self):
        execution = r.JOB + "-abcde"
        self.ready["template"]["template"]["containers"][0]["env"].append(r.reader_override())
        response = {"name": r.LOCATION + "/jobs/" + r.JOB + "/executions/" + execution, "succeededCount": 1,
                    "taskCount": 1, "template": self.ready["template"]["template"]}
        get = Mock(return_value={**self.operation, "done": True, "response": response})
        self.assertEqual(r.verify_execution(self.operation, self.manifest, get, lambda _: None), execution)
        get.assert_called_once_with("GET", "/v2/" + self.operation["name"])
        receipt = dict(status="MISSION_001_JOURNAL_READ_VERIFIED", missionId="MB03-MISSION-001",
                       reservationHttp=404, siblingHttp=403, missionExecutionAuthorized=False)
        with patch.object(r.subprocess, "check_output", return_value=json.dumps([{"jsonPayload": receipt}])) as logs:
            self.assertEqual(r.read_receipt(execution), receipt)
            self.assertIn(f'execution_name"="{execution}"', logs.call_args.args[0][3])
        for change in ({"missionId": "MB03-MISSION-002"}, {"status": "READY_FOR_SEPARATE_SIGNED_APPROVAL"},
                       {"reservationHttp": 200}, {"siblingHttp": 404}, {"missionExecutionAuthorized": True}):
            invalid = json.dumps([{"textPayload": json.dumps({**receipt, **change})}])
            with self.subTest(change=change), patch.object(r.subprocess, "check_output", return_value=invalid), \
                 patch.object(r.time, "sleep"), self.assertRaisesRegex((RuntimeError, ValueError), "receipt unavailable"):
                r.read_receipt(execution)

    def test_execution_accepts_only_pinned_image_or_its_linux_amd64_manifest(self):
        task = copy.deepcopy(self.ready["template"]["template"])
        container = task["containers"][0]
        container["env"].append(r.reader_override())
        index = container["image"]
        repository = index.split("@")[0]
        child = repository + "@sha256:36b9dc179dcb1e32792a7cfb24dd28de390330ef4b8ac874631d7054c2d9d56e"
        name = r.JOB + "-cmgds"
        operation = {**self.operation, "done": True, "response": {
            "name": r.LOCATION + "/jobs/" + r.JOB + "/executions/" + name,
            "taskCount": 1, "succeededCount": 1, "template": task}}
        for image in (index, child):
            container["image"] = image
            self.assertEqual(r.verify_execution(operation, self.manifest, Mock()), name)
        for image in (repository + "@sha256:" + "a" * 64, child.replace(repository, "other/repo"),
                      repository + "@sha256:f7e1f157ef83908669ebbe4adb8a487a7ddefe9831ff85bd01b702ff0acdb29e",
                      repository + ":latest"):
            with self.subTest(image=image), self.assertRaisesRegex(ValueError, "image"):
                container["image"] = image
                r.verify_execution(operation, self.manifest, Mock())
        container["image"] = child
        task["maxRetries"] = 1
        with self.assertRaisesRegex(ValueError, "task"):
            r.verify_execution(operation, self.manifest, Mock())

    def test_index_evidence_is_checked_offline_before_update(self):
        evidence = self.path.with_name("index.json")
        evidence.write_bytes(r.REVIEWED_INDEX.read_bytes() + b" ")
        with patch.object(r, "REVIEWED_INDEX", evidence), self.assertRaisesRegex(ValueError, "index digest"):
            r.load_manifest(self.path)

    def test_ambiguous_or_missing_linux_amd64_image_is_rejected(self):
        index = json.loads(r.REVIEWED_INDEX.read_bytes())
        child = index["manifests"][0]
        evidence = self.path.with_name("index.json")
        for descriptors in ([], [child, child]):
            raw = json.dumps({**index, "manifests": descriptors}).encode()
            evidence.write_bytes(raw)
            image = "repo/controller@sha256:" + hashlib.sha256(raw).hexdigest()
            with self.subTest(count=len(descriptors)), patch.object(r, "REVIEWED_INDEX", evidence), \
                 self.assertRaisesRegex(ValueError, "single Linux AMD64"):
                r.execution_image(image)

    def test_job_template_still_requires_exact_reviewed_index(self):
        container = self.ready["template"]["template"]["containers"][0]
        container["image"] = container["image"].split("@")[0] + (
            "@sha256:36b9dc179dcb1e32792a7cfb24dd28de390330ef4b8ac874631d7054c2d9d56e")
        with self.assertRaisesRegex(ValueError, "image"):
            self.start()
        self.assertEqual(self.request.call_count, 4)

    def test_wrong_or_unpinned_reader_blocks_start(self):
        env = self.ready["template"]["template"]["containers"][0]["env"]
        reader = r.reader_override()
        for replacement in ([], [reader, reader], [{"name": r.READER_ENV, "value": "fixture"}],
                            [r.reader_override("other-project")],
                            [dict(reader, valueSource={"secretKeyRef": {"secret": r.READER, "version": "latest"}})]):
            with self.subTest(replacement=replacement):
                actual = copy.deepcopy(self.ready["template"]["template"])
                actual["containers"][0]["env"].extend(replacement)
                expected = self.manifest["spec"]["template"]["spec"]["template"]["spec"]
                with self.assertRaisesRegex(ValueError, "reader|environment"):
                    r.verify_task_bindings(actual, expected, executed=True)
        env.append(reader)
        with self.assertRaisesRegex(ValueError, "environment"):
            self.start()

    def test_writable_state_mount_blocks_start(self):
        state = next(v for v in self.ready["template"]["template"]["volumes"] if v["name"] == "execution-state")
        state["gcs"]["readOnly"] = False
        with self.assertRaisesRegex(ValueError, "storage binding"):
            self.start()
        self.assertEqual(self.request.call_count, 4)

    def test_recovery_receipt_rejects_drift_in_every_field(self):
        execution = r.JOB + "-abcde"
        receipt = dict(r.RECOVERY_RECEIPT)
        for field, expected in receipt.items():
            bad = {**receipt, field: 0 if expected is False else "different"}
            with self.subTest(field=field), patch.object(r.time, "sleep"), patch.object(
                    r.subprocess, "check_output", return_value=json.dumps([{"jsonPayload": bad}])), \
                    self.assertRaisesRegex((ValueError, RuntimeError), "receipt unavailable"):
                r.read_receipt(execution, r.RECOVERY_RECEIPT)
        record = [{"textPayload": json.dumps({**receipt, "extra": "fixture-only"})}]
        with patch.object(r.subprocess, "check_output", return_value=json.dumps(record)) as logs:
            self.assertEqual(r.read_receipt(execution, r.RECOVERY_RECEIPT), receipt)
            self.assertIn(f'execution_name"="{execution}"', logs.call_args.args[0][3])

    def test_operation_cannot_report_previous_execution_as_new(self):
        response = {"name": r.LOCATION + "/jobs/" + r.JOB + "/executions/" + r.PREVIOUS,
                    "succeededCount": 1, "taskCount": 1}
        with self.assertRaisesRegex(ValueError, "Unexpected readiness execution"):
            r.verify_execution({**self.operation, "done": True, "response": response}, self.manifest, Mock())

    def test_workflow_pin_matches_manifest_and_cannot_auto_dispatch(self):
        workflow = (DIRECTORY.parents[1] / ".github/workflows/mb03-playbook-controller-image.yml").read_text()
        gate = workflow.split("\n  update-existing-readiness:\n")[1].split("\n  publish-staging-image:")[0]
        for guard in ("github.event_name == 'workflow_dispatch'", "github.ref == 'refs/heads/main'",
                      "github.run_attempt == '1'", "!inputs.publish_image_source_sha",
                      "environment: pbos-genesis-staging", "inputs.readiness_manifest_sha256 == '" + r.MANIFEST_SHA + "'"):
            self.assertIn(guard, gate)
        self.assertNotIn("secrets versions", gate)
