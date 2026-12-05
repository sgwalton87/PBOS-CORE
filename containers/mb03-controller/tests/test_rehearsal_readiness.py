import copy
import hashlib
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

CONTROLLER = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(CONTROLLER))
import rehearsal_readiness as gate


class RehearsalReadinessTest(unittest.TestCase):
    def setUp(self):
        nonce = "964d9946-79c8-4185-bbdf-3594d0a735b5"
        source = "b2c2259d67f30ca068f32cd1889542991f294e42"
        worker = gate.REHEARSAL_WORKER_IMAGE
        self.name = gate.REHEARSAL_JOB + "-read1"
        self.index = json.dumps({"schemaVersion": 2, "mediaType": "application/vnd.oci.image.index.v1+json", "manifests": [{
            "platform": {"os": "linux", "architecture": "amd64"}, "digest": "sha256:" + "c" * 64,
            "mediaType": "application/vnd.oci.image.manifest.v1+json"}]}).encode()
        repository = "us-west1-docker.pkg.dev/pbos-genesis-staging/pbos-executor/mb03-playbook-controller@sha256:"
        self.child = repository + "c" * 64
        image = repository + hashlib.sha256(self.index).hexdigest()
        snapshot = "f" * 64
        env = {**gate.REHEARSAL_PINS, "PBOS_REHEARSAL_STORAGE_ID": nonce, "PBOS_STATE_NAMESPACE": "mb03-rehearsal-" + nonce,
               "PBOS_REHEARSAL_STATE_SHA256": "e" * 64, "PBOS_EXPECTED_NEON_ROLE": gate.REHEARSAL_ROLE,
               "PBOS_EXPECTED_NEON_DATABASE": "mb03_rehearsal_clean", "PBOS_EXPECTED_NEON_BRANCH": "br-rehearsal-fixture",
               "PBOS_EXPECTED_NEON_HOST": "ep-clean-pooler.neon.tech", "PBOS_PLAYBOOK_SOURCE_SHA": source,
               "PBOS_PLAYBOOK_IMAGE": worker, "PBOS_MISSION_EXECUTION_APPROVED": "false",
               "PBOS_REHEARSAL_EXECUTION_APPROVED": "false", "PBOS_DISPOSABLE_AUTHORITY_ID": "a1a47f86-0498-41c8-b91b-ef4afaf325fa",
               "PBOS_DISPATCH_JOURNAL_BUCKET": "pbos-genesis-staging-mb03-rehearsal-journal", "PBOS_EXPECTED_STATE_SET_SHA256": snapshot,
               "PBOS_PPS_MANIFEST_SHA256": "d" * 64, "PBOS_APPROVAL_PUBLIC_KEY_SHA256": "a" * 64,
               "PBOS_PROVIDER_PUBLIC_KEY_SHA256": "b" * 64}
        database = {"name": "PBOS_DATABASE_URL", "valueFrom": {"secretKeyRef": {"name": "mb03-rehearsal-neon", "key": "1"}}}
        mounts, volumes = [], []
        fixture_bucket = "pbos-genesis-staging-mb03-rehearsal"
        for name, path, bucket, prefix in (
                ("execution-state", "/var/lib/pbos-missions", fixture_bucket, f"rehearsals/{nonce}/state"),
                ("evidence-state", "/var/lib/pbos-evidence", fixture_bucket, f"rehearsals/{nonce}/evidence"),
                ("observation-state", "/var/lib/pbos-observation", "pbos-genesis-staging-mb03-observation-state", f"mb03-admission/{snapshot}"),
                ("pps-canon", "/var/run/pbos-canon", "pbos-genesis-staging-mb03-pps", "PPS")):
            mounts.append({"name": name, "mountPath": path})
            volumes.append({"name": name, "csi": {"driver": "gcsfuse.run.googleapis.com", "readOnly": True,
                            "volumeAttributes": {"bucketName": bucket,
                                                 "mountOptions": f"only-dir={prefix},uid=1000,gid=1000,file-mode=0400,dir-mode=0500"}}})
        for name, path, secret, file in (
                ("observation-key", "observation", "mb03-observation-seal-key", "key"),
                ("provider-public-key", "provider-public", "mb03-provider-public-key", "public.pem"),
                ("operator-public-key", "operator", "mb03-rehearsal-operator-public-key", "public.pem")):
            mounts.append({"name": name, "mountPath": f"/var/run/secrets/mb03/{path}", "readOnly": True})
            volumes.append({"name": name, "secret": {"secretName": secret, "items": [{"key": "1", "path": file}]}})
        task = {"serviceAccountName": gate.SERVICE_ACCOUNT, "maxRetries": 0, "timeoutSeconds": "600",
                "containers": [{"image": image, "command": gate.COMMAND, "args": [*gate.ARGS, "--verify-rehearsal-bindings"],
                                "resources": {"limits": {"cpu": "1000m", "memory": "512Mi"}},
                                "env": [{"name": k, "value": v} for k, v in env.items()] + [database],
                                "volumeMounts": mounts}], "volumes": volumes}
        template = {"parallelism": 1, "taskCount": 1, "template": {"spec": task}}
        region = {"cloud.googleapis.com/location": gate.REGION}
        self.runtime = {"run.googleapis.com/execution-environment": "gen2"}
        spec = {"template": {"metadata": {"annotations": self.runtime.copy()}, "spec": template}}
        self.manifest = {"apiVersion": "run.googleapis.com/v1", "kind": "Job", "metadata": {"name": gate.REHEARSAL_JOB}, "spec": spec}
        self.job = copy.deepcopy(self.manifest)
        self.job["metadata"].update(uid="job-uid", generation=3, namespace=gate.STAGING_PROJECT_NUMBER, labels=region)
        self.job["status"] = {"observedGeneration": 3, "conditions": [{"type": "Ready", "status": "True"}],
                              "latestCreatedExecution": {"name": self.name, "completionStatus": "EXECUTION_SUCCEEDED",
                                  "creationTimestamp": "2026-12-03T23:39:59Z", "completionTimestamp": "2026-12-03T23:40:08Z"}}
        self.execution = {"kind": "Execution", "metadata": {"name": self.name, "uid": "execution-uid", "creationTimestamp": "2026-12-03T23:39:59Z", "namespace": gate.STAGING_PROJECT_NUMBER,
            "labels": {**region, "run.googleapis.com/job": gate.REHEARSAL_JOB, "run.googleapis.com/jobUid": "job-uid",
                       "run.googleapis.com/jobGeneration": "3"}}, "spec": copy.deepcopy(template),
            "status": {"succeededCount": 1, "startTime": "2026-12-03T23:40:00Z", "completionTime": "2026-12-03T23:40:08Z",
                       "conditions": [{"type": "Completed", "status": "True"}]}}
        self.execution["metadata"]["annotations"] = self.runtime.copy()
        self.executable_task = self.execution["spec"]["template"]["spec"]
        self.executable_task["containers"][0]["image"] = self.child
        self.receipt = {"schema": gate.SCHEMA, "status": gate.STATUS, "attemptNonce": nonce,
            "execution": f"projects/{gate.PROJECT}/locations/{gate.REGION}/jobs/{gate.REHEARSAL_JOB}/executions/{self.name}",
            "stateNamespace": "mb03-rehearsal-" + nonce, "sourceSha": source, "workerImage": worker, "seedStateSha256": "e" * 64,
            "neonRole": gate.REHEARSAL_ROLE, "neonDatabase": "mb03_rehearsal_clean", "neonBranch": "br-rehearsal-fixture",
            "neonEndpoint": "ep-clean", "journalProtectionVerified": True, "rehearsalQueueHeadVerified": True,
            "rehearsalExecutionAuthorized": False, "missionExecutionAuthorized": False}
        self.entry = {"jsonPayload": self.receipt, "insertId": "readiness-log-1", "timestamp": "2026-12-03T23:40:03Z",
            "resource": {"type": "cloud_run_job", "labels": {"location": gate.REGION, "project_id": gate.PROJECT,
                                                            "job_name": gate.REHEARSAL_JOB}},
            "labels": {"run.googleapis.com/execution_name": self.name, "run.googleapis.com/task_index": "0",
                       "run.googleapis.com/task_attempt": "0"}, "logName": f"projects/{gate.PROJECT}/logs/run.googleapis.com%2Fstdout"}
        self.sha = gate.digest(self.manifest)

    def verify(self, logs=None, index=None):
        return gate.verify_readiness_execution(self.manifest, self.sha, self.job, self.execution,
            [self.entry] if logs is None else logs, self.index if index is None else index)

    def readiness_update_fixture(self):
        manifest = copy.deepcopy(self.manifest)
        manifest["metadata"].update(namespace=gate.STAGING_PROJECT_NUMBER, labels={"cloud.googleapis.com/location": gate.REGION})
        before = copy.deepcopy(self.job)
        before["metadata"].update(uid="485557e6-0c7a-4bfa-9a7c-178a996e7b38", resourceVersion="opaque/base+1=")
        before["status"]["executionCount"] = 1
        previous_container, = before["spec"]["template"]["spec"]["template"]["spec"]["containers"]
        previous_container["image"] = previous_container["image"].split("@", 1)[0] + "@sha256:" + "a" * 64
        after = copy.deepcopy(before)
        after["metadata"].update(generation=4, resourceVersion="opaque/changed+2=")
        after["status"]["observedGeneration"] = 4
        after["spec"] = copy.deepcopy(manifest["spec"])
        return manifest, gate.digest(manifest), before, after

    def test_prepares_reviewed_readiness_replacement_with_opaque_baseline_version(self):
        manifest, sha, before, _ = self.readiness_update_fixture()
        original_manifest, original_job = copy.deepcopy(manifest), copy.deepcopy(before)
        result = gate.prepare_readiness_update(manifest, sha, before)
        replacement = result["replacement"]
        expected = copy.deepcopy(manifest)
        expected["metadata"]["resourceVersion"] = before["metadata"]["resourceVersion"]
        self.assertEqual(replacement, expected)
        verification = result["verification"]
        self.assertEqual(verification["status"], "REHEARSAL_READINESS_UPDATE_PREPARED")
        self.assertEqual(verification["jobUid"], before["metadata"]["uid"])
        self.assertEqual(verification["baselineGeneration"], 3)
        self.assertEqual(verification["executionCount"], 1)
        self.assertEqual(verification["manifestSha256"], sha)
        self.assertEqual(verification["replacementSha256"], gate.digest(expected))
        self.assertEqual(verification["baselineBindingSha256"], gate.readiness_job_binding(before))
        self.assertIs(verification["rehearsalExecutionAuthorized"], False)
        self.assertIs(verification["missionExecutionAuthorized"], False)
        self.assertEqual((manifest, before), (original_manifest, original_job))

    def test_preparation_holds_unready_or_unrelated_baselines_and_invalid_review(self):
        manifest, sha, before, _ = self.readiness_update_fixture()
        for target, fields in ((before["metadata"], {"name": "pbos-mb03-playbook-codex"}),
                               (before["metadata"], {"namespace": "another-project"}),
                               (before["metadata"], {"resourceVersion": ""}),
                               (before["metadata"]["labels"], {"cloud.googleapis.com/location": "us-east1"}),
                               (before["status"], {"observedGeneration": 2}),
                               (before["status"], {"executionCount": True}),
                               (before["status"]["conditions"][0], {"status": "False"}),
                               (before["status"]["latestCreatedExecution"], {"completionStatus": "EXECUTION_RUNNING"})):
            with self.subTest(fields=fields), patch.dict(target, fields), self.assertRaises(gate.HandoffError):
                gate.prepare_readiness_update(manifest, sha, before)
        with self.assertRaisesRegex(gate.HandoffError, "reviewed digest"):
            gate.prepare_readiness_update(manifest, "0" * 64, before)

    def test_preparation_holds_if_top_level_metadata_would_be_discarded(self):
        manifest, sha, before, _ = self.readiness_update_fixture()
        with patch.dict(before["metadata"]["labels"], custom="must-preserve"), \
                self.assertRaisesRegex(gate.HandoffError, "outside the reviewed replacement"):
            gate.prepare_readiness_update(manifest, sha, before)
        annotations = {"run.googleapis.com/secrets": "custom:projects/211508256780/secrets/fixture"}
        with patch.dict(before["metadata"], annotations=annotations), \
                self.assertRaisesRegex(gate.HandoffError, "outside the reviewed replacement"):
            gate.prepare_readiness_update(manifest, sha, before)

    def test_update_preparation_rejects_provider_execution_tokens_even_with_a_matching_digest(self):
        manifest, _, before, _ = self.readiness_update_fixture()
        for field in ("startExecutionToken", "runExecutionToken"):
            with self.subTest(field=field), patch.dict(manifest["spec"], {field: "unexpected-run"}), \
                    self.assertRaises(gate.HandoffError):
                gate.prepare_readiness_update(manifest, gate.digest(manifest), before)

    def test_rejects_reserved_secret_versions_in_both_dedicated_readiness_slots(self):
        reserved = (("mb03-model-broker-admin-credential", "broker"),
                    ("mb03-model-upstream-api-key", "broker"),
                    ("mb03-staging-writer-grant", "Mission 001 custody"),
                    ("mb03-mission-001-recovery-approval", "Mission 001 custody"))
        for secret, purpose in reserved:
            for slot in ("Neon environment", "operator mount"):
                for project in (None, gate.PROJECT, gate.STAGING_PROJECT_NUMBER):
                    with self.subTest(secret=secret, slot=slot, alias_project=project):
                        manifest, _, before, _ = self.readiness_update_fixture()
                        template = manifest["spec"]["template"]
                        task = template["spec"]["template"]["spec"]
                        name = secret if project is None else "rehearsal-secret-alias"
                        if project is not None:
                            template["metadata"]["annotations"]["run.googleapis.com/secrets"] = (
                                f"{name}:projects/{project}/secrets/{secret}")
                        if slot == "Neon environment":
                            database = next(entry for entry in task["containers"][0]["env"] if entry["name"] == "PBOS_DATABASE_URL")
                            database["valueFrom"]["secretKeyRef"]["name"] = name
                        else:
                            operator = next(volume for volume in task["volumes"] if volume["name"] == "operator-public-key")
                            operator["secret"]["secretName"] = name
                        sha = gate.digest(manifest)
                        message = f"Rehearsal readiness credentials must be separate from protected {purpose} secrets"
                        with self.assertRaisesRegex(gate.HandoffError, message):
                            gate.prepare_readiness_update(manifest, sha, before)
                        with self.assertRaisesRegex(gate.HandoffError, message):
                            gate.verify_readiness_execution(manifest, sha, self.job, self.execution, [self.entry], self.index)

    def test_preparation_preserves_an_approved_shared_secret_alias(self):
        manifest, _, before, _ = self.readiness_update_fixture()
        template = manifest["spec"]["template"]
        task = template["spec"]["template"]["spec"]
        observation = next(volume for volume in task["volumes"] if volume["name"] == "observation-key")
        name = observation["secret"]["secretName"]
        observation["secret"]["secretName"] = "reviewed-shared-observation"
        template["metadata"]["annotations"]["run.googleapis.com/secrets"] = (
            f"reviewed-shared-observation:projects/{gate.PROJECT}/secrets/{name}")
        result = gate.prepare_readiness_update(manifest, gate.digest(manifest), before)
        self.assertEqual(result["replacement"]["spec"], manifest["spec"])

    def test_verifies_replacement_and_unchanged_execution_history_before_submission(self):
        manifest, sha, before, after = self.readiness_update_fixture()
        annotations = after["spec"]["template"]["metadata"]["annotations"]
        annotations.update({"run.googleapis.com/client-name": "gcloud",
                            "run.googleapis.com/client-version": "1.2.3"})
        verification = gate.verify_readiness_update(manifest, sha, before, after)
        self.assertEqual(verification["status"], "REHEARSAL_READINESS_UPDATE_VERIFIED")
        self.assertEqual(verification["jobGeneration"], 4)
        self.assertEqual(verification["executionCount"], 1)
        self.assertIs(verification["rehearsalExecutionAuthorized"], False)
        self.assertIs(verification["missionExecutionAuthorized"], False)

    def test_readback_rejects_stale_replaced_or_changed_job_and_execution_history(self):
        manifest, sha, before, after = self.readiness_update_fixture()
        after_container, = after["spec"]["template"]["spec"]["template"]["spec"]["containers"]
        for target, fields in ((after["metadata"], {"uid": "4bfc20f9-6cd1-463b-8db4-168f344ae1ff"}),
                               (after["metadata"], {"resourceVersion": before["metadata"]["resourceVersion"]}),
                               (after["metadata"], {"generation": 3}),
                               (after["status"], {"observedGeneration": 3}),
                               (after["status"], {"executionCount": 2}),
                               (after["status"]["conditions"][0], {"status": "False"}),
                               (after["status"]["latestCreatedExecution"], {"name": gate.REHEARSAL_JOB + "-other"}),
                               (after["status"]["latestCreatedExecution"], {"completionTimestamp": "2026-12-03T23:40:09Z"}),
                               (after_container, {"args": [*gate.ARGS, "--disposable-rehearsal"]})):
            with self.subTest(fields=fields), patch.dict(target, fields), self.assertRaises(gate.HandoffError):
                gate.verify_readiness_update(manifest, sha, before, after)
        with patch.dict(after["metadata"], generation=5), patch.dict(after["status"], observedGeneration=5), \
                self.assertRaises(gate.HandoffError):
            gate.verify_readiness_update(manifest, sha, before, after)
        annotations = {"run.googleapis.com/binary-authorization-breakglass": "unexpected"}
        with patch.dict(after["metadata"], annotations=annotations), \
                self.assertRaisesRegex(gate.HandoffError, "outside the reviewed replacement"):
            gate.verify_readiness_update(manifest, sha, before, after)

    def test_readiness_update_cli_prepares_and_verifies_only_local_job_exports(self):
        manifest, sha, before, after = self.readiness_update_fixture()
        with tempfile.TemporaryDirectory() as directory:
            paths = {name: Path(directory) / f"{name}.json" for name in ("manifest", "before", "after")}
            for name, value in (("manifest", manifest), ("before", before), ("after", after)):
                paths[name].write_text(json.dumps(value), encoding="utf-8")
            command = [sys.executable, "-B", str(CONTROLLER / "rehearsal_readiness.py"),
                       "--manifest", str(paths["manifest"]), "--reviewed-manifest-sha", sha,
                       "--before-job-export", str(paths["before"])]
            for args, expected in (([], gate.prepare_readiness_update(manifest, sha, before)),
                                   (["--after-job-export", str(paths["after"])],
                                    gate.verify_readiness_update(manifest, sha, before, after))):
                with self.subTest(args=args):
                    result = subprocess.run([*command, *args], env={"PATH": directory}, check=True,
                                            capture_output=True, text=True, timeout=10)
                    self.assertEqual(json.loads(result.stdout), expected)

    def test_verifies_resolved_image_and_structured_or_text_stdout(self):
        result = self.verify()
        self.assertEqual(result["receiptSha256"], gate.digest(self.receipt))
        self.assertEqual(result["executionImage"], self.child)
        self.assertEqual(result["executionUid"], "execution-uid")
        self.assertFalse(result["missionExecutionAuthorized"])
        self.assertTrue(result["independentReviewRequired"])
        with patch.dict(self.entry, jsonPayload=None, textPayload=json.dumps(self.receipt)):
            self.assertEqual(self.verify(), result)

    def review_matching_task_change(self, change):
        for job in (self.manifest, self.job):
            change(job["spec"]["template"]["spec"]["template"]["spec"])
        change(self.executable_task)
        self.sha = gate.digest(self.manifest)

    def test_rejects_floating_controller_image_even_in_matching_reviewed_exports(self):
        self.review_matching_task_change(lambda task: task["containers"][0].update(image="example.invalid/controller:latest"))
        with self.assertRaisesRegex(gate.HandoffError, "Unpinned staging readiness controller image"):
            self.verify()

    def test_rejects_injected_execution_credential_even_in_matching_reviewed_exports(self):
        credential = {"name": "PBOS_REHEARSAL_WRITER_GRANT_JSON", "valueFrom": {"secretKeyRef": {"name": "fixture-writer", "key": "1"}}}
        self.review_matching_task_change(lambda task: task["containers"][0]["env"].append(credential))
        with self.assertRaisesRegex(gate.HandoffError, "Unexpected readiness environment or credential reference"):
            self.verify()

    def test_rejects_writable_or_ambiguous_storage_even_in_matching_reviewed_exports(self):
        for change, error in (
                (lambda task: task["volumes"][0]["csi"].update(readOnly=False), "read-only GCS mounts"),
                (lambda task: task["containers"][0]["volumeMounts"][1].update(name="execution-state"), "separate fixture and shared mounts"),
                (lambda task: task["containers"][0]["volumeMounts"][0].update(subPath="redirect"), "writable or redirected"),
                (lambda task: task["volumes"][0]["csi"]["volumeAttributes"].update(bucketName="another-rehearsal-bucket"),
                 "storage routes differ")):
            with self.subTest(error=error):
                self.setUp()
                self.review_matching_task_change(change)
                with self.assertRaisesRegex(gate.HandoffError, error):
                    self.verify()

    def test_requires_matching_cloud_run_lifecycle_times(self):
        latest = self.job["status"]["latestCreatedExecution"]
        for key, value in (("creationTimestamp", "2026-12-03T23:39:59.000000001Z"),
                           ("completionTimestamp", "2026-12-03T23:40:08.000000001Z"),
                           ("completionTimestamp", None)):
            with self.subTest(key=key, value=value), patch.dict(latest, {key: value}), self.assertRaises(gate.HandoffError):
                self.verify()
        after_start = {"creationTimestamp": "2026-12-03T23:40:01Z"}
        with patch.dict(latest, after_start), patch.dict(self.execution["metadata"], after_start), self.assertRaises(gate.HandoffError):
            self.verify()
        with patch.dict(latest, completionTimestamp="2026-12-03T23:40:08.000000+00:00"):
            self.assertEqual(self.verify()["receipt"], self.receipt)

    def test_rejects_coercible_execution_counts_and_spec_drift(self):
        for target, key, invalid in (
            (self.execution["spec"], "parallelism", True),
            (self.execution["spec"], "taskCount", 1.9),
            (self.executable_task, "maxRetries", False),
            (self.execution["status"], "succeededCount", "01"),
            (self.execution["status"], "failedCount", 0.5),
            (self.execution["status"], "cancelledCount", None),
            (self.execution["status"], "retriedCount", False),
            (self.job["spec"]["template"]["spec"], "taskCount", True),
            (self.executable_task["volumes"][0]["csi"], "readOnly", 1),
        ):
            with self.subTest(key=key), patch.dict(target, {key: invalid}), self.assertRaises(gate.HandoffError):
                self.verify()
        with patch.dict(self.execution["status"], succeededCount="1", retriedCount="0"):
            self.assertEqual(self.verify()["receipt"], self.receipt)

    def test_rejects_malformed_counts_even_in_a_reviewed_manifest(self):
        for spec in (self.manifest, self.job):
            spec["spec"]["template"]["spec"]["parallelism"] = True
        self.sha = gate.digest(self.manifest)
        with self.assertRaisesRegex(gate.HandoffError, "Reviewed manifest"):
            self.verify()

    def test_rejects_drift_override_retry_and_unrelated_execution(self):
        task = self.executable_task
        for target, changes, error in (
            (self.manifest["metadata"], {"name": "not-approved"}, "reviewed digest"),
            (self.job["metadata"], {"uid": "different-job"}, "latest successful"),
            (self.execution["metadata"]["labels"], {"run.googleapis.com/jobGeneration": "2"}, "latest successful"),
            (self.execution["status"], {"retriedCount": 1}, "did not complete once"),
            (task["containers"][0], {"args": [*gate.ARGS, "--disposable-rehearsal"]}, "differs from the reviewed manifest"),
            (task["volumes"][0]["csi"], {"readOnly": False}, "differs from the reviewed manifest"),
            (self.execution["metadata"], {"annotations": {**self.runtime, "run.googleapis.com/secrets": "alias:projects/another/secrets/example"}},
             "differs from the reviewed manifest"),
        ):
            with self.subTest(changes=changes), patch.dict(target, changes), self.assertRaisesRegex(gate.HandoffError, error):
                self.verify()
        with self.assertRaisesRegex(ValueError, "index digest mismatch"):
            self.verify(index=self.index + b"\n")

    def test_omitted_client_annotation_cannot_hide_runtime_drift(self):
        self.manifest["spec"]["template"]["metadata"]["annotations"]["run.googleapis.com/client-name"] = "gcloud"
        self.sha = gate.digest(self.manifest)
        job_template = self.job["spec"]["template"]
        self.assertEqual(self.verify()["receipt"], self.receipt)
        with patch.dict(job_template["metadata"]["annotations"], {"run.googleapis.com/vpc-access-connector": "changed"}), \
                self.assertRaisesRegex(gate.HandoffError, "Observed rehearsal job differs"):
            self.verify()

    def test_runtime_policy_must_come_from_the_actual_execution(self):
        key = "run.googleapis.com/network-interfaces"
        for obj in (self.manifest, self.job):
            obj["spec"]["template"]["metadata"]["annotations"][key] = '[{"network":"net","subnetwork":"sub"}]'
        self.sha = gate.digest(self.manifest)
        valid = {**self.runtime, key: '[{ "subnetwork":"sub", "network": "net"}]'}
        meta = self.execution["metadata"]
        with patch.dict(meta, annotations={**valid, "run.googleapis.com/operation-id": "provider-id"}):
            self.assertEqual(self.verify()["receipt"], self.receipt)
        for annotations in ({}, {**valid, "run.googleapis.com/execution-environment": "gen1"}, self.runtime,
                            {**valid, key: '[{"network":"other"}]'}, {**valid, key: None}, {**valid, key: "invalid"},
                            {**valid, key: '[{"network":"net","network":"other"}]'},
                            {**valid, "run.googleapis.com/vpc-access-connector": "other"},
                            {**valid, "run.googleapis.com/vpc-access-egress": "all-traffic"}):
            with self.subTest(annotations=annotations), patch.dict(meta, annotations=annotations), self.assertRaises(gate.HandoffError):
                self.verify()

    def test_rejects_spliced_or_duplicate_receipts(self):
        for target, changes, error in (
            (self.entry["labels"], {"run.googleapis.com/task_attempt": "1"}, "executed task"),
            (self.entry["labels"], {"execution_name": "other"}, "executed task"),
            (self.entry, {"timestamp": "2026-12-03T23:39:01Z"}, "execution window"),
            (self.entry, {"logName": "projects/other/logs/run.googleapis.com%2Fstdout"}, "staging job stdout"),
            (self.receipt, {"seedStateSha256": "f" * 64}, "reviewed bindings"),
            (self.receipt, {"neonDatabase": "pbos_runner"}, "reviewed bindings"),
            (self.receipt, {"neonBranch": "br-another"}, "reviewed bindings"),
            (self.receipt, {"missionExecutionAuthorized": 0}, "reviewed bindings"),
        ):
            with self.subTest(changes=changes), patch.dict(target, changes), self.assertRaisesRegex(gate.HandoffError, error):
                self.verify()
        with self.assertRaisesRegex(gate.HandoffError, "exactly one"):
            self.verify(logs=[self.entry, copy.deepcopy(self.entry)])

    def test_rejects_conflicting_authorization_in_text_marker_and_duplicate_export_fields(self):
        ambiguous = '{"missionExecutionAuthorized":true,' + json.dumps(self.receipt)[1:]
        with patch.dict(self.entry, jsonPayload=None, textPayload=ambiguous), self.assertRaisesRegex(
                gate.HandoffError, "Duplicate JSON field"):
            self.verify()
        with tempfile.TemporaryDirectory() as directory:
            export = Path(directory) / "execution.json"
            export.write_text('{"status":{"failedCount":1,"failedCount":0}}')
            with self.assertRaisesRegex(gate.HandoffError, "Duplicate JSON field"):
                gate.read_review_export(export)

    def test_rejects_a_log_entry_with_both_payload_formats(self):
        with patch.dict(self.entry, textPayload=json.dumps({**self.receipt, "missionExecutionAuthorized": True})):
            with self.assertRaisesRegex(gate.HandoffError, "multiple payload"):
                self.verify()

    def test_cli_checks_only_local_evidence_and_emits_review_digest(self):
        with tempfile.TemporaryDirectory() as directory:
            command = [sys.executable, str(CONTROLLER / "rehearsal_readiness.py"), "--reviewed-manifest-sha", self.sha]
            for name, value in (("manifest", self.manifest), ("job-export", self.job),
                                ("execution-export", self.execution), ("stdout-export", [self.entry])):
                path = Path(directory) / (name + ".json")
                path.write_text(json.dumps(value), encoding="utf-8")
                command.extend(["--" + name, str(path)])
            index = Path(directory) / "image.index"
            index.write_bytes(self.index)
            result = subprocess.run([*command, "--controller-index", str(index)], env={"PATH": directory, "PYTHONDONTWRITEBYTECODE": "1"},
                                    check=True, capture_output=True, text=True, timeout=10)
        self.assertEqual(json.loads(result.stdout), self.verify())

    def test_live_collection_cli_reads_only_the_pinned_job_execution_and_stdout(self):
        job = ["gcloud", "run", "jobs", "describe", gate.REHEARSAL_JOB,
               "--project", gate.PROJECT, "--region", gate.REGION, "--format=json"]
        execution = [*job[:3], "executions", "describe", self.name, *job[5:]]
        expected_report = self.verify()
        with tempfile.TemporaryDirectory() as directory:
            manifest = Path(directory) / "manifest.json"
            manifest.write_text(json.dumps(self.manifest), encoding="utf-8")
            index = Path(directory) / "image.index"
            index.write_bytes(self.index)
            argv = ["rehearsal_readiness.py", "--manifest", str(manifest), "--controller-index", str(index),
                    "--reviewed-manifest-sha", self.sha, "--live-execution", self.receipt["execution"]]
            with patch.object(sys, "argv", argv), patch("builtins.print") as output, patch(
                    "rehearsal_gate.subprocess.check_output", side_effect=[
                        json.dumps(obj).encode() for obj in (self.job, self.execution, [self.entry], self.job)
                    ]) as reads:
                gate.main()
        self.assertEqual(json.loads(output.call_args.args[0]), expected_report)
        first, second, log, last = [call.args[0] for call in reads.call_args_list]
        self.assertEqual((first, second, last), (job, execution, job))
        self.assertEqual(log[:3], ["gcloud", "logging", "read"])
        self.assertIn(f'labels."run.googleapis.com/execution_name"="{self.name}"', log[3])
        self.assertIn(f'logName="projects/{gate.PROJECT}/logs/run.googleapis.com%2Fstdout"', log[3])
        self.assertEqual(log[4:], ["--project=" + gate.PROJECT, "--order=asc", "--limit=1001", "--format=json"])

    def test_live_collection_refuses_bad_local_approval_or_scope_before_provider_reads(self):
        original = self.receipt["execution"]
        readers = {name: Mock(side_effect=AssertionError("Unexpected provider read"))
                   for name in ("read_job", "read_execution", "read_logs")}
        for sha, resource in (("0" * 64, original), (self.sha, self.name),
                              (self.sha, original.replace(gate.PROJECT, "other-project")),
                              (self.sha, original.replace(gate.REHEARSAL_JOB, "pbos-mb03-playbook-codex"))):
            with self.subTest(sha=sha, resource=resource), self.assertRaises(gate.HandoffError):
                gate.collect_readiness_execution(self.manifest, sha, resource, self.index, **readers)
        for reader in readers.values():
            reader.assert_not_called()
        readers["read_job"] = Mock(return_value=self.job)
        with self.assertRaisesRegex(gate.HandoffError, "latest successful"):
            gate.collect_readiness_execution(self.manifest, self.sha, original.replace(self.name, gate.REHEARSAL_JOB + "-other"),
                                             self.index, **readers)
        readers["read_job"].assert_called_once_with("jobs", gate.REHEARSAL_JOB)
        readers["read_execution"].assert_not_called()
        readers["read_logs"].assert_not_called()

    def test_live_collection_refuses_job_drift_after_reading_the_receipt(self):
        for fields, key, value in (
                (("metadata",), "uid", "replaced-job"),
                (("metadata",), "generation", 4),
                (("spec", "template", "spec", "template", "spec"), "timeoutSeconds", "601"),
                (("status",), "executionCount", 9),
                (("status", "latestCreatedExecution"), "name", gate.REHEARSAL_JOB + "-other")):
            after = copy.deepcopy(self.job)
            target = after
            for field in fields:
                target = target[field]
            target[key] = value
            with self.subTest(key=key), self.assertRaisesRegex(gate.HandoffError, "changed during"):
                gate.collect_readiness_execution(self.manifest, self.sha, self.receipt["execution"], self.index,
                    read_job=Mock(side_effect=[self.job, after]), read_execution=Mock(return_value=self.execution),
                    read_logs=Mock(return_value=[self.entry]))

    def test_live_collection_waits_for_stdout_ingestion_and_rechecks_job(self):
        expected = self.verify()
        unrelated = {"textPayload": "controller startup"}
        for after in (self.job, {**self.job, "metadata": {**self.job["metadata"], "generation": 4}}):
            read_job = Mock(side_effect=[self.job, after])
            read_logs = Mock(side_effect=[[], [unrelated], [self.entry]])
            pause = Mock()
            reads = dict(read_job=read_job, read_execution=Mock(return_value=self.execution), read_logs=read_logs,
                         pause=pause, monotonic=lambda: 100)
            if after is self.job:
                self.assertEqual(gate.collect_readiness_execution(self.manifest, self.sha, self.receipt["execution"],
                                                                  self.index, **reads), expected)
            else:
                with self.assertRaisesRegex(gate.HandoffError, "changed during"):
                    gate.collect_readiness_execution(self.manifest, self.sha, self.receipt["execution"], self.index, **reads)
            self.assertEqual([call.args[0] for call in pause.call_args_list], [2, 4])
            self.assertEqual(read_logs.call_count, 3)
            self.assertEqual(read_job.call_count, 2)
            reads["read_execution"].assert_called_once_with(self.name)

    def test_live_collection_does_not_retry_invalid_or_duplicate_stdout(self):
        wrong_task = {**self.entry, "labels": {**self.entry["labels"], "run.googleapis.com/task_attempt": "1"}}
        invalid_marker = {**self.entry, "jsonPayload": {**self.receipt, "seedStateSha256": None}}
        mixed_payload = {**self.entry, "textPayload": "another log payload"}
        for logs, reason in (([wrong_task], "executed task"), ([invalid_marker], "reviewed bindings"),
                             ([self.entry, self.entry], "exactly one"), ([mixed_payload], "multiple payload fields")):
            read_logs = Mock(side_effect=[logs, [self.entry]])
            pause = Mock()
            with self.subTest(reason=reason), self.assertRaisesRegex(gate.HandoffError, reason) as held:
                gate.collect_readiness_execution(self.manifest, self.sha, self.receipt["execution"], self.index,
                    read_job=Mock(return_value=self.job), read_execution=Mock(return_value=self.execution),
                    read_logs=read_logs, pause=pause, monotonic=lambda: 100)
            self.assertNotIsInstance(held.exception, gate.MissingRehearsalStdoutMarker)
            read_logs.assert_called_once()
            pause.assert_not_called()

    def test_live_collection_caps_read_attempts_and_the_total_stdout_window(self):
        for clock, timeouts, delays in ((lambda: 100, [25] * 4, [2, 4, 8]),
                                        (Mock(side_effect=[100, 100, 146, 148, 149]), [25, 2], [2])):
            read_logs = Mock(return_value=[])
            pause = Mock()
            with self.subTest(timeouts=timeouts), self.assertRaisesRegex(gate.MissingRehearsalStdoutMarker, "exactly one"):
                gate.collect_readiness_execution(self.manifest, self.sha, self.receipt["execution"], self.index,
                    read_job=Mock(return_value=self.job), read_execution=Mock(return_value=self.execution),
                    read_logs=read_logs, pause=pause, monotonic=clock)
            self.assertEqual([call.kwargs["timeout"] for call in read_logs.call_args_list], timeouts)
            self.assertEqual([call.args[0] for call in pause.call_args_list], delays)

    def test_readiness_cli_does_not_mix_live_and_local_exports(self):
        base = ["rehearsal_readiness.py", "--manifest", "manifest.json", "--reviewed-manifest-sha", self.sha]
        live = ["--live-execution", self.receipt["execution"]]
        for args in ([*live, "--job-export", "job.json"], [*live, "--execution-export", "execution.json"],
                     [*live, "--stdout-export", "stdout.json"], ["--job-export", "job.json"]):
            with self.subTest(args=args), patch.object(sys, "argv", [*base, *args]), patch.object(
                    sys, "stderr"), self.assertRaises(SystemExit) as held:
                gate.main()
            self.assertEqual(held.exception.code, 2)


if __name__ == "__main__":
    unittest.main()
