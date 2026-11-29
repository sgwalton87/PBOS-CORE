import copy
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
        self.old = {"metadata": {"generation": 3, "uid": r.UID, "namespace": "211508256780", "resourceVersion": "rv1"},
                    "status": {"observedGeneration": 3, "executionCount": 3, "latestCreatedExecution": {"name": r.PREVIOUS}}}
        self.ready = {"uid": r.UID, "generation": "4", "observedGeneration": "4", "etag": "etag2",
                      "terminalCondition": {"state": "CONDITION_SUCCEEDED"}, "executionCount": 3,
                      "latestCreatedExecution": {"name": r.PREVIOUS}, "template": {"taskCount": 1, "template": {
                          "maxRetries": 0, "serviceAccount": task["serviceAccountName"], "volumes": volumes,
                          "containers": [container]}}}
        self.operation = {"name": r.LOCATION + "/operations/fixture"}
        self.request = Mock(side_effect=[self.old, {}, self.ready, self.operation])

    def start(self):
        return r.update_and_start(self.manifest, self.request, lambda _: None)

    def test_exact_manifest_conditional_update_then_one_etag_bound_start(self):
        self.assertEqual(self.start(), self.operation)
        calls = [c.args for c in self.request.call_args_list]
        self.assertEqual([(c[0], c[1]) for c in calls],
                         [("GET", r.V1), ("PUT", r.V1), ("GET", r.V2), ("POST", r.V2 + ":run")])
        self.assertEqual(calls[1][2]["metadata"]["resourceVersion"], "rv1")
        self.assertEqual(calls[-1][2], {"etag": "etag2"})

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
        self.assertEqual(self.request.call_count, 3)

    def test_task_retry_drift_blocks_launch(self):
        self.ready["template"]["template"]["maxRetries"] = 1
        with self.assertRaisesRegex(ValueError, "read-back mismatch"):
            self.start()
        self.assertEqual(self.request.call_count, 3)

    def test_lost_launch_response_not_retried(self):
        self.request.side_effect = [self.old, {}, self.ready, TimeoutError()]
        with self.assertRaises(TimeoutError):
            self.start()
        self.assertEqual(self.request.call_count, 4)

    def test_operation_readback_and_receipt_are_tied_to_exact_execution(self):
        execution = r.JOB + "-abcde"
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

    def test_wrong_or_unpinned_reader_blocks_start(self):
        env = self.ready["template"]["template"]["containers"][0]["env"]
        reader = next(e for e in env if e["name"] == "PBOS_GITHUB_APP_INSTALLATION_TOKEN")
        self.assertEqual(reader["valueSource"]["secretKeyRef"],
                         {"secret": "mb03-staging-reader-installation-token", "version": "1"})
        env.remove(reader)
        for replacement in ([], [reader, reader], [{"name": reader["name"], "value": "fixture"}],
                            [{"name": reader["name"], "valueSource": {"secretKeyRef": {
                                "secret": "mb03-staging-reader-installation-token", "version": "latest"}}}]):
            with self.subTest(replacement=replacement):
                env.extend(replacement)
                request = Mock(side_effect=[self.old, {}, self.ready])
                with self.assertRaisesRegex(ValueError, "environment"):
                    r.update_and_start(self.manifest, request)
                self.assertEqual(request.call_count, 3)
                for entry in replacement:
                    env.remove(entry)

    def test_writable_state_mount_blocks_start(self):
        state = next(v for v in self.ready["template"]["template"]["volumes"] if v["name"] == "execution-state")
        state["gcs"]["readOnly"] = False
        with self.assertRaisesRegex(ValueError, "storage binding"):
            self.start()
        self.assertEqual(self.request.call_count, 3)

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
