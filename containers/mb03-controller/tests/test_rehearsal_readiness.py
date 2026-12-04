import copy
import hashlib
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

CONTROLLER = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(CONTROLLER))
import rehearsal_readiness as gate


class RehearsalReadinessTest(unittest.TestCase):
    def setUp(self):
        nonce = "964d9946-79c8-4185-bbdf-3594d0a735b5"
        source = "b2c2259d67f30ca068f32cd1889542991f294e42"
        worker = "vcr.vercel.com/pbos-genesis/the-playbook/pbos-mb03-playbook-worker@sha256:" + "b" * 64
        self.name = gate.REHEARSAL_JOB + "-read1"
        self.index = json.dumps({"schemaVersion": 2, "mediaType": "application/vnd.oci.image.index.v1+json", "manifests": [{
            "platform": {"os": "linux", "architecture": "amd64"}, "digest": "sha256:" + "c" * 64,
            "mediaType": "application/vnd.oci.image.manifest.v1+json"}]}).encode()
        repository = "us-west1-docker.pkg.dev/pbos-genesis-staging/pbos-executor/mb03-playbook-controller@sha256:"
        self.child = repository + "c" * 64
        image = repository + hashlib.sha256(self.index).hexdigest()
        env = {"PBOS_REHEARSAL_STORAGE_ID": nonce, "PBOS_STATE_NAMESPACE": "mb03-rehearsal-" + nonce,
               "PBOS_REHEARSAL_STATE_SHA256": "e" * 64, "PBOS_EXPECTED_NEON_ROLE": gate.REHEARSAL_ROLE,
               "PBOS_EXPECTED_NEON_DATABASE": "mb03_rehearsal_clean", "PBOS_EXPECTED_NEON_BRANCH": "br-rehearsal-fixture",
               "PBOS_EXPECTED_NEON_HOST": "ep-clean-pooler.neon.tech", "PBOS_PLAYBOOK_SOURCE_SHA": source,
               "PBOS_PLAYBOOK_IMAGE": worker, "PBOS_MISSION_EXECUTION_APPROVED": "false",
               "PBOS_REHEARSAL_EXECUTION_APPROVED": "false"}
        task = {"serviceAccountName": gate.SERVICE_ACCOUNT, "maxRetries": 0, "timeoutSeconds": "600",
                "containers": [{"image": image, "command": gate.COMMAND, "args": [*gate.ARGS, "--verify-rehearsal-bindings"],
                                "env": [{"name": k, "value": v} for k, v in env.items()]}],
                "volumes": [{"name": "state", "csi": {"readOnly": True}}]}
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

    def test_verifies_resolved_image_and_structured_or_text_stdout(self):
        result = self.verify()
        self.assertEqual(result["receiptSha256"], gate.digest(self.receipt))
        self.assertEqual(result["executionImage"], self.child)
        self.assertEqual(result["executionUid"], "execution-uid")
        self.assertFalse(result["missionExecutionAuthorized"])
        self.assertTrue(result["independentReviewRequired"])
        with patch.dict(self.entry, jsonPayload=None, textPayload=json.dumps(self.receipt)):
            self.assertEqual(self.verify(), result)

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


if __name__ == "__main__":
    unittest.main()
