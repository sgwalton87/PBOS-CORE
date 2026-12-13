import base64
import copy
import hashlib
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import rehearsal_gate as gate
import recovery_custodian as custody


class RehearsalGateTest(unittest.TestCase):
    def setUp(self):
        # Offline provider-signed fixture; only the synthetic public key and envelopes are retained.
        self.worker = json.loads((Path(__file__).parent / "fixtures/rehearsal-worker-shutdown.json").read_text())
        run = "projects/pbos-genesis-staging/locations/us-west1/jobs/pbos-mb03-playbook-rehearsal/executions/pbos-mb03-playbook-rehearsal-abc"
        self.pins = {"providerAuthorityId": "reviewed-authority", "providerPublicKeySha256": self.worker["providerPublicKeySha256"], "providerId": self.worker["providerId"], "jobGeneration": "41", "jobSpecSha256": "a" * 64, "brokerAdminVersion": "1",
                     "controllerEntrypoint": "a" * 64, "rehearsalControllerEntrypoint": "b" * 64}
        self.pins["controllerRuntimePolicySha256"] = gate.digest({
            "annotations": {"run.googleapis.com/execution-environment": "gen2"}, "timeoutSeconds": "600", "container": {}})
        self.receipt = {"schema": "pbos.mb03.disposable-rehearsal.v1", "missionId": "MB03-MISSION-001",
            "status": "PASS", "execution": run, "verifiedAt": "2026-12-03T00:00:00Z",
            "executionUid": "exec-uid", "attemptNonce": "964d9946-79c8-4185-bbdf-3594d0a735b5",
            "executionStartedAt": "2026-12-02T23:58:40Z",
            "seedStateSha256": "a" * 64,
            "expiresAt": "2026-12-04T00:00:00Z", "checks": {
                name: {"execution": run, "evidenceSha256": "b" * 64} for name in gate.CHECKS},
            "draftNumber": 1, "writerBotId": gate.REHEARSAL_WRITER_BOT_ID, "draftHead": "a" * 40, "checkoutSha": "a" * 40, "draftCount": 1, "changedFileCount": 1,
            "lostAcknowledgmentEvidenceSha256": "b" * 64, "differences": [], "plannedDeployment": self.pins}
        contract = dict.fromkeys(gate.PATH_PINS, "fixture")
        contract.update(self.worker["pins"])
        contract["upstreamVersion"] = "3"
        contract["brokerRevision"] = gate.BROKER + "-00003-fixture"
        self.receipt["missionContract"] = {**contract, **dict.fromkeys(gate.SUBSTITUTIONS, "planned")}
        self.receipt["observedContract"] = {**contract, **dict.fromkeys(gate.SUBSTITUTIONS, "disposable")}
        self.receipt["missionContract"]["controllerEntrypoint"] = self.pins["controllerEntrypoint"]
        self.receipt["observedContract"]["controllerEntrypoint"] = self.pins["rehearsalControllerEntrypoint"]
        self.receipt["differences"] = [{"field": field, "kind": kind, "mission": self.receipt["missionContract"][field],
                                        "test": self.receipt["observedContract"][field]}
                                       for field, kind in sorted(gate.SUBSTITUTIONS.items())]
        result, execution, archive, logs, revision = self.broker_exports()
        self.receipt["workerShutdownProof"] = {"archive": self.worker["archive"], "providerPublicKeyPem": self.worker["providerPublicKeyPem"]}
        self.receipt["checks"]["workerShutdown"]["evidenceSha256"] = gate.digest(self.worker["archive"]["value"]["disposal"])
        self.receipt["checks"]["workerEdit"]["evidenceSha256"] = result["workerEvidenceSha256"]
        self.receipt["brokerStreamProof"] = gate.prepare_broker_stream_proof(result, execution, archive, logs, revision)
        self.receipt["checks"]["brokerStream"]["evidenceSha256"] = gate.digest(self.receipt["brokerStreamProof"])
        retirement = gate.prepare_secret_version_retirement(run, result["attemptNonce"], execution, self.secret_exports())
        self.receipt["secretVersionRetirementProof"] = retirement
        self.receipt["secretVersionRetirementProofSha256"] = gate.digest(retirement)
        _, _, _, proof = self.ack_fixture()
        self.receipt["lostAcknowledgmentProof"] = proof
        self.receipt["lostAcknowledgmentEvidenceSha256"] = gate.digest(proof)
        self.now = gate.timestamp("2026-12-03T01:00:00Z")

    def test_live_cloud_run_exports_reject_duplicate_fields(self):
        for read, args in ((gate.describe, ("jobs", gate.REHEARSAL_JOB)),
                           (gate.describe_execution, (gate.REHEARSAL_JOB + "-abc",))):
            with self.subTest(read=read.__name__), patch.object(
                    gate.subprocess, "check_output", return_value=b'{"status":{"failedCount":1,"failedCount":0}}'), \
                    self.assertRaisesRegex(gate.HandoffError, "Duplicate JSON field"):
                read(*args)

    def ephemeral_env(self, *, drill=False):
        prefix = "fixture-drill" if drill else "fixture-rehearsal"
        return [
            {"name": "PBOS_REHEARSAL_WRITER_GRANT_JSON", "valueFrom": {
                "secretKeyRef": {"name": prefix + "-writer", "key": "4"}}},
            {"name": "PBOS_VERCEL_SANDBOX_TOKEN", "valueFrom": {
                "secretKeyRef": {"name": prefix + "-vercel", "key": "2"}}},
        ]

    def clean_neon_env(self):
        return [{"name": key, "value": value} for key, value in (
            (gate.NEON_DATABASE_ENV, gate.CLEAN_REHEARSAL_DATABASE), (gate.NEON_BRANCH_ENV, "br-clean-fixture"),
            ("PBOS_EXPECTED_NEON_HOST", "ep-clean-fixture-pooler.neon.tech"), ("PBOS_EXPECTED_NEON_ROLE", gate.REHEARSAL_ROLE))]

    def secret_exports(self):
        return [{"name": f"projects/{gate.PROJECT}/secrets/fixture-rehearsal-vercel/versions/2", "state": "DESTROYED"},
                {"name": "projects/211508256780/secrets/fixture-rehearsal-writer/versions/4", "state": "DISABLED"}]

    def broker_exports(self):
        receipt = self.receipt
        result = {key: receipt[key] for key in ("execution", "attemptNonce", "executionStartedAt", "seedStateSha256")}
        source = "b2c2259d67f30ca068f32cd1889542991f294e42"
        worker_id = "vercel-pbos-canary-01"
        binding = self.worker["archive"]["value"]["binding"]
        archive = json.dumps(self.worker["archive"], sort_keys=True, separators=(",", ":")).encode()
        result.update(writerBotId=gate.REHEARSAL_WRITER_BOT_ID, draft={"url": f"https://github.com/{gate.FIXTURE_REPO}/pull/1", "number": 1,
                      "headSha": receipt["draftHead"], "baseSha": gate.FIXTURE_BASE, "branch": gate.FIXTURE_BRANCH, "fileOperation": "modified"},
                      schema="pbos.mb03.disposable-rehearsal-result.v1", status="REHEARSAL_DRAFT_PUBLISHED",
                      stopReason="INDEPENDENT_VERIFICATION_REQUIRED", missionExecutionAuthorized=False, certificationGranted=False,
                      checkpointSha256="c" * 64, workerEvidenceSha256=hashlib.sha256(archive).hexdigest(),
                      modelBindingSha256=gate.digest(binding))
        env = [{"name": key, "value": value} for key, value in (
            ("PBOS_MISSION_EXECUTION_APPROVED", "false"), ("PBOS_REHEARSAL_EXECUTION_APPROVED", "true"),
            ("PBOS_REHEARSAL_STORAGE_ID", result["attemptNonce"]), ("PBOS_PLAYBOOK_SOURCE_SHA", source),
            ("PBOS_REHEARSAL_STATE_SHA256", receipt["seedStateSha256"]),
            ("PBOS_WORKER_ID", worker_id), ("PBOS_PROVIDER_AUTHORITY_ID", binding["authorityId"]), ("PBOS_REHEARSAL_WRITER_BOT_ID", str(gate.REHEARSAL_WRITER_BOT_ID)))]
        env.extend({"name": gate.CONTROLLER_ENV_PINS[k], "value": v} for k, v in self.worker["pins"].items())
        env.append({"name": "PBOS_PROVIDER_PUBLIC_KEY_SHA256", "value": self.worker["providerPublicKeySha256"]})
        env.append({"name": "PBOS_PROVIDER_ID", "value": self.worker["providerId"]})
        env.extend(self.ephemeral_env())
        task = {"maxRetries": 0, "containers": [{"args": [gate.REHEARSAL_CONTROLLER_MODE], "env": env}]}
        execution = {"kind": "Execution",
                     "metadata": {"name": receipt["execution"].split("/")[-1], "namespace": "211508256780",
                                  "uid": receipt["executionUid"], "labels": {"cloud.googleapis.com/location": gate.REGION,
                                                                            "run.googleapis.com/job": gate.REHEARSAL_JOB}},
                     "spec": {"taskCount": 1, "parallelism": 1, "template": {"spec": task}},
                     "status": {"succeededCount": 1, "conditions": [{"type": "Completed", "status": "True"}],
                                "startTime": "2026-12-02T23:58:30Z", "completionTime": "2026-12-02T23:59:00Z"}}
        revision = receipt["observedContract"]["brokerRevision"]
        logs = [{"timestamp": f"2026-12-02T23:58:5{ordinal}Z", "insertId": f"fixture-log-{ordinal}",
                 "logName": f"projects/{gate.PROJECT}/logs/run.googleapis.com%2Fstdout",
                 "labels": {"instanceId": "same-broker-instance"},
                 "resource": {"type": "cloud_run_revision", "labels": {"project_id": gate.PROJECT, "location": gate.REGION,
                             "service_name": gate.BROKER, "revision_name": revision, "configuration_name": gate.BROKER}},
                 "jsonPayload": {"event": gate.BROKER_STREAM_EVENT, "bindingSha256": result["modelBindingSha256"],
                                 "responseOrdinal": ordinal}} for ordinal in (1, 2)]
        return result, execution, archive, logs, revision

    def ack_fixture(self):
        with patch.dict(self.receipt, execution=self.receipt["execution"] + "drill", executionUid="drill-uid",
                        attemptNonce="2185a508-4b87-4610-8898-6d3fc7833d27"):
            result, obj, *_ = self.broker_exports()
        result["draft"].update(number=2, branch=gate.DRILL_BRANCH, url=f"https://github.com/{gate.FIXTURE_REPO}/pull/2")
        container = obj["spec"]["template"]["spec"]["containers"][0]
        container["command"] = ["fixture-entry"]
        obj["spec"]["template"]["spec"]["serviceAccountName"] = "fixture-identity"
        container["image"] = "us-west1-docker.pkg.dev/pbos-genesis-staging/pbos-executor/mb03-playbook-controller@sha256:" + "c" * 64
        container["env"] = [entry for entry in container["env"] if entry["name"] not in gate.EPHEMERAL_CREDENTIAL_ENV]
        container["env"].extend(self.ephemeral_env(drill=True))
        container["env"].append({"name": "PBOS_REHEARSAL_DRAFT_ACK_DRILL", "value": "withhold-one-create-response"})
        result["draft"]["creationAcknowledgment"] = "RECOVERED_BY_READ_BACK"
        result["draftAckDrill"] = {"createAttempts": 1, "recovered": dict(result["draft"]),
                                   "withheld": {"number": 2, "head": result["draft"]["headSha"], "requestId": "TEST:123"}}
        entry = {"jsonPayload": result, "insertId": "fixture-ack", "timestamp": obj["status"]["completionTime"],
                 "logName": f"projects/{gate.PROJECT}/logs/run.googleapis.com%2Fstdout",
                 "resource": {"type": "cloud_run_job", "labels": {"project_id": gate.PROJECT, "location": gate.REGION,
                                                                    "job_name": gate.REHEARSAL_JOB}},
                 "labels": {"execution_name": obj["metadata"]["name"], "task_index": "0", "task_attempt": "0"}}
        return result, obj, entry, gate.draft_ack_proof(result["execution"], obj, [entry])

    def test_ack_drill_requires_exact_original_response_recovered_draft_and_task(self):
        result, obj, entry, proof = self.ack_fixture()
        resource = result["execution"]
        trial = result["draftAckDrill"]
        for target, changes in ((trial, {"createAttempts": True}), (trial, {"createAttempts": 2}),
                (trial["withheld"], {"number": 3}), (trial["withheld"], {"head": "f" * 40}),
                (trial["withheld"], {"requestId": ""}), (trial["recovered"], {"number": 99}),
                (result["draft"], {"creationAcknowledgment": None}), (entry["labels"], {"task_attempt": "1"}),
                (result, {"execution": resource + "2"}), (entry, {"timestamp": "2027-01-01T00:00:00Z"})):
            with self.subTest(changes=changes), patch.dict(target, changes), self.assertRaises(gate.HandoffError):
                gate.draft_ack_proof(resource, obj, [entry])
        with self.assertRaises(gate.HandoffError):
            gate.draft_ack_proof(resource, obj, [entry, entry])
        with patch.object(gate, "read_fixture_draft", return_value=(1, proof["draftHead"])), self.assertRaisesRegex(
                gate.HandoffError, "GitHub inventory"):
            gate.inspect_draft_ack(resource, read=lambda _: obj, logs=lambda *_: [entry], api=Mock())
        with patch.object(gate, "read_fixture_draft", return_value=(2, proof["draftHead"])):
            self.assertEqual(gate.inspect_draft_ack(resource, read=lambda _: obj, logs=lambda *_: [entry], api=Mock()), proof)
        numeric_resource = resource.replace(f"projects/{gate.PROJECT}/", f"projects/{gate.STAGING_PROJECT_NUMBER}/", 1)
        api = Mock()
        with patch.object(gate, "read_fixture_draft", return_value=(2, proof["draftHead"])) as read_draft:
            self.assertEqual(gate.inspect_draft_ack(numeric_resource, read=lambda _: obj, logs=lambda *_: [entry], api=api), proof)
            read_draft.assert_called_once_with(resource, proof["workerEvidenceSha256"], proof["writerBotId"], api,
                                               gate.recorded_destination(gate.FIXTURE_BASE, None, True))
        with self.assertRaisesRegex(gate.HandoffError, "controller result identity"):
            gate.draft_ack_proof(numeric_resource, obj, [entry])

    def test_attempt_scoped_drill_binds_signed_nonce_mode_and_pinned_base(self):
        result, obj, entry, _ = self.ack_fixture()
        destination = gate.attempt_destination(result["attemptNonce"], ack_drill=True)
        result["draft"].update(baseSha=destination.base_sha, branch=destination.branch)
        result["draftAckDrill"]["recovered"] = dict(result["draft"])
        proof = gate.draft_ack_proof(result["execution"], obj, [entry])
        self.assertEqual(proof["fixtureBaseSha"], destination.base_sha)
        for branch in (gate.DRILL_BRANCH, destination.branch.replace("ack-drill", "full"),
                       gate.attempt_destination("3b7f8248-63c4-4a35-ae12-190ca22543d6", True).branch):
            with self.subTest(branch=branch), patch.dict(result["draft"], branch=branch), self.assertRaises(gate.HandoffError):
                gate.draft_ack_proof(result["execution"], obj, [entry])

    def a1_ack_fixture(self):
        result, obj, entry, _ = self.ack_fixture()
        result["attemptNonce"] = gate.A1_ATTEMPT
        destination = gate.attempt_destination(gate.A1_ATTEMPT, True)
        result["draft"].update(baseSha=destination.base_sha, branch=destination.branch)
        result["draftAckDrill"]["recovered"] = dict(result["draft"])
        container = obj["spec"]["template"]["spec"]["containers"][0]
        container["env"] = [e for e in container["env"] if e["name"] not in gate.EPHEMERAL_CREDENTIAL_ENV]
        next(e for e in container["env"] if e["name"] == "PBOS_REHEARSAL_STORAGE_ID")["value"] = gate.A1_ATTEMPT
        obj["metadata"]["labels"]["run.googleapis.com/jobGeneration"] = "27"
        result["a1Custody"] = {"manifestSha256": "a"*64, "packageSha256": "b"*64,
                               "credentialRefsSha256": "4a3b4f0e9da0c36b646d24ffff63a0aee914283100872745f41c07f62904b7ad"}
        root = "projects/pbos-genesis-staging/secrets/mb03-rehearsal-"
        summary = {"schema": "pbos.mb03.a1.retrospective-summary.v1", "manifestSha256": "a"*64, "packageSha256": "b"*64,
                   "execution": result["execution"], "executionUid": obj["metadata"]["uid"],
                   "operation": "projects/pbos-genesis-staging/locations/us-west1/operations/fixture",
                   "writerRef": root+"writer-grant/versions/11", "sandboxRef": root+"vercel-token/versions/12",
                   "taskSha256": "c"*64, "generation": "27", "image": container["image"],
                   "correlation": "OBSERVED_SUCCEEDED", "revoked": False, "nonceConsumed": True, "leaseActive": False,
                   "workerEvidenceSha256": result["workerEvidenceSha256"], "startedAt": "2026-12-02T23:58:55Z",
                   "originalCollectionAt": "2026-12-02T23:59:30Z", "packageVerified": True}
        return result, obj, entry, summary

    def test_a1_full_requires_own_execution_and_deferred_credentials(self):
        result, obj, entry, summary = self.a1_ack_fixture()
        result.pop("draftAckDrill")
        result["attemptNonce"] = gate.A1_FULL
        result["draft"]["branch"] = gate.attempt_destination(gate.A1_FULL, False).branch
        container = obj["spec"]["template"]["spec"]["containers"][0]
        next(e for e in container["env"] if e["name"] == "PBOS_REHEARSAL_STORAGE_ID")["value"] = gate.A1_FULL
        with self.assertRaisesRegex(gate.HandoffError, "execution mode"):
            gate.require_rehearsal_execution_mode(container, gate.A1_FULL)
        container["env"] = [e for e in container["env"] if e["name"] != "PBOS_REHEARSAL_DRAFT_ACK_DRILL"]
        started, completed = gate.completed_rehearsal_execution(result["execution"], obj)
        broker = {"publication": gate.controller_publication(result, container),
                  "executionStartedAt": result["executionStartedAt"], "controllerResultSha256": gate.digest(result),
                  "workerEvidenceSha256": result["workerEvidenceSha256"]}
        receipt = dict(execution=result["execution"], attemptNonce=gate.A1_FULL, a1Retrospective=summary,
                       verifiedAt=summary["originalCollectionAt"], brokerStreamProof=broker)
        with patch.object(gate, "drill_stdout", return_value=[entry]):
            def versions():
                return gate.full_credential_versions(receipt, obj, container, started, completed)
            self.assertEqual(versions(), gate.a1_credential_versions(summary))
            for change in ({"executionUid":"wrong"}, {"leaseActive":True}, {"writerRef":summary["sandboxRef"]}):
                with patch.dict(summary, change), self.assertRaises(gate.HandoffError):
                    versions()
            with patch.dict(broker, controllerResultSha256="0"*64), self.assertRaises(gate.HandoffError):
                versions()
            with patch.dict(receipt, a1Retrospective=None), self.assertRaises(gate.HandoffError):
                versions()
        exports = [dict(name=summary[key], state="DISABLED") for key in ("writerRef", "sandboxRef")]
        def prepare():
            return gate.prepare_secret_version_retirement(result["execution"], gate.A1_FULL, obj, exports,
                                                          a1_summary=summary, controller_result=result)
        self.assertEqual(len(prepare()["versions"]), 2)
        with patch.dict(exports[0], state="ENABLED"), self.assertRaises(gate.HandoffError):
            prepare()

    def test_a1_ids_match_controller_and_cannot_swap(self):
        ids = json.loads((Path(__file__).resolve().parents[3] / "pbos/genesis-state/a1-rehearsals.json").read_text())
        self.assertEqual(ids, {"ack":gate.A1_ATTEMPT, "full":gate.A1_FULL})
        ack, full = dict(self.receipt["lostAcknowledgmentProof"]), dict(self.receipt)
        full["attemptNonce"], ack["attemptNonce"] = ids["full"], ids["ack"]
        gate.require_separate_ack_drill(ack, full)
        with self.assertRaises(gate.HandoffError):
            gate.require_separate_ack_drill(full, ack)

    def test_a1_ack_drill_binds_independent_credential_sources_and_rechecks_retirement(self):
        result, obj, entry, summary = self.a1_ack_fixture()
        with patch.object(gate, "read_fixture_draft", return_value=(2, result["draft"]["headSha"])), patch.object(
                gate, "read_credential_version_metadata", return_value={"state":"DISABLED"}) as metadata:
            def inspect():
                return gate.inspect_draft_ack(result["execution"], read=lambda _: obj, logs=lambda *_: [entry], a1_summary=summary)
            proof = inspect()
            self.assertEqual([call.args[0] for call in metadata.call_args_list],
                [gate.staging_secret_version(summary[k]) for k in ("writerRef", "sandboxRef")])
            metadata.return_value = {"state":"ENABLED"}
            with self.assertRaisesRegex(gate.HandoffError, "remains available"):
                inspect()
        receipt = self.ack_provider_receipt(result, obj, proof)
        receipt["attemptNonce"] = gate.A1_FULL
        with patch.object(gate, "describe_execution", return_value=obj), patch.object(gate, "drill_stdout", return_value=[entry]):
            self.assertEqual(gate.verify_ack_drill(receipt), gate.a1_credential_versions(summary))
            with patch.dict(receipt, verifiedAt="2026-12-02T23:59:20Z"), self.assertRaisesRegex(gate.HandoffError, "collected after"):
                gate.verify_ack_drill(receipt)

    def test_a1_drill_cannot_substitute_grants_or_use_the_historical_mount_path(self):
        result, obj, entry, summary = self.a1_ack_fixture()
        def verify():
            return gate.draft_ack_proof(result["execution"], obj, [entry], a1_summary=summary)
        with self.assertRaisesRegex(gate.HandoffError, "retrospective summary"):
            gate.draft_ack_proof(result["execution"], obj, [entry])
        for name, value in (("executionUid","unrelated"), ("generation","28"), ("image","other"),
                ("manifestSha256","e"*64), ("packageSha256","f"*64), ("workerEvidenceSha256","d"*64),
                ("correlation","INCONCLUSIVE"), ("nonceConsumed",1), ("revoked",True), ("leaseActive",True), ("packageVerified",False),
                ("startedAt","2026-12-02T23:58:00Z"), ("writerRef",summary["writerRef"]+"3"),
                ("sandboxRef",summary["sandboxRef"].replace("12","latest")), ("secretPayload","unrecognized")):
            with self.subTest(name=name), patch.dict(summary, {name:value}), self.assertRaises(gate.HandoffError):
                verify()
        with patch.dict(result, a1Custody=None), self.assertRaisesRegex(gate.HandoffError, "runtime credential"):
            verify()
        obj["spec"]["template"]["spec"]["containers"][0]["env"].extend(self.ephemeral_env(drill=True))
        with self.assertRaisesRegex(gate.HandoffError, "mounted"):
            verify()
        historical, obj, entry, _ = self.ack_fixture()
        with self.assertRaisesRegex(gate.HandoffError, "historical"):
            gate.draft_ack_proof(historical["execution"], obj, [entry], a1_summary=summary)

    def ack_provider_receipt(self, result, obj, proof):
        receipt = copy.deepcopy(self.receipt)
        receipt.update(lostAcknowledgmentProof=proof, lostAcknowledgmentEvidenceSha256=gate.digest(proof))
        task = obj["spec"]["template"]["spec"]
        container, = task["containers"]
        task["timeoutSeconds"] = "600"
        obj["metadata"]["annotations"] = {"run.googleapis.com/execution-environment": "gen2"}
        routes = gate.controller_storage_routes(gate.REHEARSAL_JOB, result["attemptNonce"])
        container["env"].append({"name": "PBOS_DISPATCH_JOURNAL_BUCKET", "value": routes["journalBucket"]})
        container["volumeMounts"] = [{"name": "state", "mountPath": "/var/lib/pbos-missions"},
                                     {"name": "evidence", "mountPath": "/var/lib/pbos-evidence"}]
        task["volumes"] = [{"name": name, "csi": {"driver": "gcsfuse.run.googleapis.com", "volumeAttributes": {
            "bucketName": routes["bucket"], "mountOptions": "only-dir=" + routes[name + "Prefix"]}}}
            for name in ("state", "evidence")]
        receipt["observedContract"].update(controllerImage=proof["controllerImage"], controllerIdentity=task["serviceAccountName"],
            controllerEntrypoint=gate.digest({"command": container["command"], "args": container["args"]}))
        return receipt

    def test_ack_drill_rechecks_provider_record_and_candidate_image(self):
        result, obj, entry, proof = self.ack_fixture()
        receipt = self.ack_provider_receipt(result, obj, proof)
        task = obj["spec"]["template"]["spec"]
        container, = task["containers"]
        with patch.object(gate, "describe_execution", return_value=obj), patch.object(gate, "drill_stdout", return_value=[entry]):
            self.assertEqual(gate.verify_ack_drill(receipt), {
                "PBOS_REHEARSAL_WRITER_GRANT_JSON": "projects/211508256780/secrets/fixture-drill-writer/versions/4",
                "PBOS_VERCEL_SANDBOX_TOKEN": "projects/211508256780/secrets/fixture-drill-vercel/versions/2",
            })
            writer = next(entry for entry in container["env"] if entry["name"] == "PBOS_REHEARSAL_WRITER_GRANT_JSON")
            with patch.dict(writer["valueFrom"]["secretKeyRef"], key="latest"), self.assertRaisesRegex(
                    gate.HandoffError, "numbered secret reference"):
                gate.verify_ack_drill(receipt)
            with patch.dict(task, timeoutSeconds="900"), self.assertRaisesRegex(gate.HandoffError, "runtime policy"):
                gate.verify_ack_drill(receipt)
            with patch.dict(obj["metadata"]["annotations"], {"run.googleapis.com/vpc-access-egress": "all-traffic"}), \
                    self.assertRaisesRegex(gate.HandoffError, "runtime policy"):
                gate.verify_ack_drill(receipt)
            other = gate.controller_storage_routes(gate.REHEARSAL_JOB, receipt["attemptNonce"])
            with patch.dict(task["volumes"][0]["csi"]["volumeAttributes"], mountOptions="only-dir=" + other["statePrefix"]), \
                    self.assertRaisesRegex(gate.HandoffError, "stateDestination mount"):
                gate.verify_ack_drill(receipt)
            with patch.dict(task, serviceAccountName="other"), self.assertRaisesRegex(gate.HandoffError, "identity or command"):
                gate.verify_ack_drill(receipt)
            with patch.dict(result["draftAckDrill"]["withheld"], requestId="TEST:CHANGED"), self.assertRaisesRegex(
                    gate.HandoffError, "differs from Cloud Run"):
                gate.verify_ack_drill(receipt)
            with patch.dict(receipt["observedContract"], controllerImage=proof["controllerImage"][:-1]+"d"), self.assertRaises(
                    gate.HandoffError):
                gate.verify_ack_drill(receipt)

    def verify(self, receipt, pins=None, author=gate.REVIEWER, body=None):
        review = {"id": 12, "user": {"id": author}, "issue_url": gate.ISSUE,
                  "body": body or "Independently verified MB-03 rehearsal PASS " + gate.digest(receipt)}
        gate.check({"receipt": receipt, "reviewComment": 12}, review, pins or self.pins, self.now)

    def test_forward_identity_split_requires_an_explicit_difference_in_the_outer_receipt(self):
        receipt = self.receipt
        mission, rehearsal = receipt["missionContract"], receipt["observedContract"]
        mission["controllerIdentity"] = "pbos-mb03-a1-controller@pbos-genesis-staging.iam.gserviceaccount.com"
        rehearsal["controllerIdentity"] = "pbos-mb03-playbook-codex@pbos-genesis-staging.iam.gserviceaccount.com"
        self.pins.update(jobGeneration="54", jobUid="573e3868-7259-4621-bae3-329ebbb44079",
                         controllerIdentity=mission["controllerIdentity"])
        with self.assertRaisesRegex(gate.HandoffError, "controllerIdentity"):
            self.verify(receipt)
        receipt["schema"] = "pbos.mb03.disposable-rehearsal.forward.v2"
        for field in gate.FORWARD_SCOPE_PINS:
            mission[field] = "distinct-" + rehearsal[field]
        fields = {**gate.SUBSTITUTIONS, **gate.FORWARD_SCOPE_PINS, "controllerIdentity":"scopeIdentity"}
        receipt["differences"] = [dict(field=k, kind=v, mission=mission[k], test=rehearsal[k])
                                  for k,v in sorted(fields.items())]

        def check():
            review = dict(id=12, user=dict(id=gate.REVIEWER), issue_url=gate.ISSUE,
                          body="Independently verified MB-03 rehearsal PASS " + gate.digest(receipt))
            gate.check(dict(receipt=receipt,reviewComment=12), review, self.pins, self.now,
                       forward_decision={}, independently_observed_parity={})

        # The independent record and reviewer checks have separate integration coverage.
        with patch.object(gate, "check_forward_parity_bindings") as verify:
            check()
            verify.assert_called_once()
            receipt["differences"] = [row for row in receipt["differences"] if row["field"]!="controllerIdentity"]
            with self.assertRaisesRegex(gate.HandoffError, "incomplete rehearsal"):
                check()

    def test_lost_ack_drill_cannot_reuse_a_full_rehearsal_identity(self):
        for field in ("execution", "executionUid", "attemptNonce", "draftNumber", "execution-alias"):
            receipt = copy.deepcopy(self.receipt)
            ack = receipt["lostAcknowledgmentProof"]
            if field == "execution-alias":
                ack["execution"] = receipt["execution"].replace(gate.PROJECT, "211508256780", 1)
            else:
                ack[field] = receipt[field]
            receipt["lostAcknowledgmentEvidenceSha256"] = gate.digest(ack)
            with self.subTest(field=field), self.assertRaisesRegex(gate.HandoffError, "separate"):
                self.verify(receipt)

    def test_digest_alone_cannot_satisfy_the_separate_lost_ack_drill(self):
        self.receipt.pop("lostAcknowledgmentProof", None)
        with self.assertRaisesRegex(gate.HandoffError, "acknowledgment"):
            self.verify(self.receipt)

    def test_consistent_unreviewed_writer_cannot_attest_publication(self):
        result, execution, archive, logs, revision = self.broker_exports()
        container, = execution["spec"]["template"]["spec"]["containers"]
        writer_env, = [entry for entry in container["env"] if entry["name"] == "PBOS_REHEARSAL_WRITER_BOT_ID"]
        for wrong_id in (6065703, 189184418, gate.REHEARSAL_WRITER_BOT_ID + 1):
            with self.subTest(wrong_id=wrong_id), patch.dict(result, writerBotId=wrong_id), patch.dict(writer_env, value=str(wrong_id)):
                with self.assertRaisesRegex(gate.HandoffError, "writer"):
                    gate.prepare_broker_stream_proof(result, execution, archive, logs, revision)
                with self.assertRaisesRegex(gate.HandoffError, "publication identity"):
                    gate.read_fixture_draft(self.receipt["execution"], "b" * 64, wrong_id,
                                            lambda *_: self.fail("Unexpected GitHub request"), gate.recorded_destination(gate.FIXTURE_BASE, None))

    def test_controller_publication_and_executed_bot_must_match_the_reviewed_draft(self):
        result, execution, archive, logs, revision = self.broker_exports()
        for changes in ({"url": "https://github.com/sgwalton87/playbook-platform/pull/1"}, {"number": True},
                        {"baseSha": "1" * 40}, {"headSha": gate.FIXTURE_BASE}, {"branch": "main"},
                        {"fileOperation": "added"}):
            with self.subTest(changes=changes), patch.dict(result["draft"], changes), self.assertRaises(gate.HandoffError):
                gate.prepare_broker_stream_proof(result, execution, archive, logs, revision)
        for bot in (124, True, 2**53):
            with self.subTest(bot=bot), patch.dict(result, writerBotId=bot), self.assertRaises(gate.HandoffError):
                gate.prepare_broker_stream_proof(result, execution, archive, logs, revision)
        env = execution["spec"]["template"]["spec"]["containers"][0]["env"]
        authority, = [entry for entry in env if entry["name"] == "PBOS_PROVIDER_AUTHORITY_ID"]
        with patch.dict(authority, value="unrelated-provider"), self.assertRaisesRegex(gate.HandoffError, "authority"):
            gate.prepare_broker_stream_proof(result, execution, archive, logs, revision)
        for changes in ({"writerBotId": 124}, {"draftNumber": 2}, {"draftNumber": True},
                        {"draftHead": "b" * 40, "checkoutSha": "b" * 40}):
            with self.subTest(changes=changes), patch.dict(self.receipt, changes), self.assertRaises(gate.HandoffError):
                self.verify(self.receipt)
        with patch.dict(result["draft"], creationAcknowledgment="RECOVERED_BY_READ_BACK"):
            proof = gate.prepare_broker_stream_proof(result, execution, archive, logs, revision)
            self.assertEqual(proof["publication"], {"writerBotId": gate.REHEARSAL_WRITER_BOT_ID, "draftNumber": 1, "draftHead": self.receipt["draftHead"]})

    def test_derive_actual_dispatch_arguments_for_each_custodian(self):
        args = ["./node_modules/.bin/tsx", "pbos/tools/mb03-protected-playbook-codex.ts", "--recover-plan-ready"]
        self.assertEqual(gate.recovery_controller_args(args, custody.RecoveryCustody.controller_mode), args)
        self.assertEqual(gate.recovery_controller_args(args, custody.TerminalCustody.controller_mode),
                         [*args[:-1], "--terminal-successor"])
        forward = [*args[:-1], "--forward-continuation"]
        self.assertEqual(gate.recovery_controller_args(args, "--forward-continuation"), forward)
        self.assertEqual(gate.recovery_controller_args(forward, "--forward-continuation"), forward)
        for mode in ("--recover-plan-ready", "--terminal-successor"):
            with self.subTest(mode=mode), self.assertRaisesRegex(gate.HandoffError, "arguments"):
                gate.recovery_controller_args(forward, mode)
        for changed, mode in ((["wrong-default"], "--terminal-successor"), (args, "--verify-bindings")):
            with self.assertRaisesRegex(gate.HandoffError, "arguments"):
                gate.recovery_controller_args(changed, mode)
        with self.assertRaisesRegex(gate.HandoffError, "controllerEntrypoint"):
            self.verify(self.receipt, dict(self.pins, controllerEntrypoint="another-command"))

    def test_packet_cannot_self_attest_its_controller_command(self):
        for missing in ("controllerEntrypoint", "rehearsalControllerEntrypoint"):
            with self.subTest(missing=missing), self.assertRaisesRegex(gate.HandoffError, "controllerEntrypoint"):
                self.verify(self.receipt, {key: value for key, value in self.pins.items() if key != missing})

    def test_attests_only_the_derived_rehearsal_entrypoint_substitution(self):
        report = copy.deepcopy(self.receipt)
        self.verify(report)
        difference = next(item for item in report["differences"] if item["field"] == "controllerEntrypoint")
        self.assertEqual(difference["kind"], "testAuthorizationMode")
        report["observedContract"]["controllerEntrypoint"] = "c" * 64
        difference["test"] = "c" * 64
        report["plannedDeployment"]["rehearsalControllerEntrypoint"] = "c" * 64
        with self.assertRaisesRegex(gate.HandoffError, "controllerEntrypoint"):
            self.verify(report)

    def test_pass_and_change_after_pass(self):
        self.verify(self.receipt)
        with self.assertRaisesRegex(gate.HandoffError, "jobGeneration"):
            self.verify(self.receipt, dict(self.pins, jobGeneration="42"))

    def test_previous_receipt_requires_a_new_runtime_policy_pin(self):
        previous = copy.deepcopy(self.receipt)
        del previous["plannedDeployment"]["controllerRuntimePolicySha256"]
        with self.assertRaisesRegex(gate.HandoffError, "missing the reviewed controller runtime policy"):
            self.verify(previous)
        with self.assertRaisesRegex(gate.HandoffError, "controllerRuntimePolicySha256"):
            self.verify(self.receipt, dict(self.pins, controllerRuntimePolicySha256="0" * 64))

    def test_shutdown_requires_more_than_a_digest_and_independent_comment(self):
        self.receipt.pop("workerShutdownProof", None)
        with self.assertRaisesRegex(gate.HandoffError, "shutdown"):
            self.verify(self.receipt)

    def test_signed_shutdown_is_bound_to_execution_archive_key_session_edit_policy_and_time(self):
        result, execution, *_ = self.broker_exports()
        container, = execution["spec"]["template"]["spec"]["containers"]
        completed = execution["status"]["completionTime"]
        archive = self.worker["archive"]
        worker = archive["value"]
        proof = self.receipt["workerShutdownProof"]
        sha = self.receipt["checks"]["workerShutdown"]["evidenceSha256"]
        self.assertEqual(gate.verify_worker_shutdown(proof, result, container, completed), sha)
        # Rebuild the outer digests for each mutation. The provider signatures and execution pins remain independent.
        for change, target, reason in (
                ({"signature": "0" * 128}, worker["provision"], "signature"),
                ({"signature": "0" * 128}, worker["receipt"], "signature"),
                ({"signature": "0" * 128}, worker["disposal"], "signature"),
                (self.worker["otherSession"], worker["disposal"], "disposal receipt"),
                ({"disposedAt": "2026-12-02T23:59:00.000000001Z"}, worker["disposal"]["payload"], "chronology"),
                ({"retainUntil": completed}, archive, "retention"),
                ({"digest": "c" * 64}, worker["manifest"][0], "reviewed rehearsal edit")):
            with self.subTest(change=change), patch.dict(target, change), self.assertRaisesRegex(gate.HandoffError, reason):
                gate.verify_worker_shutdown(proof, dict(result, workerEvidenceSha256=gate.digest(archive)), container, completed)
        for env, value, reason in (("PBOS_PROVIDER_PUBLIC_KEY_SHA256", "c" * 64, "key pin"),
                                   ("PBOS_VERCEL_SANDBOX_PROJECT_ID", "other", "provision binding")):
            entry, = [e for e in container["env"] if e["name"] == env]
            with self.subTest(env=env), patch.dict(entry, value=value), self.assertRaisesRegex(gate.HandoffError, reason):
                gate.verify_worker_shutdown(proof, result, container, completed)
        with patch.dict(self.receipt["checks"]["workerShutdown"], evidenceSha256="a" * 64), self.assertRaisesRegex(gate.HandoffError, "disposal digest"):
            self.verify(self.receipt)

    def test_shutdown_cli_emits_only_the_verified_public_proof_and_scoped_check(self):
        result, execution, archive, *_ = self.broker_exports()
        with tempfile.TemporaryDirectory() as folder:
            args = [sys.executable, str(Path(gate.__file__)), "verify-worker-shutdown"]
            for name, data in (("controller-result", json.dumps(result).encode()), ("execution-export", json.dumps(execution).encode()),
                               ("worker-archive", archive), ("provider-public-pem", self.worker["providerPublicKeyPem"].encode())):
                path = Path(folder) / name
                path.write_bytes(data)
                args.extend(("--" + name, str(path)))
            output = subprocess.run(args, capture_output=True, check=True, timeout=25)
        self.assertEqual(json.loads(output.stdout), {"workerShutdownProof": self.receipt["workerShutdownProof"],
            "checks": {"workerShutdown": self.receipt["checks"]["workerShutdown"]}, "independentReviewRequired": True})

    def test_broker_stream_proof_requires_exact_binding_completed_ordinals_and_provider_metadata(self):
        result, execution, archive, logs, revision = self.broker_exports()
        self.assertEqual(gate.prepare_broker_stream_proof(result, execution, archive, list(reversed(logs)), revision),
                         self.receipt["brokerStreamProof"])
        for key in ("project_id", "location", "service_name", "revision_name"):
            other = copy.deepcopy(logs)
            other[1]["resource"]["labels"][key] += "-other"
            with self.subTest(provider=key), self.assertRaisesRegex(gate.HandoffError, "provider identity"):
                gate.prepare_broker_stream_proof(result, execution, archive, other, revision)
        for changes, reason in (
            ({"textPayload": "second representation"}, "multiple payload"),
            ({"timestamp": "2026-12-02T23:58:39Z"}, "execution window"),
            ({"timestamp": "2026-12-02T23:59:01Z"}, "execution window"),
            ({"timestamp": "2026-12-02T23:58:50Z"}, "out of order"),
            ({"timestamp": "invalid"}, "Malformed rehearsal evidence timestamp"),
            ({"insertId": logs[0]["insertId"]}, "Duplicate"),
            ({"labels": {}}, "same Cloud Run instance"),
            ({"labels": {"instanceId": "other-broker-instance"}}, "same Cloud Run instance"),
            ({"logName": f"projects/{gate.PROJECT}/logs/custom"}, "provider identity"),
            ({"jsonPayload": dict(logs[1]["jsonPayload"], responseOrdinal=True)}, "provider identity"),
            ({"jsonPayload": dict(logs[1]["jsonPayload"], responseOrdinal=1)}, "Duplicate"),
            ({"jsonPayload": dict(logs[1]["jsonPayload"], bindingSha256="e" * 64)}, "Expected two"),
        ):
            with self.subTest(change=changes), self.assertRaisesRegex(gate.HandoffError, reason):
                gate.prepare_broker_stream_proof(result, execution, archive, [logs[0], dict(logs[1], **changes)], revision)
        third = copy.deepcopy(logs[1])
        third["jsonPayload"]["responseOrdinal"] = 3
        third["insertId"] += "-closing"
        proof = gate.prepare_broker_stream_proof(result, execution, archive, [third, *logs], revision)
        self.assertEqual([event["responseOrdinal"] for event in proof["events"]], [1, 2, 3])
        with self.assertRaisesRegex(gate.HandoffError, "Duplicate"):
            gate.prepare_broker_stream_proof(result, execution, archive, [*logs, *logs[:1]], revision)
        with self.assertRaisesRegex(gate.HandoffError, "Duplicate"):
            gate.prepare_broker_stream_proof(result, execution, archive, [logs[0], third], revision)
        with self.assertRaisesRegex(gate.HandoffError, "Expected two"):
            gate.prepare_broker_stream_proof(result, execution, archive, [*logs, third, third], revision)
        with self.assertRaisesRegex(gate.HandoffError, "rehearsal result"):
            gate.prepare_broker_stream_proof(dict(result, missionExecutionAuthorized=True), execution, archive, logs, revision)
        with self.assertRaisesRegex(gate.HandoffError, "nonce differs"):
            gate.prepare_broker_stream_proof(dict(result, attemptNonce="5ee562e8-d436-42ea-a442-093240c21971"),
                                             execution, archive, logs, revision)
        with self.assertRaisesRegex(gate.HandoffError, "execution resource"):
            gate.prepare_broker_stream_proof(dict(result, execution=result["execution"] + "2"), execution, archive, logs, revision)

    def test_broker_stream_proof_uses_the_binding_from_exact_retained_worker_bytes(self):
        result, execution, archive, logs, revision = self.broker_exports()
        # Also calculated with remote-attestation.ts evidenceJson and evidenceDigest.
        self.assertEqual(result["modelBindingSha256"], "dde9c7806c5d56b3930abf9bca687a7c9c85cd31457616ebce9413ff60e68e37")
        spliced_result = dict(result, modelBindingSha256="e" * 64)
        spliced_logs = copy.deepcopy(logs)
        for log in spliced_logs:
            log["jsonPayload"]["bindingSha256"] = spliced_result["modelBindingSha256"]
        with self.assertRaisesRegex(gate.HandoffError, "model binding does not match"):
            gate.prepare_broker_stream_proof(spliced_result, execution, archive, spliced_logs, revision)
        with self.assertRaisesRegex(gate.HandoffError, "exact evidence bytes"):
            gate.prepare_broker_stream_proof(result, execution, archive + b"\n", logs, revision)
        for key, value in (("environment", "PRODUCTION"), ("attemptId", "5ee562e8-d436-42ea-a442-093240c21971"),
                           ("sourceSha", "e" * 40), ("allowedPaths", ["unrelated.md"]), ("workerId", "another-worker")):
            changed = json.loads(archive)
            binding = changed["value"]["binding"]
            binding["mission"][key] = value
            changed_archive = json.dumps(changed).encode()
            changed_result = dict(result, workerEvidenceSha256=hashlib.sha256(changed_archive).hexdigest(),
                                  modelBindingSha256=gate.digest(binding))
            with self.subTest(key=key), self.assertRaisesRegex(gate.HandoffError, "executed worker attempt"):
                gate.prepare_broker_stream_proof(changed_result, execution, changed_archive, logs, revision)

    def test_verification_preserves_provider_time_order_within_one_microsecond(self):
        result, execution, archive, logs, revision = self.broker_exports()
        logs[0]["timestamp"] = "2026-12-02T23:58:52.000000002Z"
        logs[1]["timestamp"] = "2026-12-02T15:58:52.000000001-08:00"
        with self.assertRaisesRegex(gate.HandoffError, "out of order"):
            gate.prepare_broker_stream_proof(result, execution, archive, logs, revision)
        logs[1]["timestamp"] = "2026-12-02T15:58:52.000000003-08:00"
        proof = gate.prepare_broker_stream_proof(result, execution, archive, logs, revision)
        self.assertEqual(proof["events"][1]["timestamp"], logs[1]["timestamp"])

    def test_retirement_and_broker_proofs_require_the_same_exact_completion(self):
        proof = self.receipt["secretVersionRetirementProof"]
        proof["executionCompletedAt"] = "2026-12-02T23:59:00.000000001Z"
        self.receipt["secretVersionRetirementProofSha256"] = gate.digest(proof)
        with self.assertRaisesRegex(gate.HandoffError, "retirement proof"):
            self.verify(self.receipt)

    def test_rehearsal_receipt_issuance_may_not_be_rounded_down(self):
        self.receipt["verifiedAt"] = "2026-12-03T01:00:00.000000001Z"
        with self.assertRaisesRegex(gate.HandoffError, "not yet valid"):
            self.verify(self.receipt)

    def test_provider_success_cannot_coexist_with_running_tasks(self):
        result, execution, *_ = self.broker_exports()
        execution["status"]["runningCount"] = 1
        with self.assertRaisesRegex(gate.HandoffError, "complete once"):
            gate.completed_rehearsal_execution(result["execution"], execution)
        execution["status"]["runningCount"] = "0"
        gate.completed_rehearsal_execution(result["execution"], execution)

    def test_broker_stream_proof_is_part_of_the_independently_reviewed_receipt(self):
        self.verify(self.receipt)
        for key, value in (("executionUid", "different-uid"), ("brokerRevision", gate.BROKER + "-00004-fixture"),
                           ("attemptNonce", "5ee562e8-d436-42ea-a442-093240c21971"),
                           ("workerEvidenceSha256", "e" * 64), ("seedStateSha256", "f" * 64)):
            other = copy.deepcopy(self.receipt)
            other["brokerStreamProof"][key] = value
            other["checks"]["brokerStream"]["evidenceSha256"] = gate.digest(other["brokerStreamProof"])
            with self.subTest(key=key), self.assertRaisesRegex(gate.HandoffError, "broker stream proof"):
                self.verify(other)
        with self.assertRaisesRegex(gate.HandoffError, "broker stream proof"):
            self.verify({key: value for key, value in self.receipt.items() if key != "brokerStreamProof"})
        changed = copy.deepcopy(self.receipt)
        changed["brokerStreamProof"]["events"][1]["insertId"] = "different-log"
        with self.assertRaisesRegex(gate.HandoffError, "broker stream proof"):
            self.verify(changed)
        changed["brokerStreamProof"]["events"][1]["instanceId"] = "different-instance"
        changed["checks"]["brokerStream"]["evidenceSha256"] = gate.digest(changed["brokerStreamProof"])
        with self.assertRaisesRegex(gate.HandoffError, "same Cloud Run instance"):
            self.verify(changed)

    def test_broker_stream_proof_requires_the_clean_neon_identity_from_the_executed_pins(self):
        result, execution, archive, logs, revision = self.broker_exports()
        container, = execution["spec"]["template"]["spec"]["containers"]
        container["env"].extend(self.clean_neon_env())
        binding = {"neonDatabase": gate.CLEAN_REHEARSAL_DATABASE, "neonRole": gate.REHEARSAL_ROLE,
                   "neonBranch": "br-clean-fixture", "neonEndpoint": "ep-clean-fixture"}
        with self.assertRaisesRegex(gate.HandoffError, "Neon binding differs"):
            gate.prepare_broker_stream_proof(result, execution, archive, logs, revision)
        result.update(binding)
        proof = gate.prepare_broker_stream_proof(result, execution, archive, logs, revision)
        self.assertEqual(proof["neonBinding"], binding)
        for key, value in (("neonDatabase", "pbos_runner"), ("neonRole", "other"),
                           ("neonBranch", "br-other"), ("neonEndpoint", "ep-other")):
            with self.subTest(key=key), self.assertRaisesRegex(gate.HandoffError, "Neon binding differs"):
                gate.prepare_broker_stream_proof(dict(result, **{key: value}), execution, archive, logs, revision)
        receipt = copy.deepcopy(self.receipt)
        receipt["brokerStreamProof"] = proof
        self.assertEqual(proof["workerEvidenceSha256"], receipt["checks"]["workerEdit"]["evidenceSha256"])
        receipt["checks"]["brokerStream"]["evidenceSha256"] = gate.digest(proof)
        self.verify(receipt)
        proof["neonBinding"]["neonBranch"] = gate.MISSION_NEON_BRANCH
        receipt["checks"]["brokerStream"]["evidenceSha256"] = gate.digest(proof)
        with self.assertRaisesRegex(gate.HandoffError, "separate Neon branch"):
            self.verify(receipt)

    def test_secret_version_retirement_requires_exact_consumed_numbered_refs(self):
        result, execution, _, _, _ = self.broker_exports()
        exports = self.secret_exports()
        normalize = lambda items: gate.prepare_secret_version_retirement(
            result["execution"], result["attemptNonce"], execution, items)
        proof = normalize(exports)
        self.assertEqual(proof, self.receipt["secretVersionRetirementProof"])
        self.assertEqual([version["state"] for version in proof["versions"]], ["DISABLED", "DESTROYED"])
        for changed, reason in (
            (exports[:1], "one export"),
            ([exports[0], exports[0]], "duplicated"),
            ([exports[0], dict(exports[1], name=exports[1]["name"].replace("versions/4", "versions/5"))], "differs"),
            ([exports[0], dict(exports[1], state="ENABLED")], "remains available"),
            ([exports[0], dict(exports[1], name=exports[1]["name"].replace("211508256780", "other-project"))], "numbered staging"),
        ):
            with self.subTest(changed=changed), self.assertRaisesRegex(gate.HandoffError, reason):
                normalize(changed)
        container, = execution["spec"]["template"]["spec"]["containers"]
        vercel, writer = container["env"][-1], container["env"][-2]
        for override in (
            {"name": vercel["name"], "value": "fixture-only"},
            dict(vercel, valueFrom={"secretKeyRef": {"name": "fixture-rehearsal-vercel", "key": "latest"}}),
        ):
            with (self.subTest(override=override),
                  patch.dict(container, env=container["env"][:-1] + [override]),
                  self.assertRaisesRegex(gate.HandoffError, vercel["name"])):
                normalize(exports)
        with patch.dict(container, env=container["env"] + [writer]), self.assertRaisesRegex(gate.HandoffError, writer["name"]):
            normalize(exports)
        reference = vercel["valueFrom"]["secretKeyRef"]
        with patch.dict(reference, name="vercel-alias"):
            for project in ("211508256780", gate.PROJECT, "other-project"):
                annotations = {"run.googleapis.com/secrets": f"vercel-alias:projects/{project}/secrets/fixture-rehearsal-vercel"}
                with self.subTest(project=project), patch.dict(execution["metadata"], annotations=annotations):
                    if project == "other-project":
                        with self.assertRaisesRegex(gate.HandoffError, "numbered staging"):
                            normalize(exports)
                    else:
                        self.assertEqual(normalize(exports), proof)

    def test_secret_version_retirement_proof_is_bound_to_the_reviewed_execution(self):
        self.verify(self.receipt)
        missing = {key: value for key, value in self.receipt.items() if key != "secretVersionRetirementProof"}
        with self.assertRaisesRegex(gate.HandoffError, "retirement proof"):
            self.verify(missing)
        altered = copy.deepcopy(self.receipt)
        proof = altered["secretVersionRetirementProof"]
        proof["versions"][0]["state"] = "DESTROYED"
        with self.assertRaisesRegex(gate.HandoffError, "retirement proof"):
            self.verify(altered)
        proof["executionUid"] = "unrelated-execution"
        altered["secretVersionRetirementProofSha256"] = gate.digest(proof)
        with self.assertRaisesRegex(gate.HandoffError, "retirement proof"):
            self.verify(altered)

    def test_secret_version_retirement_normalizes_only_the_preparation_input(self):
        result, execution, _, _, _ = self.broker_exports()
        resource = result["execution"]
        numeric = resource.replace(f"projects/{gate.PROJECT}/", f"projects/{gate.STAGING_PROJECT_NUMBER}/", 1)
        proof = gate.prepare_secret_version_retirement(numeric, result["attemptNonce"], execution, self.secret_exports())
        self.assertEqual(proof, self.receipt["secretVersionRetirementProof"])
        self.verify(dict(self.receipt, secretVersionRetirementProof=proof,
                         secretVersionRetirementProofSha256=gate.digest(proof)))
        noncanonical = dict(proof, execution=numeric)
        with self.assertRaisesRegex(gate.HandoffError, "retirement proof"):
            self.verify(dict(self.receipt, secretVersionRetirementProof=noncanonical,
                             secretVersionRetirementProofSha256=gate.digest(noncanonical)))

    def test_secret_version_retirement_cli_prepares_proof_without_claiming_token_revocation(self):
        result, execution, _, _, _ = self.broker_exports()
        resource = result["execution"].replace(f"projects/{gate.PROJECT}/", f"projects/{gate.STAGING_PROJECT_NUMBER}/", 1)
        with tempfile.TemporaryDirectory() as temp:
            args = [sys.executable, str(Path(gate.__file__)), "verify-secret-version-retirement",
                    "--execution", resource, "--attempt-nonce", result["attemptNonce"]]
            for name, content in (("execution-export", execution), ("secret-version-exports", self.secret_exports())):
                path = Path(temp) / (name + ".json")
                path.write_text(json.dumps(content), encoding="utf-8")
                args.extend(("--" + name, str(path)))
            completed = subprocess.run(args, check=True, capture_output=True, text=True, timeout=5)
        self.assertEqual(json.loads(completed.stdout), {"status": "SECRET_VERSION_RETIREMENT_EVIDENCE_PREPARED",
            "proof": self.receipt["secretVersionRetirementProof"], "proofSha256": self.receipt["secretVersionRetirementProofSha256"],
            "independentReviewRequired": True, "missionExecutionAuthorized": False})

    def test_broker_stream_cli_prepares_local_evidence_without_approval(self):
        result, execution, archive, logs, revision = self.broker_exports()
        with tempfile.TemporaryDirectory() as temp:
            args = [sys.executable, str(Path(gate.__file__)), "verify-broker-stream", "--broker-revision", revision]
            for name, content in (("controller-result", result), ("execution-export", execution), ("broker-logs", logs)):
                path = Path(temp) / (name + ".json")
                path.write_text(json.dumps(content), encoding="utf-8")
                args.extend(("--" + name, str(path)))
            archive_path = Path(temp) / "worker-archive.json"
            archive_path.write_bytes(archive)
            args.extend(("--worker-archive", str(archive_path)))
            completed = subprocess.run(args, check=True, capture_output=True, text=True, timeout=5)
        output = json.loads(completed.stdout)
        self.assertEqual(output, {"status": "BROKER_STREAM_EVIDENCE_PREPARED",
                                  "proof": self.receipt["brokerStreamProof"],
                                  "proofSha256": self.receipt["checks"]["brokerStream"]["evidenceSha256"],
                                  "independentReviewRequired": True, "missionExecutionAuthorized": False})

    def test_deployment_requires_unambiguous_literal_controller_and_broker_pins(self):
        pins = {"PBOS_PLAYBOOK_IMAGE": "worker-image", "PBOS_CODEX_BINARY_SHA256": "a" * 64,
                "PBOS_WORKER_MODEL": "gpt-4.1-mini",
                **{gate.CONTROLLER_ENV_PINS[field]: origin for field, origin in gate.BROKER_ORIGINS.items()},
                "PBOS_VERCEL_SANDBOX_PROJECT_ID": "prj_fixture", "PBOS_VERCEL_SANDBOX_TEAM_ID": "team_fixture"}
        controller = {"command": ["/entry"], "args": ["controller", "--recover-plan-ready"], "image": "controller-image",
                      "env": [{"name": k, "value": v} for k, v in pins.items()] + [{"name": "PBOS_PLAYBOOK_SOURCE_SHA",
                               "value": "b2c2259d67f30ca068f32cd1889542991f294e42"}]}
        admin_secret = "mb03-model-broker-admin-credential"
        admin_key = {"name": admin_secret, "key": "1"}
        controller["env"].extend([{"name": "PBOS_PROVIDER_AUTHORITY_ID", "value": "reviewed-authority"},
                                  {"name": "PBOS_PROVIDER_PUBLIC_KEY_SHA256", "value": self.worker["providerPublicKeySha256"]},
                                  {"name": "PBOS_PROVIDER_ID", "value": self.worker["providerId"]}])
        controller["env"].append({"name": "PBOS_MODEL_ADMIN_CREDENTIAL", "valueFrom": {"secretKeyRef": admin_key}})
        upstream = {"name": "PBOS_MODEL_UPSTREAM_KEY_FILE", "value": "/keys/upstream"}
        admin = {"name": "PBOS_MODEL_BROKER_ADMIN_FILE", "value": "/admin/key"}
        model = {"name": "PBOS_WORKER_MODEL", "value": pins["PBOS_WORKER_MODEL"]}
        origin_names = [gate.CONTROLLER_ENV_PINS[field] for field in gate.BROKER_ORIGINS]
        broker = {"env": [upstream, admin, model, *({"name": name, "value": pins[name]} for name in origin_names)],
                  "volumeMounts": [{"name": "keys", "mountPath": "/keys"}, {"name": "admin", "mountPath": "/admin"}]}
        ready = [{"type": "Ready", "status": "True"}]
        running = {"observedGeneration": 1, "conditions": ready}
        revision = gate.BROKER + "-00001-fixture"
        task = {"containers": [controller], "serviceAccountName": "controller-account", "timeoutSeconds": 600}
        resources = {
            ("jobs", gate.JOB): {"metadata": {"uid": "controller-uid", "generation": 1}, "status": running,
                                 "spec": {"template": {"spec": {"template": {"spec": task}}}}},
            ("services", gate.BROKER): {"metadata": {"uid": "broker-uid", "generation": 1},
                                        "status": {**running, "traffic": [{"percent": 100, "revisionName": revision}]}},
            ("revisions", revision): {"metadata": {"name": revision, "annotations": {"autoscaling.knative.dev/maxScale": "1"}},
                                      "status": {"imageDigest": "broker-image", "conditions": ready},
                                      "spec": {"serviceAccountName": "broker-account", "containers": [broker], "volumes": [
                                          {"name": "keys", "secret": {"secretName": "mb03-model-upstream-api-key",
                                                                     "items": [{"key": "3", "path": "upstream"}]}},
                                          {"name": "admin", "secret": {"secretName": admin_secret,
                                                                      "items": [{"key": "1", "path": "key"}]}}]}},
        }
        for (key, name), resource in resources.items():
            resource["kind"] = {"jobs": "Job", "services": "Service", "revisions": "Revision"}[key]
            resource["metadata"].update(name=name, namespace="211508256780", labels={"cloud.googleapis.com/location": gate.REGION})
        template = resources[("jobs", gate.JOB)]["spec"]["template"]
        template["metadata"] = {"annotations": {"run.googleapis.com/execution-environment": "gen2"}}
        read = lambda kind, name: resources[kind, name]
        with patch.object(gate, "storage_bindings", return_value={}), patch.object(gate, "verify_write_routes"):
            deployed = gate.deployment("--terminal-successor", read)
            self.assertEqual(deployed["controllerEntrypoint"], gate.digest({"command": ["/entry"], "args": ["controller", "--terminal-successor"]}))
            self.assertEqual(deployed["rehearsalControllerEntrypoint"],
                             gate.digest({"command": ["/entry"], "args": ["controller", "--disposable-rehearsal"]}))
            forward = gate.deployment("--forward-continuation", read)
            self.assertEqual(forward["controllerEntrypoint"],
                             gate.digest({"command": ["/entry"], "args": ["controller", "--forward-continuation"]}))
            self.assertEqual(forward["rehearsalControllerEntrypoint"], deployed["rehearsalControllerEntrypoint"])
            with patch.dict(controller, args=["controller", "--forward-continuation"]):
                pinned_forward = gate.deployment("--forward-continuation", read)
                self.assertEqual(pinned_forward["controllerEntrypoint"], forward["controllerEntrypoint"])
                self.assertNotEqual(pinned_forward["jobSpecSha256"], forward["jobSpecSha256"])
            self.assertEqual(deployed["workerImage"], pins["PBOS_PLAYBOOK_IMAGE"])
            self.assertEqual(deployed["model"], model["value"])
            self.assertEqual(deployed["upstreamVersion"], "3")
            self.assertEqual(deployed["brokerAdminVersion"], "1")
            self.assertEqual(deployed["modelAdminOrigin"], gate.BROKER_ORIGINS["modelAdminOrigin"])
            self.assertEqual(deployed["brokerScalingSha256"], gate.broker_scaling_pin(read("services", gate.BROKER), read("revisions", revision)))
            for kind, target in (("jobs", gate.JOB), ("services", gate.BROKER)):
                resource = read(kind, target)
                for bad_generation in (None, True, 0, -1, "01", 1.5):
                    with (
                        self.subTest(kind=kind, generation=bad_generation),
                        patch.dict(resource["metadata"], generation=bad_generation),
                        patch.dict(resource["status"], observedGeneration=bad_generation),
                        self.assertRaisesRegex(gate.HandoffError, "generation"),
                    ):
                        gate.deployment("--terminal-successor", read)
                with patch.dict(resource["metadata"], generation="1"):
                    gate.deployment("--terminal-successor", read)
            controller_names = [*pins, "PBOS_PLAYBOOK_SOURCE_SHA"]
            broker_names = [upstream["name"], admin["name"], model["name"], *origin_names]
            for container, name in [(controller, name) for name in controller_names] + [(broker, name) for name in broker_names]:
                original = next(entry for entry in container["env"] if entry["name"] == name)
                remaining = [entry for entry in container["env"] if entry["name"] != name]
                for invalid in ([], [dict(original, value="different"), original], [original, original],
                                [dict(original, valueFrom={"secretKeyRef": {"name": "fixture", "key": "1"}})],
                                [dict(original, value=" ")]):
                    with self.subTest(name=name, invalid=invalid), patch.dict(container, env=remaining + invalid), \
                            self.assertRaisesRegex(gate.HandoffError, name):
                        gate.deployment("--terminal-successor", read)
            for name in origin_names:
                other = [dict(entry, value="https://other.example.test") if entry["name"] == name else entry for entry in broker["env"]]
                with self.subTest(origin=name), patch.dict(broker, env=other), self.assertRaisesRegex(gate.HandoffError, "reviewed .*Origin"):
                    gate.deployment("--terminal-successor", read)
            for wrong_version in ("2", "latest"):
                with patch.dict(admin_key, key=wrong_version), self.assertRaisesRegex(gate.HandoffError, "numbered secret"):
                    gate.deployment("--terminal-successor", read)

            alias_annotation = "run.googleapis.com/secrets"
            signed_template = read("jobs", gate.JOB)["spec"]["template"]
            revision_annotations = read("revisions", revision)["metadata"]["annotations"]
            broker_upstream_mount, broker_admin_mount = (volume["secret"] for volume in read("revisions", revision)["spec"]["volumes"])
            upstream_secret = broker_upstream_mount["secretName"]
            with (
                patch.dict(admin_key, name="controller-admin-alias"),
                patch.dict(signed_template["metadata"]["annotations"], {
                    alias_annotation: f"controller-admin-alias:projects/{gate.PROJECT}/secrets/{admin_secret}"
                }),
                patch.dict(broker_upstream_mount, secretName="upstream-alias"),
                patch.dict(broker_admin_mount, secretName="broker-admin-alias"),
                patch.dict(revision_annotations, {alias_annotation:
                    f"upstream-alias:projects/{gate.STAGING_PROJECT_NUMBER}/secrets/{upstream_secret},"
                    f"broker-admin-alias:projects/{gate.STAGING_PROJECT_NUMBER}/secrets/{admin_secret}"}),
            ):
                alias_pins = gate.deployment("--terminal-successor", read)
                self.assertEqual((alias_pins["upstreamVersion"], alias_pins["brokerAdminVersion"]), ("3", "1"))
            for alias in (upstream_secret, admin_secret):
                for project, resolved_secret, reason in (("other-project", alias, "numbered staging"),
                                                         (gate.PROJECT, "other-secret", "reviewed staging secret")):
                    with (
                        self.subTest(broker_alias=alias, project=project, resolved_secret=resolved_secret),
                        patch.dict(revision_annotations, {alias_annotation: f"{alias}:projects/{project}/secrets/{resolved_secret}"}),
                        self.assertRaisesRegex(gate.HandoffError, reason),
                    ):
                        gate.deployment("--terminal-successor", read)
            for project, resolved_secret, reason in (("other-project", admin_secret, "numbered staging"),
                                                     (gate.PROJECT, "other-secret", "different numbered secret")):
                with (
                    self.subTest(job_alias=admin_secret, project=project, resolved_secret=resolved_secret),
                    patch.dict(signed_template, metadata={"annotations": {
                        alias_annotation: f"{admin_secret}:projects/{project}/secrets/{resolved_secret}"
                    }}),
                    self.assertRaisesRegex(gate.HandoffError, reason),
                ):
                    gate.deployment("--terminal-successor", read)

        controller["env"].append({"name": "PBOS_DISPATCH_JOURNAL_BUCKET", "value": "pbos-genesis-staging-mb03-dispatch-journal"})
        controller["volumeMounts"] = [{"name": "state", "mountPath": "/var/lib/pbos-missions"},
                                      {"name": "evidence", "mountPath": "/var/lib/pbos-evidence"}]
        task["volumes"] = [{"name": name, "csi": {"driver": "gcsfuse.run.googleapis.com", "volumeAttributes": {
            "bucketName": "pbos-genesis-staging-mb03-execution-state", "mountOptions": "only-dir=" + prefix}}}
            for name, prefix in (("state", "synthetic"), ("evidence", "synthetic/evidence"))]
        exports = (read("jobs", gate.JOB), read("services", gate.BROKER), read("revisions", revision))
        with tempfile.TemporaryDirectory() as temp:
            args = [sys.executable, str(Path(gate.__file__)), "verify-deployment-exports", "--controller-mode", "terminal-successor"]
            for name, resource in zip(("controller-job", "broker-service", "broker-revision-export"), exports):
                path = Path(temp) / (name + ".json")
                path.write_text(json.dumps(resource), encoding="utf-8")
                args.extend(("--" + name, str(path)))
            result = subprocess.run(args, check=True, capture_output=True, timeout=10, text=True)
        report = json.loads(result.stdout)
        self.assertEqual(report["status"], "REHEARSAL_DEPLOYMENT_EXPORTS_VERIFIED")
        self.assertFalse(report["missionExecutionAuthorized"])
        self.assertEqual(report["plannedDeployment"]["brokerScalingSha256"], deployed["brokerScalingSha256"])
        with patch.dict(exports[2]["spec"]["volumes"][0]["secret"]["items"][0], key="2"), \
                self.assertRaisesRegex(gate.HandoffError, "Unreviewed upstream secret version"):
            gate.verify_deployment_exports("--terminal-successor", *exports)

    def test_model_broker_scaling_checks_active_revision_and_mutable_service_settings(self):
        def pin(service, active):
            return gate.broker_scaling_pin({"metadata": {"annotations": service}, "spec": {"template": {
                "metadata": {"annotations": {"autoscaling.knative.dev/maxScale": "1"}}}}},
                {"metadata": {"annotations": active}})

        revision_limit = {"autoscaling.knative.dev/maxScale": "1"}
        service_limit = {"run.googleapis.com/maxScale": "1"}
        manual = {"run.googleapis.com/scalingMode": "manual", "run.googleapis.com/manualInstanceCount": "1"}
        pins = [pin({}, revision_limit), pin(service_limit, {}), pin(manual, {})]
        self.assertEqual(len(set(pins)), 3)
        for service, active in (({}, {}), ({"run.googleapis.com/maxScale": "3"}, {}),
                                (dict(manual, **{"run.googleapis.com/manualInstanceCount": "2"}), revision_limit),
                                (dict(manual, **{"run.googleapis.com/manualInstanceCount": "0"}), revision_limit)):
            with self.subTest(service=service, active=active), self.assertRaisesRegex(gate.HandoffError, "one configured serving instance"):
                pin(service, active)
        with self.assertRaisesRegex(gate.HandoffError, "Malformed"):
            pin(service_limit, {"autoscaling.knative.dev/maxScale": "invalid"})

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
            ({"draftCount": 2}, "draft"), ({"draftCount": True}, "draft"), ({"changedFileCount": 1.0}, "draft"), ({"checkoutSha": "c" * 40}, "commit"),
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
        receipt.update(ciRunId=10, draftNumber=1, writerBotId=gate.REHEARSAL_WRITER_BOT_ID, ciRunAttempt=1,
                       executionStartedAt="2026-12-02T23:55:00Z")
        repo = {"id": gate.FIXTURE_ID, "full_name": gate.FIXTURE_REPO, "private": True, "default_branch": "main"}
        head, branch = receipt["draftHead"], "pbos/mission-MB03-MISSION-001"
        pr = {"number": 1, "user": {"id": gate.REHEARSAL_WRITER_BOT_ID, "type": "Bot"},
              "body": f"Disposable rehearsal execution {receipt['execution']}\nWorker evidence SHA-256 " +
                      receipt["checks"]["workerEdit"]["evidenceSha256"],
              "draft": True, "state": "open", "head": {"repo": repo, "sha": head, "ref": branch},
              "base": {"repo": repo, "sha": gate.FIXTURE_BASE, "ref": "main"}}
        run = {"id": 10, "repository": repo, "event": "workflow_dispatch", "workflow_id": 439358392,
               "path": gate.CI_FILE, "head_sha": head, "head_branch": branch, "status": "completed",
               "conclusion": "success", "run_attempt": 1, "created_at": "2026-12-02T23:57:00Z"}
        checkout = {"name": "Run actions/checkout@11d5960a326750d5838078e36cf38b85af677262",
                    "number": 2, "status": "completed", "conclusion": "success"}
        check_edit = dict(checkout, name="Run set -euo pipefail", number=3)
        jobs = {"total_count": 1, "jobs": [{"id": 20, "name": "Verify exact disposable proposal", "status": "completed",
            "conclusion": "success", "run_id": 10, "run_attempt": 1, "head_sha": head,
            "completed_at": "2026-12-02T23:59:00Z", "steps": [checkout, check_edit]}]}
        commit = {"sha": head, "parents": [{"sha": gate.FIXTURE_BASE}], "tree": {"sha": gate.FIXTURE_OUTPUT_TREE}}
        root = f"repos/{gate.FIXTURE_REPO}"
        draft_url = root + "/pulls?state=all&head=sgwalton87%3Apbos%2Fmission-MB03-MISSION-001&per_page=2"
        commit_url = root + "/git/commits/" + head
        run_url = root + "/actions/runs/10"
        workflow_url = root + "/contents/" + gate.CI_FILE + "?ref=" + head
        default_workflow_url = root + "/contents/" + gate.CI_FILE + "?ref=" + gate.FIXTURE_BASE
        workflow_meta_url = root + f"/actions/workflows/{gate.CI_WORKFLOW_ID}"
        workflow_file = {"sha": gate.CI_BLOB, "type": "file", "path": gate.CI_FILE}
        workflow_meta = {"id": gate.CI_WORKFLOW_ID, "state": "active", "path": gate.CI_FILE}
        main_ref_url, head_ref_url = (f"{root}/git/ref/heads/{ref}" for ref in ("main", branch))
        main_ref = {"ref": "refs/heads/main", "object": {"type": "commit", "sha": gate.FIXTURE_BASE}}
        head_ref = {"ref": f"refs/heads/{branch}", "object": {"type": "commit", "sha": head}}
        jobs_url = run_url + "/attempts/1/jobs"
        list_url = (root + "/actions/workflows/439358392/runs?head_sha=" + head +
                    "&branch=pbos%2Fmission-MB03-MISSION-001&event=workflow_dispatch&per_page=2")
        github = {root: repo, draft_url: [pr], commit_url: commit, run_url: run, workflow_url: workflow_file,
                  default_workflow_url: workflow_file, workflow_meta_url: workflow_meta,
                  main_ref_url: main_ref, head_ref_url: head_ref, jobs_url: jobs,
                  list_url: {"total_count": 1, "workflow_runs": [run]}}
        # Both proposals coexist. The verifier must still find exactly one on each authorized head.
        drill = receipt["lostAcknowledgmentProof"]
        drill_pr = dict(pr, number=2, head=dict(pr["head"], ref=gate.DRILL_BRANCH),
                        body=f"Disposable rehearsal execution {drill['execution']}\nWorker evidence SHA-256 {drill['workerEvidenceSha256']}")
        drill_query = draft_url.replace("001&", "001-ack-drill&")
        github[drill_query] = [drill_pr]
        github[f"{root}/git/ref/heads/{gate.DRILL_BRANCH}"] = dict(head_ref, ref="refs/heads/" + gate.DRILL_BRANCH)
        def read_drill():
            return gate.read_fixture_draft(drill["execution"], drill["workerEvidenceSha256"], gate.REHEARSAL_WRITER_BOT_ID,
                                           github.__getitem__, gate.recorded_destination(gate.FIXTURE_BASE, None, True))
        self.assertEqual(read_drill(), (2, head))
        with patch.dict(github, {drill_query: [drill_pr, drill_pr]}), self.assertRaisesRegex(gate.HandoffError, "exactly one"):
            read_drill()
        with patch.dict(github, {drill_query: [pr]}), self.assertRaisesRegex(gate.HandoffError, "lineage"):
            read_drill()
        gate.verify_github(receipt, github.__getitem__)
        # Replay the verified provider read path with the new pins, holding the v1 draft open.
        destination = gate.attempt_destination(receipt["attemptNonce"])
        encoded = gate.urlencode({"branch": destination.branch}).split("=", 1)[1]
        v2_draft_url = draft_url.replace("pbos%2Fmission-MB03-MISSION-001", encoded)
        v2_list_url = list_url.replace("pbos%2Fmission-MB03-MISSION-001", encoded)
        v2_run = dict(run, head_branch=destination.branch)
        v2 = {**github,
              v2_draft_url: [dict(pr, head=dict(pr["head"], ref=destination.branch),
                                  base=dict(pr["base"], ref=destination.base_ref, sha=destination.base_sha))],
              commit_url: dict(commit, parents=[{"sha": destination.base_sha}], tree={"sha": destination.output_tree}),
              f"{root}/git/ref/heads/{destination.base_ref}": {"ref": "refs/heads/" + destination.base_ref,
                                                               "object": {"type": "commit", "sha": destination.base_sha}},
              f"{root}/git/ref/heads/{destination.branch}": dict(head_ref, ref="refs/heads/" + destination.branch),
              root + f"/contents/{gate.CI_FILE}?ref={destination.base_sha}": dict(workflow_file, sha=destination.workflow_blob),
              workflow_url: dict(workflow_file, sha=destination.workflow_blob), run_url: v2_run,
              v2_list_url: {"total_count": 1, "workflow_runs": [v2_run]}}
        with patch.dict(receipt["brokerStreamProof"]["publication"], fixtureBaseSha=destination.base_sha):
            gate.verify_github(receipt, v2.__getitem__)
            with patch.dict(v2, {v2_draft_url: [pr]}), self.assertRaisesRegex(gate.HandoffError, "lineage"):
                gate.verify_github(receipt, v2.__getitem__)
        with patch.dict(v2, {v2_list_url: {"total_count": 0, "workflow_runs": []}}):
            ci = gate.inspect_fixture_ci(receipt["execution"], receipt["checks"]["workerEdit"]["evidenceSha256"],
                                         gate.REHEARSAL_WRITER_BOT_ID, v2.__getitem__, destination=destination)
            self.assertEqual(ci["workflow"]["ref"], destination.branch)
            self.assertEqual(ci["workflow"]["inputs"], {"expected_head": head, "expected_base": destination.base_sha,
                                                        "expected_attempt": receipt["attemptNonce"], "rehearsal_mode": "full"})
        for steps in ([], [checkout], [dict(checkout, conclusion="skipped"), check_edit],
                      [checkout, dict(check_edit, status="in_progress")], [checkout, dict(check_edit, conclusion="skipped")],
                      [checkout, check_edit, check_edit], [checkout, dict(check_edit, number=1)]):
            with (self.subTest(steps=steps), patch.dict(jobs["jobs"][0], steps=steps),
                  self.assertRaisesRegex(gate.HandoffError, "checkout and edit verification steps")):
                gate.verify_github(receipt, github.__getitem__)
        for number in (True, 1.0):
            with self.subTest(number=number), self.assertRaises(gate.HandoffError):
                gate.verify_github(dict(receipt, draftNumber=number), github.__getitem__)
        for key, value in ((draft_url, [pr, pr]), (draft_url, [dict(pr, body="different execution")]),
                           (draft_url, [dict(pr, user={"id": 456, "type": "Bot"})]),
                           (commit_url, dict(commit, parents=[])),
                           (commit_url, dict(commit, tree={"sha": "2c6ae89b8f0476c6ee22413b5b011f60ab105604"})),
                           (run_url, dict(run, head_sha="b"*40)), (workflow_url, {"sha": "b"*40}),
                           (jobs_url, {"total_count": 0, "jobs": []}),
                           (jobs_url, dict(jobs, total_count=True)),
                           (jobs_url, dict(jobs, jobs=[dict(jobs["jobs"][0], run_attempt=True)])),
                           (jobs_url, {"total_count": 1, "jobs": [dict(jobs["jobs"][0], run_attempt=2)]})):
            with self.subTest(key=key, value=value), self.assertRaises(gate.HandoffError):
                gate.verify_github(receipt, (github | {key: value}).__getitem__)

        for key, changed in ((draft_url, []), (run_url, dict(run, run_attempt=2))):
            replies = iter([github[key], changed])
            with self.subTest(changed=key), self.assertRaises(gate.HandoffError):
                gate.verify_github(receipt, lambda url: next(replies) if url == key else github[url])
        for key, value in ((run_url, dict(run, created_at="2026-12-02T23:54:59Z")),
                           (jobs_url, {"total_count": 1, "jobs": [dict(jobs["jobs"][0], completed_at="2026-12-03T00:00:01Z")]})):
            with self.subTest(chronology=key), self.assertRaisesRegex(gate.HandoffError, "rehearsal receipt window"):
                gate.verify_github(receipt, (github | {key: value}).__getitem__)

        identity = (receipt["execution"], receipt["checks"]["workerEdit"]["evidenceSha256"], gate.REHEARSAL_WRITER_BOT_ID)
        located = gate.inspect_fixture_ci(*identity, github.__getitem__)
        self.assertEqual((located["status"], located["draftHead"], located["ciRunId"]), ("CI_RUN_LOCATED", head, 10))
        numeric_resource = receipt["execution"].replace(
            f"projects/{gate.PROJECT}/", f"projects/{gate.STAGING_PROJECT_NUMBER}/", 1)
        self.assertEqual(gate.inspect_fixture_ci(numeric_resource, *identity[1:], github.__getitem__), located)
        with self.assertRaisesRegex(gate.HandoffError, "execution or worker evidence mismatch"):
            gate.verify_github(dict(receipt, execution=numeric_resource), github.__getitem__)
        empty = github | {list_url: {"total_count": 0, "workflow_runs": []}}
        self.assertEqual(gate.inspect_fixture_ci(*identity, empty.__getitem__),
                         {"status": "NO_CI_RUN_VISIBLE", "draftNumber": 1, "draftHead": head,
                          "workflow": {"repository": gate.FIXTURE_REPO, "id": gate.CI_WORKFLOW_ID, "ref": branch,
                                       "inputs": {"expected_head": head, "expected_base": gate.FIXTURE_BASE}}})
        for key, value, reason in (
            (root, dict(repo, private=False), "repository identity"),
            (root, dict(repo, full_name="owner/another-repository"), "repository identity"),
            (root, dict(repo, default_branch="other"), "default branch changed"),
            (main_ref_url, dict(main_ref, object={"type": "commit", "sha": "b"*40}), "Git ref changed or is malformed: main"),
            (head_ref_url, dict(head_ref, object={"type": "commit", "sha": "b"*40}), "Git ref changed or is malformed"),
            (head_ref_url, {}, "Git ref changed or is malformed"),
            (head_ref_url, None, "Git ref changed or is malformed"),
            (head_ref_url, dict(head_ref, object={"type": "tag", "sha": head}), "Git ref changed or is malformed"),
            (workflow_meta_url, dict(workflow_meta, state="disabled_manually"), "workflow is missing, changed or inactive"),
            (workflow_url, dict(workflow_file, sha="c"*40), "checkout workflow changed"),
            (default_workflow_url, dict(workflow_file, sha="d"*40), "checkout workflow changed"),
        ):
            with self.subTest(discovery=key, value=value), self.assertRaisesRegex(gate.HandoffError, reason):
                gate.inspect_fixture_ci(*identity, (empty | {key: value}).__getitem__)
        for listing in (github, empty):
            for ref_url in (main_ref_url, head_ref_url):
                current = listing[ref_url]
                replies = iter([current, dict(current, object={"type": "commit", "sha": "b"*40})])
                with self.subTest(moved=ref_url, empty=listing is empty), self.assertRaisesRegex(gate.HandoffError, "Git ref changed"):
                    gate.inspect_fixture_ci(*identity, lambda url: next(replies) if url == ref_url else listing[url])
        replies = iter([head_ref, dict(head_ref, object={"type": "commit", "sha": "b"*40})])
        with self.assertRaisesRegex(gate.HandoffError, "Git ref changed"):
            gate.verify_github(receipt, lambda url: next(replies) if url == head_ref_url else github[url])
        for listing in ({"total_count": 0, "workflow_runs": []},
                        {"total_count": 1, "workflow_runs": [dict(run, id=11)]},
                        {"total_count": 1, "workflow_runs": [dict(run, run_attempt=2)]},
                        {"total_count": 2, "workflow_runs": [run, dict(run, id=11)]},
                        {"total_count": 2, "workflow_runs": [run]}):
            with self.subTest(verification_inventory=listing), self.assertRaisesRegex(gate.HandoffError, "exact-head inventory"):
                gate.verify_github(receipt, (github | {list_url: listing}).__getitem__)
        for listing in ({"total_count": 2, "workflow_runs": [run, dict(run, id=11)]},
                        {"total_count": 2, "workflow_runs": [run]}, {"total_count": 1, "workflow_runs": [dict(run, head_sha="c"*40)]}):
            with self.subTest(listing=listing), self.assertRaises(gate.HandoffError):
                gate.inspect_fixture_ci(*identity, (github | {list_url: listing}).__getitem__)
        in_progress = dict(run, status="in_progress", conclusion=None)
        live = github | {list_url: {"total_count": 1, "workflow_runs": [in_progress]}}
        self.assertIsNone(gate.inspect_fixture_ci(*identity, live.__getitem__)["conclusion"])
        with self.assertRaises(gate.HandoffError):
            gate.verify_github(receipt, (live | {run_url: in_progress}).__getitem__)

    def test_ci_discovery_stops_on_real_mission_or_missing_draft(self):
        api = Mock(side_effect=[{"id": gate.FIXTURE_ID, "full_name": gate.FIXTURE_REPO, "private": True, "default_branch": "main"}, []])
        signed = "projects/pbos-genesis-staging/locations/us-west1/jobs/" + gate.JOB + "/executions/" + gate.JOB + "-abc"
        with self.assertRaisesRegex(gate.HandoffError, "execution mismatch"):
            gate.inspect_fixture_ci(signed, "b" * 64, gate.REHEARSAL_WRITER_BOT_ID, api)
        api.assert_not_called()
        with self.assertRaisesRegex(gate.HandoffError, "exactly one"):
            gate.inspect_fixture_ci(self.receipt["execution"], "b" * 64, gate.REHEARSAL_WRITER_BOT_ID, api)
        self.assertEqual(api.call_count, 2)

    def test_readiness_execution_is_rejected_before_github_discovery(self):
        resource = self.receipt["execution"].replace("playbook-rehearsal", "playbook-readiness")
        api = Mock()
        with self.assertRaisesRegex(gate.HandoffError, "execution mismatch"):
            gate.inspect_fixture_ci(resource, "b" * 64, gate.REHEARSAL_WRITER_BOT_ID, api)
        api.assert_not_called()

    def test_withdrawn_review_after_provider_readback_blocks_signature(self):
        packet = {"receipt": self.receipt, "reviewComment": 12}
        review = {"id": 12, "user": {"id": gate.REVIEWER}, "issue_url": gate.ISSUE,
                  "body": "Independently verified MB-03 rehearsal PASS " + gate.digest(self.receipt)}
        with patch.object(gate, "load_packet", return_value=packet), \
                patch.object(gate, "gh_json", side_effect=[review, dict(review, body="Withdrawn")]), \
                patch.object(gate, "deployment", return_value=self.pins), patch.object(gate.time, "time_ns", return_value=int(self.now) * 10**9), \
                patch.object(gate, "verify_execution"), patch.object(gate, "verify_ack_drill", return_value={}), \
                patch.object(gate, "verify_github"), patch.object(gate, "check_credential_controls"), \
                self.assertRaisesRegex(gate.HandoffError, "Independent review"):
            gate.require_passing_rehearsal("--terminal-successor")

    def test_pre_signing_rechecks_numbered_version_states_after_github_verification(self):
        self.pins["upstreamVersion"] = "3"
        packet = {"receipt": self.receipt, "reviewComment": 12}
        review = {"id": 12, "user": {"id": gate.REVIEWER}, "issue_url": gate.ISSUE,
                  "body": "Independently verified MB-03 rehearsal PASS " + gate.digest(self.receipt)}
        prefix = "projects/" + gate.STAGING_PROJECT_NUMBER + "/secrets/"
        upstream, admin, writer, sandbox, drill_writer, drill_sandbox = [prefix + suffix for suffix in (
            "mb03-model-upstream-api-key/versions/3", gate.BROKER_ADMIN_SECRET + "/versions/1",
            "fixture-rehearsal-writer/versions/4", "fixture-rehearsal-vercel/versions/2",
            "fixture-drill-writer/versions/4", "fixture-drill-vercel/versions/2")]
        good = {upstream: "ENABLED", admin: "ENABLED", writer: "DISABLED", sandbox: "DESTROYED",
                drill_writer: "DISABLED", drill_sandbox: "DESTROYED"}
        changes = (
                (writer, "ENABLED", "fixture-rehearsal-writer"), (upstream, "DISABLED", "mb03-model-upstream"),
                (admin, "DESTROYED", gate.BROKER_ADMIN_SECRET), (sandbox, "DISABLED", "fixture-rehearsal-vercel"),
                (upstream, "swap", "identity"), (writer, "unavailable", "unavailable"),
                (writer, "DESTROYED", None), (writer, "DISABLED", None),
                (drill_writer, "ENABLED", "fixture-drill-writer"), (drill_sandbox, "ENABLED", "fixture-drill-vercel"),
                (drill_writer, "DESTROYED", None), (drill_sandbox, "DISABLED", None))
        credentials = dict(zip(gate.EPHEMERAL_CREDENTIAL_ENV, (drill_writer, drill_sandbox)))
        for target, changed, reason in changes:
            current = dict(good)
            def metadata(argv, **kwargs):
                self.assertEqual(argv[:4], ["gcloud", "secrets", "versions", "describe"])
                self.assertIn("--project=" + gate.PROJECT, argv)
                self.assertIn("--format=json(name,state)", argv)
                secret, = [arg[len("--secret="):] for arg in argv if arg.startswith("--secret=")]
                resource = prefix + secret + "/versions/" + argv[4]
                state = current[resource]
                if state == "unavailable":
                    raise subprocess.TimeoutExpired(argv, 15)
                return json.dumps({"name": writer if state == "swap" else resource,
                                   "state": "ENABLED" if state == "swap" else state}).encode()
            with self.subTest(target=target, changed=changed), patch.object(gate, "load_packet", return_value=packet), \
                    patch.object(gate, "gh_json", return_value=review), patch.object(gate, "deployment", return_value=self.pins), \
                    patch.object(gate.time, "time_ns", return_value=int(self.now) * 10**9), patch.object(gate, "verify_execution"), \
                    patch.object(gate, "verify_ack_drill", return_value=credentials), \
                    patch.object(gate, "verify_github", side_effect=lambda _: current.update({target: changed})), \
                    patch.object(gate.subprocess, "check_output", side_effect=metadata) as reads:
                if reason:
                    with self.assertRaisesRegex(gate.HandoffError, reason):
                        gate.require_passing_rehearsal("--terminal-successor")
                else:
                    gate.require_passing_rehearsal("--terminal-successor")
                    self.assertEqual(reads.call_count, 6)
        for shared in (writer, upstream):
            with self.subTest(shared=shared), patch.object(gate, "load_packet", return_value=packet), \
                    patch.object(gate, "gh_json", return_value=review), patch.object(gate, "deployment", return_value=self.pins), \
                    patch.object(gate.time, "time_ns", return_value=int(self.now) * 10**9), patch.object(gate, "verify_execution"), \
                    patch.object(gate, "verify_ack_drill", return_value=credentials | {"PBOS_REHEARSAL_WRITER_GRANT_JSON": shared}), \
                    patch.object(gate, "verify_github"), patch.object(gate.subprocess, "check_output") as reads, \
                    self.assertRaisesRegex(gate.HandoffError, "Conflicting rehearsal credential version"):
                gate.require_passing_rehearsal("--terminal-successor")
            reads.assert_not_called()

    def test_pin_change_during_github_readback_blocks_signature(self):
        packet = {"receipt": self.receipt, "reviewComment": 12}
        review = {"id": 12, "user": {"id": gate.REVIEWER}, "issue_url": gate.ISSUE,
                  "body": "Independently verified MB-03 rehearsal PASS " + gate.digest(self.receipt)}
        current = dict(self.pins)

        def read_github(_receipt):
            current["jobGeneration"] = "42"

        with patch.object(gate, "load_packet", return_value=packet), patch.object(gate, "gh_json", return_value=review), \
                patch.object(gate, "deployment", side_effect=lambda mode: dict(current)), patch.object(gate.time, "time_ns", return_value=int(self.now) * 10**9), \
                patch.object(gate, "check_credential_controls"), patch.object(gate, "verify_execution"), \
                patch.object(gate, "verify_ack_drill", return_value={}), patch.object(gate, "verify_github", side_effect=read_github), \
                self.assertRaisesRegex(gate.HandoffError, "jobGeneration"):
            gate.require_passing_rehearsal("--terminal-successor")

    def test_execution_readback_binds_attempt_runtime_and_pinned_child_image(self):
        index = json.dumps({"schemaVersion": 2, "mediaType": "application/vnd.oci.image.index.v1+json", "manifests": [{
            "platform": {"os": "linux", "architecture": "amd64"}, "digest": "sha256:" + "f" * 64,
            "mediaType": "application/vnd.oci.image.manifest.v1+json"}]}).encode()
        repository = "us-west1-docker.pkg.dev/pbos-genesis-staging/pbos-executor/mb03-playbook-controller@sha256:"
        container = {"command": ["/entry"], "args": ["controller", "--disposable-rehearsal"], "image": repository + "f" * 64,
                     "env": [{"name": name, "value": self.receipt["observedContract"][field]}
                             for field, name in gate.CONTROLLER_ENV_PINS.items()]}
        receipt = copy.deepcopy(self.receipt)
        nonce = "964d9946-79c8-4185-bbdf-3594d0a735b5"
        execution_disabled = {"name":"PBOS_MISSION_EXECUTION_APPROVED", "value":"false"}
        rehearsal_enabled = {"name":"PBOS_REHEARSAL_EXECUTION_APPROVED", "value":"true"}
        seed_state = {"name": "PBOS_REHEARSAL_STATE_SHA256", "value": receipt["seedStateSha256"]}
        broker_admin_key = {"name": gate.BROKER_ADMIN_SECRET, "key": "1"}
        broker_admin = {"name": "PBOS_MODEL_ADMIN_CREDENTIAL", "valueFrom": {"secretKeyRef": broker_admin_key}}
        container["env"].extend((execution_disabled, rehearsal_enabled, seed_state, broker_admin, *self.ephemeral_env()))
        receipt.update(attemptNonce=nonce, executionUid="exec-uid", executionJobUid="rehearsal-uid", executionJobGeneration="2",
                       executionStartedAt="2026-12-02T23:58:40Z", controllerIndexBase64=base64.b64encode(index).decode())
        receipt["plannedDeployment"]["jobUid"] = "mission-uid"
        receipt["observedContract"].update(controllerImage=repository + hashlib.sha256(index).hexdigest(),
            controllerEntrypoint=gate.digest({k: container[k] for k in ("command","args")}))
        labels = {"cloud.googleapis.com/location": "us-west1", "run.googleapis.com/job": "pbos-mb03-playbook-rehearsal",
                  "run.googleapis.com/jobUid": "rehearsal-uid", "run.googleapis.com/jobGeneration": "2"}
        task = {"serviceAccountName": "fixture", "maxRetries": 0, "timeoutSeconds": "600", "containers": [container]}
        container["volumeMounts"] = [{"name":"state","mountPath":"/var/lib/pbos-missions"},
                                     {"name":"evidence","mountPath":"/var/lib/pbos-evidence"}]
        container["env"].append({"name":"PBOS_REHEARSAL_STORAGE_ID", "value":nonce})
        container["env"].append({"name":"PBOS_DISPATCH_JOURNAL_BUCKET","value":"pbos-genesis-staging-mb03-rehearsal-journal"})
        task["volumes"] = [{"name": name, "csi": {"driver": "gcsfuse.run.googleapis.com", "volumeAttributes":
            {"bucketName": "pbos-genesis-staging-mb03-rehearsal", "mountOptions": "only-dir=rehearsals/" + nonce + "/" + name + ",uid=1000"}}}
            for name in ("state", "evidence")]
        observed = gate.storage_bindings(task)
        planned = {"stateDestination":"gs://runner-data/synthetic", "evidenceDestination":"gs://runner-data/synthetic/evidence",
                   "dispatchJournal":"gs://pbos-genesis-staging-mb03-dispatch-journal"}
        receipt["executionStorageBindings"] = observed
        receipt["plannedDeployment"]["storageBindings"] = planned
        for key in ("stateDestination", "evidenceDestination"):
            receipt["missionContract"][key] = planned[key]
            receipt["observedContract"][key] = observed[key]
        status = {"succeededCount": 1, "conditions": [{"type": "Completed", "status": "True"}],
                  "startTime": "2026-12-02T23:58:30Z", "completionTime": "2026-12-02T23:59:00Z"}
        execution = {"kind":"Execution", "metadata":{"name": "pbos-mb03-playbook-rehearsal-abc", "namespace":"211508256780",
                     "uid":"exec-uid", "labels":labels}, "spec": {"parallelism":1, "taskCount":1, "template":{"spec":task}}, "status":status}
        execution["metadata"]["annotations"] = {"run.googleapis.com/execution-environment": "gen2"}
        def job(name, runtime_task):
            return {"metadata":{"uid":name + "-uid","name":name,"namespace":"211508256780","generation":"3",
                    "labels":{"cloud.googleapis.com/location":gate.REGION}}, "status":{"observedGeneration":3,
                    "conditions":[{"type":"Ready","status":"True"}]},
                    "spec":{"template":{"spec":{"template":{"spec":runtime_task}}}}}
        protected = copy.deepcopy(task)
        protected["containers"][0]["env"][-1]["value"] = "pbos-genesis-staging-mb03-dispatch-journal"
        protected["containers"][0]["env"] = [e for e in protected["containers"][0]["env"] if e["name"] != "PBOS_REHEARSAL_STORAGE_ID"]
        for volume in protected["volumes"]:
            volume["csi"]["volumeAttributes"]["bucketName"] = "pbos-genesis-staging-mb03-execution-state"
            volume["csi"]["volumeAttributes"]["mountOptions"] = "only-dir=synthetic" + ("/evidence" if volume["name"] == "evidence" else "")
        get = lambda kind, name: job(name, protected if name == gate.JOB else task)
        bindings = gate.inspect_deployed_storage("pbos-mb03-playbook-rehearsal", get)
        for generation in (None, False, 0, "02"):
            def malformed_job(kind, name):
                obj = get(kind, name)
                obj["metadata"]["generation"] = obj["status"]["observedGeneration"] = generation
                return obj
            with self.subTest(storage_generation=generation), self.assertRaisesRegex(gate.HandoffError, "generation"):
                gate.inspect_deployed_storage(gate.REHEARSAL_JOB, malformed_job)
        self.assertEqual(bindings["bindings"], observed)
        with self.assertRaisesRegex(gate.HandoffError, "routing identity missing"):
            gate.inspect_deployed_storage("pbos-mb03-playbook-rehearsal", lambda _kind, name: job(name, protected))
        with self.assertRaisesRegex(gate.HandoffError, "separate disposable"):
            gate.inspect_deployed_storage(gate.JOB, Mock(side_effect=AssertionError("unexpected GET")))
        lookup = Mock(return_value=execution)
        source = "b2c2259d67f30ca068f32cd1889542991f294e42"
        receipt["plannedDeployment"]["playbookSource"] = source
        source_env = {"name": "PBOS_PLAYBOOK_SOURCE_SHA", "value": source}
        container["env"].append({"name": "PBOS_REHEARSAL_WRITER_BOT_ID", "value": str(gate.REHEARSAL_WRITER_BOT_ID)})
        container["env"].append({"name": "PBOS_PROVIDER_AUTHORITY_ID", "value": "reviewed-authority"})
        container["env"].extend([{"name": "PBOS_PROVIDER_PUBLIC_KEY_SHA256", "value": self.worker["providerPublicKeySha256"]},
                                 {"name": "PBOS_PROVIDER_ID", "value": self.worker["providerId"]},
                                 {"name": "PBOS_WORKER_ID", "value": "vercel-pbos-canary-01"}])
        container["env"].append(source_env)
        gate.verify_execution(receipt, lookup)
        lookup.assert_called_once_with("pbos-mb03-playbook-rehearsal-abc")
        with patch.dict(execution["metadata"]["annotations"], {"run.googleapis.com/vpc-access-egress": "all-traffic"}), \
                self.assertRaisesRegex(gate.HandoffError, "runtime policy differs"):
            gate.verify_execution(receipt, lookup)
        for target, overrides in ((task, {"timeoutSeconds": "1"}), (container, {"resources": {"limits": {"cpu": "2"}}}),
                                  (container, {"workingDir": "/tmp"}), (container, {"securityContext": {"runAsUser": 2000}})):
            with self.subTest(overrides=overrides), patch.dict(target, overrides), self.assertRaisesRegex(gate.HandoffError, "runtime policy differs"):
                gate.verify_execution(receipt, lookup)
        with patch.dict(receipt, writerBotId=124), self.assertRaisesRegex(gate.HandoffError, "writer"):
            gate.verify_execution(receipt, lookup)
        for label, field, malformed in (("jobUid", "executionJobUid", ""), ("jobGeneration", "executionJobGeneration", "0")):
            with (self.subTest(label=label), patch.dict(labels, {"run.googleapis.com/" + label: malformed}),
                  patch.dict(receipt, {field: malformed}), self.assertRaisesRegex(gate.HandoffError, "UID or generation")):
                gate.verify_execution(receipt, lookup)
        drill = {"name": "PBOS_REHEARSAL_DRAFT_ACK_DRILL", "value": "withhold-one-create-response"}
        with patch.dict(container, env=[*container["env"], drill]), self.assertRaisesRegex(gate.HandoffError, "drill override"):
            gate.verify_execution(receipt, lookup)
        with patch.dict(container, env=[*container["env"], *self.clean_neon_env()]):
            with self.assertRaisesRegex(gate.HandoffError, "Executed rehearsal Neon database"):
                gate.verify_execution(receipt, lookup)
            with patch.dict(receipt["brokerStreamProof"], neonBinding=gate.rehearsal_neon_binding(container)):
                gate.verify_execution(receipt, lookup)
                with patch.dict(receipt["brokerStreamProof"]["neonBinding"], neonEndpoint="ep-another"):
                    with self.assertRaisesRegex(gate.HandoffError, "Executed rehearsal Neon database"):
                        gate.verify_execution(receipt, lookup)
        with patch.dict(broker_admin_key, key="2"), self.assertRaisesRegex(gate.HandoffError, "different numbered secret"):
            gate.verify_execution(receipt, lookup)
        template = execution["spec"]["template"]
        with (
            patch.dict(broker_admin_key, name="execution-admin-alias"),
            patch.dict(template, metadata={"annotations": {
                "run.googleapis.com/secrets": f"execution-admin-alias:projects/{gate.PROJECT}/secrets/{gate.BROKER_ADMIN_SECRET}"
            }}),
            patch.dict(execution["metadata"]["annotations"], {
                "run.googleapis.com/secrets": f"execution-admin-alias:projects/{gate.STAGING_PROJECT_NUMBER}/secrets/{gate.BROKER_ADMIN_SECRET}"
            }),
        ):
            gate.verify_execution(receipt, lookup)
        for project, resolved_secret, reason in (("other-project", gate.BROKER_ADMIN_SECRET, "numbered staging"),
                                                 (gate.PROJECT, "other-secret", "different numbered secret")):
            with (
                self.subTest(execution_alias=resolved_secret, project=project),
                patch.dict(template, metadata={"annotations": {
                    "run.googleapis.com/secrets": f"{gate.BROKER_ADMIN_SECRET}:projects/{project}/secrets/{resolved_secret}"
                }}),
                self.assertRaisesRegex(gate.HandoffError, reason),
            ):
                gate.verify_execution(receipt, lookup)
        with patch.dict(seed_state, value="f" * 64), self.assertRaisesRegex(gate.HandoffError, "seed state digest"):
            gate.verify_execution(receipt, lookup)
        writer = next(e["valueFrom"]["secretKeyRef"] for e in container["env"] if e["name"] == "PBOS_REHEARSAL_WRITER_GRANT_JSON")
        with patch.dict(writer, key="5"), self.assertRaisesRegex(gate.HandoffError, "does not match the executed credential versions"):
            gate.verify_execution(receipt, lookup)
        with patch.dict(receipt["brokerStreamProof"], executionCompletedAt="2026-12-02T23:59:01Z"), \
                self.assertRaisesRegex(gate.HandoffError, "provider execution completion"):
            gate.verify_execution(receipt, lookup)
        container["env"].remove(source_env)
        for overrides in ([], [dict(source_env, value="a" * 40)], [source_env, source_env]):
            with self.subTest(overrides=overrides), patch.dict(container, env=[*container["env"], *overrides]), \
                    self.assertRaisesRegex(gate.HandoffError, "Playbook source|PBOS_PLAYBOOK_SOURCE_SHA"):
                gate.verify_execution(receipt, lookup)
        container["env"].append(source_env)
        with patch.dict(receipt["plannedDeployment"], playbookSource="b" * 40), self.assertRaisesRegex(gate.HandoffError, "Playbook source"):
            gate.verify_execution(receipt, lookup)
        # A different protected bucket is still distinct from the mission's state and journal.
        journal = next(e for e in container["env"] if e["name"] == "PBOS_DISPATCH_JOURNAL_BUCKET")
        with patch.dict(journal, value="pbos-genesis-staging-mb03-observation-state"), self.assertRaisesRegex(gate.HandoffError, "journal"):
            gate.inspect_deployed_storage("pbos-mb03-playbook-rehearsal", get)
        with patch.dict(task["volumes"][1]["csi"]["volumeAttributes"], bucketName="other-fixture-bucket"), self.assertRaisesRegex(gate.HandoffError, "direct write"):
            gate.verify_execution(receipt, lookup)
        with patch.dict(container["volumeMounts"][1], subPath="redirect"), self.assertRaisesRegex(gate.HandoffError, "redirected"):
            gate.verify_execution(receipt, lookup)
        with patch.dict(container, volumeMounts=[*container["volumeMounts"], {"name":"state","mountPath":"/var/lib/pbos-missions/genesis-state.json"}]), self.assertRaisesRegex(gate.HandoffError, "Shadowed"):
            gate.verify_execution(receipt, lookup)
        for prefix in ("only-dir=synthetic", "only-dir=synthetic/evidence/child", "", "only-dir=a,only-dir=b"):
            with self.subTest(prefix=prefix), patch.dict(task["volumes"][0]["csi"]["volumeAttributes"], mountOptions=prefix), \
                    self.assertRaisesRegex(gate.HandoffError, "overlaps|Ambiguous|direct write"):
                gate.verify_execution(receipt, lookup)
        with patch.dict(journal, value="pbos-genesis-staging-mb03-dispatch-journal"), self.assertRaisesRegex(gate.HandoffError, "overlaps"):
            gate.verify_execution(receipt, lookup)
        with patch.dict(receipt["observedContract"], evidenceDestination="gs://another/prefix"), \
                self.assertRaisesRegex(gate.HandoffError, "differs from Cloud Run mount"):
            gate.verify_execution(receipt, lookup)
        for name in ("PBOS_PLAYBOOK_IMAGE", "PBOS_REHEARSAL_STORAGE_ID"):
            entry = next(e for e in container["env"] if e["name"] == name)
            with self.subTest(name=name), patch.dict(entry, valueFrom={"secretKeyRef": {"name": "fixture", "key": "1"}}), \
                    self.assertRaisesRegex(gate.HandoffError, name):
                gate.verify_execution(receipt, lookup)
        for recorded_time in ("2026-12-02T23:58:29Z", "2026-12-02T23:59:01Z"):
            with self.subTest(recorded_time=recorded_time), patch.dict(receipt, executionStartedAt=recorded_time), \
                    self.assertRaisesRegex(gate.HandoffError, "provider execution window"):
                gate.verify_execution(receipt, lookup)
        with patch.dict(execution_disabled, value="true"), self.assertRaisesRegex(gate.HandoffError, "Mission 001 execution authority"):
            gate.verify_execution(receipt, lookup)
        with patch.dict(rehearsal_enabled, value="false"), self.assertRaisesRegex(gate.HandoffError, "explicit rehearsal authorization"):
            gate.verify_execution(receipt, lookup)
        for name in ("PBOS_SUCCESSOR_OWNER_NONCE", "PBOS_RECOVERY_APPROVAL_JSON",
                     "PBOS_GITHUB_APP_WRITER_GRANT_JSON", "PBOS_GITHUB_APP_INSTALLATION_TOKEN"):
            with self.subTest(name=name), patch.dict(container, env=[*container["env"], {"name": name, "value": "fixture"}]), \
                    self.assertRaisesRegex(gate.HandoffError, "Mission 001 execution authority"):
                gate.verify_execution(receipt, lookup)
        for obj, change, error in ((execution["metadata"], {"uid":"another"}, "UID"),
                (labels, {"run.googleapis.com/job": "pbos-mb03-playbook-readiness"}, "resource"),
                (receipt["plannedDeployment"], {"jobUid":"rehearsal-uid"}, "resource"),
                (task, {"maxRetries":1}, "complete once"), (status, {"failedCount":1}, "complete once"),
                (status, {"completionTime":"2026-12-04T00:00:00Z"}, "complete once"),
                (task, {"serviceAccountName":"different"}, "identity"), (container, {"args":["--boot"]}, "command"),
                (container, {"args":["other-script", "--disposable-rehearsal"]}, "command"),
                (container, {"command":["/other-executable"]}, "command"),
                (container, {"image":repository + "b" * 64}, "Linux image"),
                (receipt, {"controllerIndexBase64":"e30="}, "index"), (receipt, {"attemptNonce":"5ee562e8-d436-42ea-a442-093240c21971"}, "nonce"),
                (container, {"env":container["env"][1:]}, "PBOS_PLAYBOOK_IMAGE")):
            with self.subTest(change=change), patch.dict(obj, change), self.assertRaisesRegex(gate.HandoffError, error):
                gate.verify_execution(receipt, lookup)
