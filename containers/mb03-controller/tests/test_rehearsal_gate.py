import base64
import copy
import hashlib
import json
import sys
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import rehearsal_gate as gate
import recovery_custodian as custody


class RehearsalGateTest(unittest.TestCase):
    def setUp(self):
        run = "projects/pbos-genesis-staging/locations/us-west1/jobs/fixture/executions/fixture-abc"
        self.pins = {"jobGeneration": "41", "jobSpecSha256": "a" * 64}
        self.receipt = {"schema": "pbos.mb03.disposable-rehearsal.v1", "missionId": "MB03-MISSION-001",
            "status": "PASS", "execution": run, "verifiedAt": "2026-12-03T00:00:00Z",
            "expiresAt": "2026-12-04T00:00:00Z", "checks": {
                name: {"execution": run, "evidenceSha256": "b" * 64} for name in gate.CHECKS},
            "draftHead": "a" * 40, "checkoutSha": "a" * 40, "draftCount": 1, "changedFileCount": 1,
            "lostAcknowledgmentEvidenceSha256": "b" * 64, "differences": [], "plannedDeployment": self.pins}
        contract = dict.fromkeys(gate.PATH_PINS, "fixture")
        contract["upstreamVersion"] = "3"
        self.receipt["missionContract"] = {**contract, **dict.fromkeys(gate.SUBSTITUTIONS, "planned")}
        self.receipt["observedContract"] = {**contract, **dict.fromkeys(gate.SUBSTITUTIONS, "disposable")}
        self.receipt["differences"] = [{"field": field, "kind": kind, "mission": "planned", "test": "disposable"}
                                       for field, kind in sorted(gate.SUBSTITUTIONS.items())]
        self.now = gate.timestamp("2026-12-03T01:00:00Z")

    def verify(self, receipt, pins=None, author=gate.REVIEWER, body=None):
        review = {"id": 12, "user": {"id": author}, "issue_url": gate.ISSUE,
                  "body": body or "Independently verified MB-03 rehearsal PASS " + gate.digest(receipt)}
        gate.check({"receipt": receipt, "reviewComment": 12}, review, pins or self.pins, self.now)

    def test_pass_and_change_after_pass(self):
        self.verify(self.receipt)
        with self.assertRaisesRegex(gate.HandoffError, "jobGeneration"):
            self.verify(self.receipt, dict(self.pins, jobGeneration="42"))

    def test_transcript_cannot_relabel_an_unexercised_path(self):
        for field in gate.PATH_PINS:
            receipt = copy.deepcopy(self.receipt)
            receipt["observedContract"][field] = "alternative"
            with self.subTest(field=field), self.assertRaisesRegex(gate.HandoffError, field):
                self.verify(receipt)
        for field in gate.SUBSTITUTIONS:
            receipt = copy.deepcopy(self.receipt)
            receipt["observedContract"][field] = "planned"
            with self.subTest(field=field), self.assertRaisesRegex(gate.HandoffError, field):
                self.verify(receipt)

    def test_fail_closed(self):
        for changes, error in (({"status": "FAIL"}, "PASS"), ({"expiresAt": "2026-12-02T00:00:00Z"}, "expired"),
            ({"draftCount": 2}, "draft"), ({"checkoutSha": "c" * 40}, "commit"),
            ({"checks": {}}, "Missing"), ({"differences": [{"kind": "command"}]}, "difference")):
            with self.subTest(changes=changes), self.assertRaisesRegex(gate.HandoffError, error):
                self.verify(dict(self.receipt, **changes))
        other = copy.deepcopy(self.receipt)
        other["checks"]["brokerStream"]["execution"] += "-other"
        with self.assertRaisesRegex(gate.HandoffError, "brokerStream"):
            self.verify(other)
        for args in ({"author": 1}, {"body": "PASS"}):
            with self.assertRaisesRegex(gate.HandoffError, "Independent review"):
                self.verify(self.receipt, **args)

    def test_missing_receipt_before_key_check(self):
        with patch.object(gate.subprocess, "run", return_value=Mock(returncode=128)), \
                self.assertRaisesRegex(gate.HandoffError, "Missing independently verified"):
            custody.RecoveryCustody(None, None).preflight()

    def test_change_between_preflight_and_signer(self):
        c = custody.RecoveryCustody(None, None)
        with patch.object(c, "preflight"), patch.object(c, "check_publication"), patch.object(c, "approved", return_value=True), \
                patch.object(custody.writer, "preflight_access_token"), \
                patch.object(custody, "require_passing_rehearsal", side_effect=gate.HandoffError("brokerRevision changed")), \
                patch.object(custody.subprocess, "check_output") as signer, self.assertRaisesRegex(gate.HandoffError, "brokerRevision"):
            c.confirm({}, {"expires_at": "2099-12-01T00:00:00Z"}, "fixture")
        signer.assert_not_called()

    def test_independent_github_readback_checks_actual_workflow_checkout_and_unique_draft(self):
        receipt = copy.deepcopy(self.receipt)
        receipt["observedContract"]["repositoryId"] = str(gate.FIXTURE_ID)
        receipt["missionContract"]["repositoryId"] = "1273877600"
        receipt.update(ciRunId=10, draftNumber=1, writerBotId=123, ciRunAttempt=1)
        repo = {"id": gate.FIXTURE_ID}
        head, branch = receipt["draftHead"], "pbos/mission-MB03-MISSION-001"
        pr = {"number": 1, "user": {"id": 123, "type": "Bot"},
              "body": f"Disposable rehearsal execution {receipt['execution']}\nWorker evidence SHA-256 " + "b" * 64,
              "draft": True, "state": "open", "head": {"repo": repo, "sha": head, "ref": branch},
              "base": {"repo": repo, "sha": gate.FIXTURE_BASE, "ref": "main"}}
        run = {"id": 10, "repository": repo, "event": "workflow_dispatch", "workflow_id": 439358392,
               "path": gate.CI_FILE, "head_sha": head, "head_branch": branch, "status": "completed",
               "conclusion": "success", "run_attempt": 1}
        jobs = {"total_count": 1, "jobs": [{"id": 20, "name": "Verify exact disposable proposal", "status": "completed",
            "conclusion": "success", "run_id": 10, "run_attempt": 1, "head_sha": head}]}
        evidence = [repo, [pr], run, {"sha": gate.CI_BLOB}, jobs, run]
        gate.verify_github(receipt, Mock(side_effect=evidence))
        for index, value in ((1, [pr, pr]), (1, [dict(pr, body="different execution")]),
                             (1, [dict(pr, user={"id": 456, "type": "Bot"})]), (2, dict(run, head_sha="b"*40)), (3, {"sha": "b"*40}),
                             (4, {"total_count": 0, "jobs": []}), (4, {"total_count": 1, "jobs": [dict(jobs["jobs"][0], run_attempt=2)]}),
                             (5, dict(run, run_attempt=2))):
            altered = list(evidence)
            altered[index] = value
            with self.subTest(index=index), self.assertRaises(gate.HandoffError):
                gate.verify_github(receipt, Mock(side_effect=altered))

        def hidden_draft(endpoint):
            if "/pulls?" in endpoint:
                return [pr] if "base=main" in endpoint else [pr, dict(pr, number=2)]
            return next(responses)

        responses = iter([repo, run, {"sha": gate.CI_BLOB}, jobs, run])
        with self.assertRaisesRegex(gate.HandoffError, "exactly one"):
            gate.verify_github(receipt, hidden_draft)

    def test_pin_change_during_github_readback_blocks_signature(self):
        packet = {"receipt": self.receipt, "reviewComment": 12}
        review = {"id": 12, "user": {"id": gate.REVIEWER}, "issue_url": gate.ISSUE,
                  "body": "Independently verified MB-03 rehearsal PASS " + gate.digest(self.receipt)}
        current = dict(self.pins)

        def read_github(_receipt):
            current["jobGeneration"] = "42"

        with patch.object(gate, "load_packet", return_value=packet), patch.object(gate, "gh_json", return_value=review), \
                patch.object(gate, "deployment", side_effect=lambda: dict(current)), patch.object(gate.time, "time", return_value=self.now), \
                patch.object(gate, "verify_execution"), patch.object(gate, "verify_github", side_effect=read_github), self.assertRaisesRegex(gate.HandoffError, "jobGeneration"):
            gate.require_passing_rehearsal()

    def test_execution_readback_binds_attempt_runtime_and_pinned_child_image(self):
        index = json.dumps({"schemaVersion": 2, "mediaType": "application/vnd.oci.image.index.v1+json", "manifests": [{
            "platform": {"os": "linux", "architecture": "amd64"}, "digest": "sha256:" + "f" * 64,
            "mediaType": "application/vnd.oci.image.manifest.v1+json"}]}).encode()
        repository = "us-west1-docker.pkg.dev/pbos-genesis-staging/pbos-executor/mb03-playbook-controller@sha256:"
        container = {"command": ["/entry"], "args": ["controller", "--fixture"], "image": repository + "f" * 64,
                     "env": [{"name": e, "value": "fixture"} for e in ("PBOS_PLAYBOOK_IMAGE", "PBOS_CODEX_BINARY_SHA256",
                         "PBOS_WORKER_MODEL", "PBOS_MODEL_ORIGIN", "PBOS_VERCEL_SANDBOX_TEAM_ID", "PBOS_VERCEL_SANDBOX_PROJECT_ID")]}
        receipt = copy.deepcopy(self.receipt)
        nonce = "964d9946-79c8-4185-bbdf-3594d0a735b5"
        container["env"].append({"name":"PBOS_SUCCESSOR_OWNER_NONCE", "value":nonce})
        receipt.update(attemptNonce=nonce, executionUid="exec-uid", executionJobUid="rehearsal-uid", executionJobGeneration="2",
                       controllerIndexBase64=base64.b64encode(index).decode())
        receipt["plannedDeployment"]["jobUid"] = "mission-uid"
        receipt["observedContract"].update(controllerImage=repository + hashlib.sha256(index).hexdigest(),
            controllerEntrypoint=gate.digest({k: container[k] for k in ("command","args")}))
        labels = {"cloud.googleapis.com/location": "us-west1", "run.googleapis.com/job": "fixture",
                  "run.googleapis.com/jobUid": "rehearsal-uid", "run.googleapis.com/jobGeneration": "2"}
        task = {"serviceAccountName": "fixture", "maxRetries": 0, "containers": [container]}
        status = {"succeededCount": 1, "conditions": [{"type": "Completed", "status": "True"}],
                  "startTime": "2026-12-02T23:58:30Z", "completionTime": "2026-12-02T23:59:00Z"}
        execution = {"kind":"Execution", "metadata":{"name": "fixture-abc", "namespace":"211508256780",
                     "uid":"exec-uid", "labels":labels}, "spec": {"parallelism":1, "taskCount":1, "template":{"spec":task}}, "status":status}
        lookup = Mock(return_value=execution)
        gate.verify_execution(receipt, lookup)
        lookup.assert_called_once_with("fixture-abc")
        for obj, change, error in ((execution["metadata"], {"uid":"another"}, "UID"),
                (labels, {"run.googleapis.com/job": "pbos-mb03-playbook-readiness"}, "resource"),
                (receipt["plannedDeployment"], {"jobUid":"rehearsal-uid"}, "resource"),
                (task, {"maxRetries":1}, "complete once"), (status, {"failedCount":1}, "complete once"),
                (status, {"completionTime":"2026-12-04T00:00:00Z"}, "complete once"),
                (task, {"serviceAccountName":"different"}, "identity"), (container, {"args":["--boot"]}, "command"),
                (container, {"image":repository + "b" * 64}, "Linux image"),
                (receipt, {"controllerIndexBase64":"e30="}, "index"), (receipt, {"attemptNonce":"5ee562e8-d436-42ea-a442-093240c21971"}, "nonce"),
                (container, {"env":container["env"][1:]}, "workerImage")):
            with self.subTest(change=change), patch.dict(obj, change), self.assertRaisesRegex(gate.HandoffError, error):
                gate.verify_execution(receipt, lookup)
