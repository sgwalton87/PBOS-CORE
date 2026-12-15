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
import rehearsal_controller_rollout as rollout
import recovery_custodian as custodian
import writer_handoff as gate
import successor_handoff as s
from test_continuation_review import failed_execution
from test_recovery_handoff import START, confirmation, utc

DIGEST = "sha256:5e45b6e393dba7ecb666fc7a7d9236b933731d3f13e9c0777fd085b14621e94f"
BOUND = s.binding("123", "a" * 40, s.WRITER, DIGEST)
NONCE = "9ab94732-bb86-42d5-9b13-8d04d5c37968"


class SuccessorHandoff(unittest.TestCase):
    def setUp(self):
        self.image = s.checked_image(DIGEST)
        c = {"image": self.image, "args": ["./node_modules/.bin/tsx", "pbos/tools/mb03-protected-playbook-codex.ts",
                                            "--recover-plan-ready"], "env": []}
        self.v1 = {"metadata": {"name": s.terminal.JOB, "uid": s.h.promotion["UID"], "namespace": "211508256780",
                                "generation": 40, "resourceVersion": "r",
                                "labels": {"cloud.googleapis.com/location":"us-west1"}},
                   "spec": {"template": {"metadata":{"annotations":{}}, "spec": {"template": {"spec": {"containers": [c]}}}}},
                   "status": {"observedGeneration": 40, "executionCount": 33, "conditions": [{"type":"Ready","status":"True"}],
                              "latestCreatedExecution": {"name":s.continuation.EXECUTION,"completionStatus":"EXECUTION_FAILED"}}}
        expected = copy.deepcopy(self.v1["spec"])
        s.h.promotion["container"](expected)["image"] = s.h.IMAGE
        self.addCleanup(patch.stopall)
        patch.object(s.h, "SPEC_HASH", s.checksum(expected)).start()
        self.v2 = {"uid":s.h.promotion["UID"], "generation":"40","observedGeneration":"40","etag":"e",
                   "terminalCondition":{"state":"CONDITION_SUCCEEDED"}, "executionCount":33,
                   "latestCreatedExecution":{"name":s.continuation.EXECUTION},
                   "template":{"taskCount":1,"template":{"maxRetries":0,"containers":[c]}}}
        self.resource = s.h.JOB[4:] + "/executions/" + s.terminal.JOB + "-fixture"
        self.posts = []

    def simulate_handoff_age(self, age):
        opened = "2026-12-02T07:29:17Z"
        run = {"id": 123, "run_attempt": 1, "head_sha": BOUND["sha"], "repository": {"full_name": gate.REPO},
               "head_branch": "main", "path": gate.WORKFLOW, "event": "workflow_dispatch",
               "actor": {"id": gate.OWNER_ID}, "status": "in_progress"}
        job = {"name": s.NAME, "status": "in_progress", "steps": [
            {"name": s.PRECHECK, "conclusion": "success"},
            {"name": s.WAIT, "status": "in_progress", "started_at": opened}]}
        reviews = [{"user": {"login": "PlaybookNoReply"}, "state": "approved",
                    "environments": [{"name": "pbos-genesis-staging"}]}]

        def check(bound, **kwargs):
            api = Mock(side_effect=[run, {"jobs": [job]}, reviews])
            return gate.approved_step(bound, api, lambda: gate.timestamp(opened) + age, **kwargs)
        patch.object(s, "approved_step", side_effect=check).start()
        return custodian.TerminalCustody("private-fixture", "public-fixture", DIGEST)

    def test_66_seconds_left_never_issues_a_grant_or_creates_the_marker(self):
        custody = self.simulate_handoff_age(12 * 60 - 66)
        w = custodian.writer
        with patch.object(custody, "preflight"), patch.object(w, "check_writer_access"), \
             patch.object(w, "disabled_predecessors"), patch.object(w, "verify_version_state"), \
             patch.object(w, "preflight_access_token"), patch.object(w, "app_jwt"), \
             patch.object(w.os, "open") as marker, patch.object(w, "github") as issue:
            with self.assertRaisesRegex(gate.HandoffError, "Insufficient protected handoff"):
                w.issue_and_watch(BOUND, custody)
            marker.assert_not_called()
            issue.assert_not_called()

    def test_18_seconds_left_never_opens_the_signer(self):
        custody = self.simulate_handoff_age(12 * 60 - 18)
        with patch.object(custody, "preflight"), patch.object(custody, "check_publication"), patch.object(custodian, "require_passing_rehearsal"), \
             patch.object(custodian.writer, "preflight_access_token"), \
             patch.object(custodian.subprocess, "check_output") as sign:
            with self.assertRaisesRegex(gate.HandoffError, "Insufficient protected handoff"):
                custody.confirm(BOUND, {"expires_at": "2099-12-02T08:00:00Z"}, "fixture")
            sign.assert_not_called()

    def test_on_time_start_passes_all_phase_budgets(self):
        custody = self.simulate_handoff_age(30)
        for reserve in (custody.issuance_budget, custody.signing_budget, custody.owner_timeout + custody.store_margin):
            self.assertTrue(custody.approved(BOUND, reserve))

    def test_owner_budget_rechecked_after_signing_before_nonce_prompt(self):
        custody = self.simulate_handoff_age(0)
        payload = {"expiresAt": "2099-12-02T08:00:00Z", "nonce": NONCE}
        def signer(*args, **kwargs):
            self.simulate_handoff_age(12 * 60 - 18)
            return b'{}'
        with patch.object(custody, "preflight"), patch.object(custody, "check_publication"), patch.object(custodian, "require_passing_rehearsal"), \
             patch.object(custodian.writer, "preflight_access_token"), patch.object(custody, "check_envelope", return_value=payload), \
             patch.object(custodian.subprocess, "check_output", side_effect=signer), patch.object(custodian.select, "select") as prompt, \
             patch.object(custodian.writer, "request") as store:
            with self.assertRaisesRegex(gate.HandoffError, "Insufficient protected handoff"):
                custody.confirm(BOUND, {"expires_at": payload["expiresAt"]}, "fixture")
            prompt.assert_not_called()
            store.assert_not_called()

    def test_owner_wait_uses_smaller_signed_and_reviewed_windows(self):
        # The signer timestamps before waiting for the passphrase. The old fixed
        # 90-second requirement rejected +71s even with 89 usable seconds left.
        for signing_age, elapsed_at_prompt, expected in (
                (0, 30, 90), (71, 101, 89), (100, 640, 20), (159, 185, 1), (160, 185, 0)):
            with self.subTest(signing_age=signing_age, workflow_age=elapsed_at_prompt):
                custody = self.simulate_handoff_age(0)
                opened = gate.timestamp("2026-12-02T07:29:17Z")
                completed = opened + elapsed_at_prompt
                expires = utc(completed - signing_age + 900)
                payload = {"expiresAt": expires, "nonce": NONCE}
                def signer(*args, **kwargs):
                    self.simulate_handoff_age(elapsed_at_prompt)
                    return b'{}'
                with patch.object(custody, "preflight"), patch.object(custody, "check_publication"), patch.object(custodian, "require_passing_rehearsal"), \
                     patch.object(custodian.time, "time", return_value=completed), \
                     patch.object(custodian.writer, "preflight_access_token"), \
                     patch.object(custody, "check_envelope", return_value=payload), \
                     patch.object(custodian.subprocess, "check_output", side_effect=signer), \
                     patch.object(custodian.select, "select", return_value=([], [], [])) as prompt, \
                     patch.object(custodian.writer, "request") as store:
                    with self.assertRaisesRegex(gate.HandoffError, "Owner did not confirm" if expected else "Insufficient time"):
                        custody.confirm(BOUND, {"expires_at": utc(completed + 3600)}, "fixture")
                    if expected:
                        self.assertEqual(prompt.call_args.args[3], expected)
                    else:
                        prompt.assert_not_called()
                    store.assert_not_called()

    def test_consumed_writer_version_rejected_and_fresh_version_matches_workflow(self):
        with self.assertRaises(ValueError):
            s.binding(BOUND["run"], BOUND["sha"], "12", DIGEST)
        self.assertEqual(s.WRITER, "13")
        workflow = (s.h.HERE.parents[1] / ".github/workflows/mb03-playbook-controller-image.yml").read_text()
        self.assertIn("inputs.writer_secret_version == '" + s.WRITER + "'", workflow.split("\n  mission-001-continuation:")[1])
        self.assertEqual(BOUND["approvalVersion"], "5")

    def test_only_the_deployed_digest_resolves_to_its_publication_commit(self):
        with patch.object(sys, "argv", ["successor_handoff.py", "--deployed-image-source"]), \
             patch.dict(s.os.environ, SUCCESSOR_IMAGE=DIGEST), patch("builtins.print") as output:
            s.main()
            output.assert_called_once_with("87fffbf53221cf4d6dc567d9a3f3803150a68137")
            with patch.dict(s.os.environ, SUCCESSOR_IMAGE="sha256:" + "a" * 64):
                with self.assertRaisesRegex(ValueError, "generation-40 controller digest"):
                    s.main()
                with self.assertRaisesRegex(ValueError, "Unreviewed successor"):
                    s.binding(BOUND["run"], BOUND["sha"], s.WRITER, s.os.environ["SUCCESSOR_IMAGE"])

    def request(self, method, url, data=None):
        if method == "GET":
            return copy.deepcopy({s.h.promotion["ENDPOINT"]:self.v1, s.h.JOB:self.v2, s.PREDECESSOR_PATH:failed_execution()}[url])
        self.assertEqual((method, url), ("POST", s.h.JOB + ":run"))
        self.posts.append(data)
        return {"metadata":{"name":self.resource}}

    def submit(self, **changes):
        fields = dict(BOUND, **changes)
        return s.h.submit(BOUND, START, self.request, Mock(return_value=[confirmation(**fields)]),
                          lambda:START, self.fail, previous=s.continuation.EXECUTION,
                          prepare=lambda req, ticket:s.baseline(req, BOUND, ticket["nonce"]))

    def test_single_request_matches_approved_mode_versions_digest_and_nonce(self):
        self.assertEqual(self.submit(), self.resource)
        override, = self.posts[0]["overrides"]["containerOverrides"]
        self.assertEqual(override["args"][-1], "--terminal-successor")
        self.assertEqual(override["env"][-1], {"name":"PBOS_SUCCESSOR_OWNER_NONCE","value":NONCE})
        s.h.verify_executed_refs({"maxRetries":0,"containers":[dict(override,image=self.image)]}, s.WRITER,
                                 approval_version=s.APPROVAL,mode="--terminal-successor",images=(self.image,))
        self.assertEqual(len(self.posts), 1)

    def test_ticket_or_controller_drift_stops_before_post(self):
        for field, value in dict(controllerDigest=s.h.IMAGE.split("@")[1], approvalVersion="4",
                                 generation=39,scopeDigest=s.h.DIGEST).items():
            with self.subTest(field=field), self.assertRaises(ValueError):
                self.submit(**{field:value})
        for target, mutation in ((self.v1["metadata"], {"generation":39}), (self.v1["status"], {"executionCount":32}),
                                 (self.v2["template"]["template"], {"maxRetries":1}),
                                 (s.h.promotion["container"](self.v1["spec"]), {"env":[{"name":"extra"}]})):
            with patch.dict(target, mutation), self.assertRaises(ValueError):
                self.submit()
        self.assertEqual(self.posts, [])

    def test_predecessor_identity_drift_stops_promotion_and_submission(self):
        changed = failed_execution()
        changed["metadata"]["uid"] = "historical-execution-name-with-different-uid"
        with patch(__name__ + ".failed_execution", return_value=changed):
            with self.assertRaisesRegex(ValueError, "failed successor execution"):
                self.submit()
            self.assertEqual(self.posts, [])
            self.v1["metadata"]["generation"] = self.v1["status"]["observedGeneration"] = 39
            s.h.promotion["container"](self.v1["spec"])["image"] = s.continuation.IMAGE
            request = Mock(side_effect=self.request)
            with self.assertRaisesRegex(ValueError, "failed successor execution"):
                s.rollout(request, DIGEST, "--apply")
            self.assertEqual([call.args[0] for call in request.call_args_list], ["GET", "GET"])

    def test_wrong_region_blocks_before_dry_run(self):
        self.v1["metadata"]["generation"] = self.v1["status"]["observedGeneration"] = 39
        s.h.promotion["container"](self.v1["spec"])["image"] = s.continuation.IMAGE
        request = Mock(side_effect=self.request)
        self.v1["metadata"]["labels"]["cloud.googleapis.com/location"] = "us-east1"
        with self.assertRaisesRegex(ValueError, "region"):
            s.rollout(request, DIGEST, "--apply")
        self.assertEqual([call.args[0] for call in request.call_args_list], ["GET"])

    def test_reconstruct_rollout_from_audit_and_live_config_without_dispatch(self):
        current = copy.deepcopy(self.v1)
        current["status"]["executionCount"] = 34
        current["status"]["latestCreatedExecution"]["name"] = s.terminal.JOB + "-later"
        record = {"logName": s.ROLLOUT_LOG, "insertId": s.ROLLOUT_EVENT, "timestamp": s.ROLLOUT_TIME,
                  "resource": {"type": "cloud_run_job", "labels": {"job_name": s.terminal.JOB,
                      "location": s.REGION, "project_id": s.terminal.PROJECT}},
                  "protoPayload": {"serviceName": "run.googleapis.com", "methodName": "/Jobs.ReplaceJob",
                      "resourceName": f"namespaces/{s.terminal.PROJECT}/jobs/{s.terminal.JOB}", "response": self.v1}}
        def inspect(records):
            cloud = Mock(side_effect=[json.dumps(records), json.dumps(current)])
            try:
                return s.inspect_deployed_rollout(cloud)
            finally:
                self.assertEqual(cloud.call_args_list[0].args[:2], ("logging", "read"))
                if cloud.call_count == 2:
                    self.assertEqual(cloud.call_args.args[:3], ("run", "jobs", "describe"))
                self.assertLessEqual(cloud.call_count, 2)
        result = inspect([record])
        self.assertEqual((result["countAtRollout"], result["currentCount"], result["missionAuthorized"]), (33, 34, False))
        for records in ([], [record, record], [dict(record, insertId="wrong")]):
            with self.subTest(records=len(records)), self.assertRaises(ValueError):
                inspect(records)
        for obj, fields in ((record["protoPayload"], {"status": {"code": 7}}),
                            (self.v1["status"], {"executionCount": 34}),
                            (current["metadata"], {"generation": 41}),
                            (current["metadata"], {"namespace": "another-project"}),
                            (current["status"], {"conditions": [{"type":"Ready", "status":"False"}]}),
                            (current["status"], {"executionCount": 32}),
                            (current["status"], {"latestCreatedExecution": {"name":s.continuation.EXECUTION}}),
                            (s.h.promotion["container"](current["spec"]), {"image": s.h.IMAGE})):
            with self.subTest(fields=fields), patch.dict(obj, fields), self.assertRaises(ValueError):
                inspect([record])

    def rehearsal_transition_exports(self):
        job = copy.deepcopy(self.v1)
        execution = failed_execution()
        execution["kind"] = "Execution"
        execution["metadata"].update(name=s.terminal.JOB + "-later",
                                     uid="7d7bd458-3c37-4c8d-b346-e772af5c1b1d", namespace="211508256780")
        execution["metadata"]["labels"]["run.googleapis.com/jobGeneration"] = "40"
        job["status"]["latestCreatedExecution"]["name"] = execution["metadata"]["name"]
        job["status"]["executionCount"] = 34
        return job, execution

    def test_local_transition_preview_binds_only_image_change_and_latest_execution(self):
        job, execution = self.rehearsal_transition_exports()
        core, candidate = "a" * 40, "sha256:" + "b" * 64
        original = copy.deepcopy(job)
        candidate_spec = copy.deepcopy(job["spec"])
        s.h.promotion["container"](candidate_spec)["image"] = s.checked_image(candidate)
        before = s.checksum(execution)
        preview = s.preview_rehearsal_image_transition(job, execution, core, candidate)
        plan = preview["plan"]
        self.assertEqual(preview["status"], "IMAGE_TRANSITION_PREVIEW")
        self.assertFalse(preview["missionAuthorized"])
        self.assertEqual(preview["planSha256"], s.checksum(plan))
        self.assertEqual((plan["executionCount"], plan["latestExecutionUid"], plan["latestExecutionSha256"]),
                         (34, execution["metadata"]["uid"], before))
        self.assertEqual((plan["generation"], plan["resourceVersion"], plan["currentImage"], plan["candidateImage"]),
                         (40, "r", self.image, s.checked_image(candidate)))
        self.assertEqual(plan["candidateCore"], core)
        self.assertEqual(plan["currentSpecSha256"], s.checksum(original["spec"]))
        self.assertEqual(plan["candidateSpecSha256"], s.checksum(candidate_spec))
        self.assertEqual(job, original)
        self.assertEqual(s.checksum(execution), before)
        self.assertNotIn("PBOS_SUCCESSOR_OWNER_NONCE", json.dumps(preview))

    def test_local_transition_preview_refuses_active_unrelated_or_changed_exports(self):
        job, execution = self.rehearsal_transition_exports()
        core, candidate = "a" * 40, "sha256:" + "b" * 64
        for target, changes in (
                (job["metadata"], {"generation": 41}),
                (job["status"], {"executionCount": 32}),
                (job["status"]["latestCreatedExecution"], {"completionStatus": "EXECUTION_RUNNING"}),
                (job["status"]["latestCreatedExecution"], {"name": s.terminal.JOB + "-other"}),
                (s.h.promotion["container"](job["spec"]), {"env": [{"name": "UNREVIEWED"}]}),
                (execution["metadata"], {"namespace": "wrong-project"}),
                (execution["metadata"]["labels"], {"run.googleapis.com/jobUid": "wrong-job"}),
                (execution["metadata"]["labels"], {"run.googleapis.com/jobGeneration": "39"}),
                (execution["metadata"]["labels"], {"cloud.googleapis.com/location": "us-east1"}),
                (execution["status"], {"runningCount": 1}),
                (execution["status"], {"conditions": [{"type": "Completed", "status": "Unknown"}]}),
                (execution["status"], {"completionTime": ""})):
            with self.subTest(changes=changes), patch.dict(target, changes), self.assertRaises(ValueError):
                s.preview_rehearsal_image_transition(job, execution, core, candidate)
        for new_core, new_image in ((core, DIGEST), (s.DEPLOYED_IMAGE_SOURCE, candidate), (core, "latest")):
            with self.subTest(candidate=new_image), self.assertRaises(gate.HandoffError):
                s.preview_rehearsal_image_transition(job, execution, new_core, new_image)

    def test_transition_preview_cli_uses_only_local_files(self):
        job, execution = self.rehearsal_transition_exports()
        with tempfile.TemporaryDirectory() as directory:
            files = [Path(directory) / name for name in ("job.json", "execution.json")]
            for path, value in zip(files, (job, execution)):
                path.write_text(json.dumps(value), encoding="utf-8")
            args = [str(s.__file__), "--preview-rehearsal-image-transition", *map(str, files),
                    "a" * 40, "sha256:" + "b" * 64]
            with patch.object(sys, "argv", args), patch.dict(s.os.environ, clear=True), patch("builtins.print") as output, \
                    patch.object(s.h, "request_cloud") as request, patch.object(s.terminal, "cloud") as cloud:
                s.main()
                request.assert_not_called()
                cloud.assert_not_called()
                self.assertEqual(json.loads(output.call_args.args[0])["plan"]["executionCount"], 34)
            result = subprocess.run([sys.executable, *args[:-1], "latest"], capture_output=True,
                                    text=True, env={}, timeout=10)
            self.assertEqual(result.returncode, 1)
            self.assertEqual(result.stdout, "")
            self.assertEqual(result.stderr.strip(), "Exact controller digest required")

    def reviewed_transition_fixture(self, *, update_worker=False):
        before, execution = self.rehearsal_transition_exports()
        predecessor = s.PACKET["decision"]["laterBoot"]["image"]
        s.h.promotion["container"](before["spec"])["env"] = [{"name": "PBOS_PLAYBOOK_IMAGE", "value": predecessor}]
        baseline_spec = copy.deepcopy(before["spec"])
        s.h.promotion["container"](baseline_spec)["image"] = s.h.IMAGE
        self.enterContext(patch.object(s.h, "SPEC_HASH", s.checksum(baseline_spec)))
        children = [{"mediaType": "application/vnd.oci.image.manifest.v1+json", "digest": "sha256:" + "d" * 64,
                     "platform": {"os": "linux", "architecture": "amd64"}}]
        index = {"schemaVersion": 2, "mediaType": "application/vnd.oci.image.index.v1+json", "manifests": children}
        preview = s.preview_rehearsal_image_transition(before, execution, "a" * 40, "sha256:" + s.checksum(index),
                                                       update_worker=update_worker)
        # Registry digests hash the exact serialized bytes, including whitespace.
        index_bytes = json.dumps(index, sort_keys=True, separators=(",", ":")).encode()
        after = copy.deepcopy(before)
        after["metadata"].update(generation=41, resourceVersion="different")
        after["status"]["observedGeneration"] = 41
        container = s.h.promotion["container"](after["spec"])
        container["image"] = preview["plan"]["candidateImage"]
        if update_worker:
            container["env"][0]["value"] = s.REHEARSAL_WORKER_IMAGE
        return before, execution, after, index_bytes, preview

    def generation_41_fixture(self):
        _, execution, job, index, previous = self.reviewed_transition_fixture(update_worker=True)
        name = s.terminal.JOB + "-gj87g"
        execution["metadata"]["name"] = name
        job["status"]["latestCreatedExecution"]["name"] = name
        s.h.promotion["container"](job["spec"])["image"] = s.checked_image(s.REHEARSAL_CONTROLLER_DIGEST)
        self.enterContext(patch.object(s, "REHEARSAL_SPEC_SHA", s.checksum(job["spec"])))
        self.enterContext(patch.object(s, "REHEARSAL_EXECUTION_SHA", s.checksum(execution)))
        digest = previous["plan"]["candidateImage"].split("@")[1]
        return job, execution, index, digest

    def generation_49_fixture(self):
        job, execution, index, digest = self.generation_41_fixture()
        job["metadata"]["generation"] = job["status"]["observedGeneration"] = 49
        task = job["spec"]["template"]["spec"]["template"]["spec"]
        task.update(serviceAccountName="fixture-controller@example.invalid", maxRetries=0, timeoutSeconds="900",
                    volumes=[{"name": "fixture-state", "csi": {"driver": "gcsfuse.run.googleapis.com"}}])
        container = s.h.promotion["container"](job["spec"])
        container.update(image=s.FORWARD_CONTROLLER_IMAGE, command=["node"], resources={"limits": {"memory": "1Gi"}})
        container["env"].extend([
            {"name": "PBOS_MISSION_EXECUTION_APPROVED", "value": "true"},
            {"name": "PBOS_MODEL_ADMIN_CREDENTIAL", "valueFrom": {
                "secretKeyRef": {"name": "fixture-existing-admin", "key": "1"}}},
            {"name": "PBOS_STATE_DESTINATION", "value": "gs://fixture-existing-state/synthetic"},
        ])
        self.enterContext(patch.object(s, "FORWARD_SPEC_SHA", s.checksum(job["spec"])))
        publication = {"runId": "1001", "sourceCommit": "a" * 40, "artifactId": 1234,
                       "artifactSha256": "sha256:" + "e" * 64, "image": s.checked_image(digest),
                       "controllerAmd64Image": s.checked_image("sha256:" + "d" * 64)}
        preview = s.preview_rehearsal_image_transition(job, execution, publication["sourceCommit"], digest,
                                                       forward_publication=publication, workflow_core="b" * 40)
        after = copy.deepcopy(job)
        after["metadata"].update(generation=50, resourceVersion="generation-50-revision")
        after["status"]["observedGeneration"] = 50
        s.h.promotion["container"](after["spec"])["image"] = publication["image"]
        s.mission_execution_flag(after["spec"])["value"] = "false"
        return job, execution, after, index, publication, preview

    def generation_50_fixture(self):
        _, execution, before, index, publication, _ = self.generation_49_fixture()
        s.h.promotion["container"](before["spec"])["image"] = s.checked_image(s.GEN50_INDEX_DIGEST)
        self.enterContext(patch.object(s, "GEN50_SPEC_SHA", s.checksum(before["spec"])))
        preview = self.preview_50(before, execution, publication)
        return before, execution, index, publication, preview

    @staticmethod
    def preview_50(before, execution, publication):
        return s.preview_rehearsal_image_transition(before, execution, publication["sourceCommit"],
            publication["image"].split("@")[1], forward_publication=publication, workflow_core="b" * 40)

    def test_generation_51_refresh_can_only_change_disabled_image(self):
        before, execution, index, publication, _ = self.generation_50_fixture()
        before["metadata"].update(generation=51, resourceVersion="generation-51-revision")
        before["status"]["observedGeneration"] = 51
        s.h.promotion["container"](before["spec"])["image"] = s.checked_image(s.GEN51_INDEX_DIGEST)
        with patch.object(s, "GEN51_SPEC_SHA", s.checksum(before["spec"])):
            plan = self.preview_50(before, execution, publication)
            self.assertEqual(plan["plan"]["schema"], s.DISABLED_SCHEMAS[51])
            after = copy.deepcopy(before)
            after["metadata"].update(generation=52, resourceVersion="generation-52-revision")
            after["status"]["observedGeneration"] = 52
            s.h.promotion["container"](after["spec"])["image"] = publication["image"]
            receipt = s.verify_rehearsal_image_transition(plan, plan["planSha256"], before, execution, after, index)
            self.assertEqual((receipt["generation"], receipt["executionCount"]), (52, 34))
            after["status"]["executionCount"] += 1
            with self.assertRaises(s.HandoffError):
                s.verify_rehearsal_image_transition(plan, plan["planSha256"], before, execution, after, index)

    def test_generation_50_image_only_lost_ack_readback_preserves_disabled_state_and_history(self):
        before, execution, index, publication, preview = self.generation_50_fixture()
        self.assertEqual(preview["plan"]["schema"], s.DISABLED_SCHEMAS[50])
        self.assertTrue(preview["missionExecutionDisabled"])
        after = copy.deepcopy(before)
        after["metadata"].update(generation=51, resourceVersion="revision-51")
        after["status"]["observedGeneration"] = 51
        s.h.promotion["container"](after["spec"])["image"] = publication["image"]
        request = Mock(side_effect=[before, execution, {"spec": after["spec"]}, OSError("lost ack"), after])
        result = s.rollout_reviewed_rehearsal_transition(request, "--apply", preview, preview["planSha256"], index, pause=self.fail)
        self.assertEqual((result["generation"], result["executionCount"]), (51, 34))
        self.assertFalse(result["missionAuthorized"])
        self.assertTrue(result["missionExecutionDisabled"])
        writes = [c.args for c in request.call_args_list if c.args[0] != "GET"]
        endpoint = s.h.promotion["ENDPOINT"]
        self.assertEqual([args[:2] for args in writes], [("PUT", endpoint+"?dryRun=all"), ("PUT", endpoint)])
        for args in writes:
            self.assertEqual(args[2]["spec"], after["spec"])
        s.mission_execution_flag(after["spec"])["value"] = "true"
        with self.assertRaises(ValueError):
            s.verify_rehearsal_image_transition(preview, preview["planSha256"], before, execution, after, index)

    def test_generation_50_rejects_drift_missing_publication_and_repackaged_runtime(self):
        before, execution, index, publication, _ = self.generation_50_fixture()
        with self.assertRaises(ValueError):
            s.preview_rehearsal_image_transition(before, execution, "a" * 40, publication["image"].split("@")[1])
        for obj, field, value in [(s.mission_execution_flag(before["spec"]), "value", "true"),
                                  (before["spec"], "added", True), (before["status"], "executionCount", 35),
                                  (execution["metadata"], "uid", "changed"),
                                  (s.worker_image_pin(before["spec"]), "value", "changed")]:
            with self.subTest(field=field), patch.dict(obj, {field:value}), self.assertRaises(ValueError):
                self.preview_50(before, execution, publication)
        other = json.loads(index)
        other["manifests"][0]["digest"] = s.GEN50_AMD64_DIGEST
        raw = json.dumps(other).encode()
        reused = {**publication, "image": s.checked_image("sha256:" + hashlib.sha256(raw).hexdigest()),
                  "controllerAmd64Image": s.checked_image(s.GEN50_AMD64_DIGEST)}
        preview = self.preview_50(before, execution, reused)
        with self.assertRaisesRegex(ValueError, "change the runnable"):
            s.reviewed_transition(preview, preview["planSha256"], before, execution, raw)

    def test_generation_49_baseline_uses_existing_forward_candidate_and_publication(self):
        candidate = json.loads((s.h.HERE.parents[1] / "infra/mb03/mission-001-forward-candidate.json").read_text())
        self.assertEqual(s.FORWARD_SPEC_SHA, candidate["deployment"]["jobSpecSha256"])
        self.assertEqual(s.FORWARD_CONTROLLER_IMAGE, candidate["deployment"]["controllerImage"])
        self.assertEqual(candidate["deployment"]["jobGeneration"], "49")
        self.assertEqual(candidate["baselineCount"], 34)
        self.assertEqual(candidate["latestExecution"], s.terminal.JOB + "-gj87g")
        self.assertFalse(candidate["executionAuthorized"])
        self.assertEqual(s.FORWARD_CONTROLLER_IMAGE,
                         s.checked_image("sha256:" + hashlib.sha256(s.CLOSING_INDEX.read_bytes()).hexdigest()))

    def test_generation_49_disabled_preview_binds_publication_and_changes_only_image_and_flag(self):
        before, execution, after, index, publication, preview = self.generation_49_fixture()
        plan = preview["plan"]
        self.assertEqual(plan["schema"], s.FORWARD_DISABLED_SCHEMA)
        self.assertEqual(plan["workflowCore"], "b" * 40)
        self.assertEqual(plan["candidateCore"], publication["sourceCommit"])
        self.assertEqual(plan["imagePublication"], publication)
        self.assertIsNot(plan["imagePublication"], publication)
        self.assertEqual(plan["candidateSpecSha256"], s.checksum(after["spec"]))
        self.assertIs(preview["missionExecutionDisabled"], True)
        self.assertIs(preview["missionAuthorized"], False)
        self.assertEqual(s.mission_execution_flag(before["spec"])["value"], "true")
        preserved = copy.deepcopy(after["spec"])
        s.h.promotion["container"](preserved)["image"] = s.FORWARD_CONTROLLER_IMAGE
        s.mission_execution_flag(preserved)["value"] = "true"
        self.assertEqual(preserved, before["spec"])
        parity = s.prospective_rehearsal_image_parity(preview, preview["planSha256"], before, execution, index)
        self.assertEqual(parity["status"], "REHEARSAL_IMAGE_PINS_MATCH_PROPOSAL")
        self.assertIs(parity["missionExecutionDisabled"], True)
        verified = s.verify_rehearsal_image_transition(preview, preview["planSha256"], before, execution, after, index)
        self.assertEqual((verified["generation"], verified["executionCount"]), (50, 34))
        self.assertIs(verified["missionExecutionDisabled"], True)
        self.assertIs(verified["missionAuthorized"], False)

    def test_generation_49_requires_explicit_publication_and_preserves_old_mode_boundaries(self):
        before, execution, _, _, publication, _ = self.generation_49_fixture()
        source, digest = publication["sourceCommit"], publication["image"].split("@")[1]
        for options in ({}, {"workflow_core": "b" * 40},
                        {"forward_publication": publication},
                        {"forward_publication": publication, "workflow_core": "b" * 40, "update_worker": True}):
            with self.subTest(options=sorted(options)), self.assertRaises(ValueError):
                s.preview_rehearsal_image_transition(before, execution, source, digest, **options)
        old, old_execution, _, old_digest = self.generation_41_fixture()
        for options in ({"forward_publication": publication, "workflow_core": "b" * 40}, {"workflow_core": "b" * 40}):
            with self.subTest(options=sorted(options)), self.assertRaises(ValueError):
                s.preview_rehearsal_image_transition(old, old_execution, source, old_digest, **options)

    def test_generation_49_rejects_missing_duplicate_nonliteral_or_malformed_execution_flag(self):
        before, execution, _, _, publication, _ = self.generation_49_fixture()
        container = s.h.promotion["container"](before["spec"])
        flag = s.mission_execution_flag(before["spec"])
        other = [entry for entry in container["env"] if entry is not flag]
        invalid = [[], [flag, flag], [{"name": flag["name"], "value": "TRUE"}],
                   [{"name": flag["name"], "value": False}],
                   [{"name": flag["name"], "valueFrom": {"secretKeyRef": {"name": "switch", "key": "1"}}}],
                   [{**flag, "valueFrom": {}}], [{"name": flag["name"]}]]
        for replacement in invalid:
            changed = copy.deepcopy(before)
            s.h.promotion["container"](changed["spec"])["env"] = other + replacement
            with self.subTest(replacement=replacement), patch.object(s, "FORWARD_SPEC_SHA", s.checksum(changed["spec"])), \
                    self.assertRaisesRegex(ValueError, "literal true/false mission execution flag"):
                s.preview_rehearsal_image_transition(changed, execution, publication["sourceCommit"],
                    publication["image"].split("@")[1], forward_publication=publication, workflow_core="b" * 40)
        disabled = copy.deepcopy(before["spec"])
        s.mission_execution_flag(disabled)["value"] = "false"
        candidate = s.candidate_spec(disabled, publication["image"], False, disable_mission=True)
        self.assertEqual(s.mission_execution_flag(candidate)["value"], "false")
        self.assertEqual(len(s.h.promotion["container"](candidate)["env"]), len(container["env"]))

    def test_generation_49_rejects_substituted_or_incomplete_publication_evidence(self):
        before, execution, _, index, publication, preview = self.generation_49_fixture()
        invalid = [{**publication, "runId": "0"}, {**publication, "runId": 1001},
                   {**publication, "artifactId": True}, {**publication, "artifactId": 0},
                   {**publication, "artifactId": 2**53}, {**publication, "artifactSha256": "e" * 64},
                   {**publication, "sourceCommit": "c" * 40}, {**publication, "image": s.FORWARD_CONTROLLER_IMAGE},
                   {**publication, "controllerAmd64Image": "registry.invalid/controller@sha256:" + "d" * 64},
                   {**publication, "extra": True},
                   *[{key: value for key, value in publication.items() if key != missing} for missing in publication]]
        for evidence in invalid:
            with self.subTest(fields=evidence), self.assertRaises(ValueError):
                s.preview_rehearsal_image_transition(before, execution, publication["sourceCommit"],
                    publication["image"].split("@")[1], forward_publication=evidence, workflow_core="b" * 40)
        for workflow_core in (None, "b" * 39, "main", 1):
            with self.subTest(workflow_core=workflow_core), self.assertRaises(ValueError):
                s.preview_rehearsal_image_transition(before, execution, publication["sourceCommit"],
                    publication["image"].split("@")[1], forward_publication=publication, workflow_core=workflow_core)
        changed = {**publication, "controllerAmd64Image": s.checked_image("sha256:" + "c" * 64)}
        substituted = s.preview_rehearsal_image_transition(before, execution, publication["sourceCommit"],
            publication["image"].split("@")[1], forward_publication=changed, workflow_core="b" * 40)
        with self.assertRaisesRegex(ValueError, "AMD64 image differs"):
            s.prospective_rehearsal_image_parity(substituted, substituted["planSha256"], before, execution, index)
        for field, value in (("workflowCore", "c" * 40), ("imagePublication", {**publication, "runId": "1002"})):
            modified = copy.deepcopy(preview)
            modified["plan"][field] = value
            with self.subTest(field=field), self.assertRaisesRegex(ValueError, "reviewed plan"):
                s.reviewed_transition(modified, preview["planSha256"], before, execution, index)

    def test_generation_49_disabled_approval_cannot_be_confused_with_image_only_approval(self):
        before, execution, after, index, publication, preview = self.generation_49_fixture()
        sha = preview["planSha256"]
        comment = s.approval_comment(sha, 49, disabled=True)
        self.assertIn("with live execution disabled", comment)
        protected = {**preview, "controllerAmd64Image": publication["controllerAmd64Image"],
                     "requiredApprovalComment": comment}
        self.assertEqual(s.verify_rehearsal_image_transition(protected, sha, before, execution, after, index),
                         s.verify_rehearsal_image_transition(preview, sha, before, execution, after, index))
        invalid = [dict(protected, requiredApprovalComment=s.approval_comment(sha, 49)),
                   dict(protected, controllerAmd64Image=publication["image"]),
                   dict(protected, missionExecutionDisabled=False), dict(protected, missionExecutionDisabled=1),
                   {key: value for key, value in protected.items() if key != "missionExecutionDisabled"}]
        for changed in invalid:
            with self.subTest(changed=changed), self.assertRaises(ValueError):
                s.verify_rehearsal_image_transition(changed, sha, before, execution, after, index)

    def test_generation_49_disabled_rollout_previews_or_writes_once_and_reconciles_lost_ack(self):
        before, execution, after, index, _, preview = self.generation_49_fixture()
        endpoint = s.h.promotion["ENDPOINT"]
        execution_path = endpoint.rsplit("/jobs/", 1)[0] + "/executions/" + execution["metadata"]["name"]
        for mode, lost_ack in (("--preview", False), ("--apply", False), ("--apply", True)):
            with self.subTest(mode=mode, lost_ack=lost_ack):
                outputs = [before, execution, {"spec": after["spec"]}]
                if mode == "--apply":
                    outputs.extend([OSError("lost acknowledgement") if lost_ack else {}, after])
                else:
                    outputs.append(before)
                request = Mock(side_effect=outputs)
                result = s.rollout_reviewed_rehearsal_transition(request, mode, preview, preview["planSha256"], index, pause=self.fail)
                expected = [("GET", endpoint), ("GET", execution_path), ("PUT", endpoint + "?dryRun=all")]
                if mode == "--apply":
                    expected.append(("PUT", endpoint))
                self.assertEqual([call.args[:2] for call in request.call_args_list], expected + [("GET", endpoint)])
                self.assertEqual(result["generation"], 50 if mode == "--apply" else 49)
                self.assertEqual(result["executionCount"], 34)
                self.assertIs(result["missionExecutionDisabled"], True)
                self.assertIs(result["missionAuthorized"], False)
                for call in request.call_args_list:
                    if call.args[0] == "PUT":
                        self.assertEqual(call.args[2]["spec"], after["spec"])
                        self.assertEqual(call.args[2]["metadata"]["resourceVersion"], before["metadata"]["resourceVersion"])

    def test_generation_49_baseline_drift_and_provider_changes_block_without_retry(self):
        before, execution, after, index, publication, preview = self.generation_49_fixture()
        container = s.h.promotion["container"](before["spec"])
        for target, values in ((before["status"], {"executionCount": 35}),
                (before["metadata"], {"resourceVersion": "changed", "uid": "another-job"}),
                (container, {"args": ["unreviewed-command"]}),
                (execution["metadata"], {"uid": "substituted"})):
            with self.subTest(values=values), patch.dict(target, values):
                request = Mock(side_effect=[before, execution])
                with self.assertRaises(ValueError):
                    s.rollout_reviewed_rehearsal_transition(request, "--apply", preview, preview["planSha256"], index)
                self.assertTrue(all(call.args[0] == "GET" for call in request.call_args_list))
        for target, values in ((after["status"], {"executionCount": 35}),
                (after["metadata"], {"generation": 51}),
                (s.mission_execution_flag(after["spec"]), {"value": "true"}),
                (s.h.promotion["container"](after["spec"]), {"args": ["unreviewed-command"]})):
            clean_spec = copy.deepcopy(after["spec"])
            with self.subTest(values=values), patch.dict(target, values):
                request = Mock(side_effect=[before, execution, {"spec": clean_spec}, {}, after])
                with self.assertRaises(ValueError):
                    s.rollout_reviewed_rehearsal_transition(request, "--apply", preview, preview["planSha256"], index, pause=self.fail)
                self.assertEqual(sum(call.args[:2] == ("PUT", s.h.promotion["ENDPOINT"])
                                     for call in request.call_args_list), 1)

    def test_generation_49_repackaged_old_runtime_and_dry_run_drift_are_rejected(self):
        before, execution, after, index, publication, preview = self.generation_49_fixture()
        previous_child = s.h.readiness["common"]["execution_image_from_index"](s.FORWARD_CONTROLLER_IMAGE, s.CLOSING_INDEX.read_bytes())
        repackaged = json.loads(index)
        repackaged["manifests"][0]["digest"] = previous_child.split("@")[1]
        raw = json.dumps(repackaged).encode()
        reused = {**publication, "image": s.checked_image("sha256:" + hashlib.sha256(raw).hexdigest()),
                  "controllerAmd64Image": previous_child}
        changed = s.preview_rehearsal_image_transition(before, execution, reused["sourceCommit"], reused["image"].split("@")[1],
                                                     forward_publication=reused, workflow_core="b" * 40)
        with self.assertRaisesRegex(ValueError, "change the runnable"):
            s.reviewed_transition(changed, changed["planSha256"], before, execution, raw)
        dry_run = copy.deepcopy(after["spec"])
        s.mission_execution_flag(dry_run)["value"] = "true"
        request = Mock(side_effect=[before, execution, {"spec": dry_run}])
        with self.assertRaisesRegex(ValueError, "Server preview changed"):
            s.rollout_reviewed_rehearsal_transition(request, "--apply", preview, preview["planSha256"], index)
        self.assertEqual([call.args[0] for call in request.call_args_list], ["GET", "GET", "PUT"])
        self.assertTrue(request.call_args.args[1].endswith("?dryRun=all"))

    def test_generation_41_refresh_preserves_worker_and_execution_even_after_lost_replace_response(self):
        job, execution, index, digest = self.generation_41_fixture()
        preview = s.preview_rehearsal_image_transition(job, execution, "a" * 40, digest)
        sha = preview["planSha256"]
        self.assertEqual(preview["plan"]["schema"], s.REFRESH_SCHEMA)
        parity = s.prospective_rehearsal_image_parity(preview, sha, job, execution, index)
        self.assertEqual(parity["status"], "REHEARSAL_IMAGE_PINS_MATCH_PROPOSAL")

        after = copy.deepcopy(job)
        after["metadata"].update(generation=42, resourceVersion="new-revision")
        after["status"]["observedGeneration"] = 42
        s.h.promotion["container"](after["spec"])["image"] = s.checked_image(digest)
        provider = Mock(side_effect=[job, execution, {"spec": after["spec"]}, OSError("response lost"), after])
        report = s.rollout_reviewed_rehearsal_transition(provider, "--apply", preview, sha, index, pause=self.fail)
        endpoint = s.h.promotion["ENDPOINT"]
        execution_path = endpoint.rsplit("/jobs/", 1)[0] + "/executions/" + execution["metadata"]["name"]
        self.assertEqual([call.args[:2] for call in provider.call_args_list],
                         [("GET", endpoint), ("GET", execution_path), ("PUT", endpoint + "?dryRun=all"),
                          ("PUT", endpoint), ("GET", endpoint)])
        for call in provider.call_args_list[2:4]:
            self.assertEqual(call.args[2]["spec"], after["spec"])
            self.assertEqual(call.args[2]["metadata"]["resourceVersion"], job["metadata"]["resourceVersion"])
        self.assertEqual((report["generation"], report["executionCount"], report["missionAuthorized"]), (42, 34, False))
        with self.assertRaises(ValueError):
            s.preview_rehearsal_image_transition(after, execution, "a" * 40, digest)

    def generation_42_transition_fixture(self):
        job, execution, index, digest = self.generation_41_fixture()
        job["metadata"]["generation"] = job["status"]["observedGeneration"] = 42
        s.h.promotion["container"](job["spec"])["image"] = s.checked_image(s.DRILL_BASELINE_DIGEST)
        self.enterContext(patch.object(s, "DRILL_SPEC_SHA", s.checksum(job["spec"])))
        self.enterContext(patch.object(s, "DRILL_PUBLICATION_DIGEST", digest))
        after = copy.deepcopy(job)
        after["metadata"].update(generation=43, resourceVersion="new-revision")
        after["status"]["observedGeneration"] = 43
        s.h.promotion["container"](after["spec"])["image"] = s.checked_image(digest)
        return job, execution, after, index, digest

    def test_generation_42_refresh_accepts_only_published_image_and_historical_execution(self):
        job, execution, after, index, digest = self.generation_42_transition_fixture()
        source = s.DRILL_PUBLICATION_CORE
        preview = s.preview_rehearsal_image_transition(job, execution, source, digest)
        self.assertEqual(preview["plan"]["schema"], s.DRILL_REFRESH_SCHEMA)
        verified = s.verify_rehearsal_image_transition(preview, preview["planSha256"], job, execution, after, index)
        self.assertEqual((verified["generation"], verified["executionCount"], verified["missionAuthorized"]), (43, 34, False))
        for core, candidate, worker in [(source, "sha256:" + "c" * 64, False), ("b" * 40, digest, False),
                                        (source, digest, True)]:
            with self.subTest(core=core, candidate=candidate, worker=worker), self.assertRaises(ValueError):
                s.preview_rehearsal_image_transition(job, execution, core, candidate, update_worker=worker)
        container = s.h.promotion["container"](job["spec"])
        for target, changes in [(job["status"], {"executionCount": 35}), (container, {"args": ["changed"]}),
                                (execution["metadata"], {"uid": "changed"})]:
            with self.subTest(changes=changes), patch.dict(target, changes), self.assertRaises(ValueError):
                s.preview_rehearsal_image_transition(job, execution, source, digest)

    def test_generation_43_uses_reviewed_index_and_preserves_failed_execution(self):
        job, execution, index, digest = self.generation_41_fixture()
        job["metadata"]["generation"] = job["status"]["observedGeneration"] = 43
        container = s.h.promotion["container"](job["spec"])
        container["image"] = s.checked_image(s.DRILL_PUBLICATION_DIGEST)
        self.enterContext(patch.object(s, "GEN43_SPEC_SHA", s.checksum(job["spec"])))
        folder = self.enterContext(tempfile.TemporaryDirectory())
        self.enterContext(patch.object(s, "WORKER_FIX_INDEX", Path(folder) / "index.json"))
        source = s.WORKER_FIX_SOURCE
        with self.assertRaisesRegex(ValueError, "Missing reviewed"):
            s.preview_rehearsal_image_transition(job, execution, source, digest)
        unchanged = json.loads(index)
        linux, = [m for m in unchanged["manifests"] if m.get("platform", {}).get("architecture") == "amd64"]
        linux["digest"] = s.GEN43_AMD64_DIGEST
        repackaged = json.dumps(unchanged).encode()
        s.WORKER_FIX_INDEX.write_bytes(repackaged)
        with self.assertRaisesRegex(ValueError, "runnable controller image"):
            s.preview_rehearsal_image_transition(job, execution, source, "sha256:" + hashlib.sha256(repackaged).hexdigest())
        s.WORKER_FIX_INDEX.write_bytes(index)
        provider = Mock(side_effect=[job, execution])
        with patch.object(rollout, "check_run_scope"):
            plan = rollout.run("plan", "1", "a" * 40, digest, "", index, image_source=source, request=provider)
        self.assertEqual([call.args[0] for call in provider.call_args_list], ["GET", "GET"])
        self.assertEqual(plan["plan"]["schema"], s.WORKER_FIX_SCHEMA)
        self.assertEqual(plan["requiredApprovalComment"], rollout.approval_comment(plan["planSha256"], 43))
        after = copy.deepcopy(job)
        after["metadata"].update(generation=44, resourceVersion="new-revision")
        after["status"]["observedGeneration"] = 44
        s.h.promotion["container"](after["spec"])["image"] = s.checked_image(digest)
        receipt = s.verify_rehearsal_image_transition(plan, plan["planSha256"], job, execution, after, index)
        self.assertEqual((receipt["generation"], receipt["executionCount"], receipt["missionAuthorized"]), (44, 34, False))
        for core, candidate, worker in [(source, "sha256:" + "c" * 64, False), ("b" * 40, digest, False),
                                        (source, digest, True)]:
            with self.subTest(core=core, candidate=candidate, worker=worker), self.assertRaises(ValueError):
                s.preview_rehearsal_image_transition(job, execution, core, candidate, update_worker=worker)
        for target, changes in [(job["status"], {"executionCount": 35}), (container, {"args": ["changed"]}),
                                (execution["metadata"], {"uid": "changed"})]:
            with self.subTest(changes=changes), patch.dict(target, changes), self.assertRaises(ValueError):
                s.preview_rehearsal_image_transition(job, execution, source, digest)

    def test_generation_44_reuses_published_image_and_preserves_history(self):
        job, execution, _, _ = self.generation_41_fixture()
        job["metadata"]["generation"] = job["status"]["observedGeneration"] = 44
        s.h.promotion["container"](job["spec"])["image"] = s.checked_image(s.GEN44_INDEX_DIGEST)
        self.enterContext(patch.object(s, "GEN44_SPEC_SHA", s.checksum(job["spec"])))
        index = s.COLLECTOR_FIX_INDEX.read_bytes()
        digest = "sha256:" + hashlib.sha256(index).hexdigest()
        source = s.COLLECTOR_FIX_SOURCE
        with patch.object(rollout, "check_run_scope"):
            request = Mock(side_effect=[job, execution])
            preview = rollout.run("plan", "1", "b" * 40, digest, "", index, image_source=source, request=request)
        self.assertEqual([call.args[0] for call in request.call_args_list], ["GET", "GET"])
        self.assertEqual(preview["plan"]["schema"], s.COLLECTOR_FIX_SCHEMA)
        self.assertEqual(preview["requiredApprovalComment"], s.approval_comment(preview["planSha256"], 44))
        after = copy.deepcopy(job)
        after["metadata"].update(generation=45, resourceVersion="after")
        after["status"]["observedGeneration"] = 45
        s.h.promotion["container"](after["spec"])["image"] = s.checked_image(digest)
        verified = s.verify_rehearsal_image_transition(preview, preview["planSha256"], job, execution, after, index)
        self.assertEqual((verified["generation"], verified["executionCount"], verified["missionAuthorized"]), (45, 34, False))
        for wrong_source, wrong_digest in [(source, s.DRILL_PUBLICATION_DIGEST), (s.WORKER_FIX_SOURCE, digest)]:
            with self.subTest(wrong_source=wrong_source, wrong_digest=wrong_digest), self.assertRaises(ValueError):
                s.preview_rehearsal_image_transition(job, execution, wrong_source, wrong_digest)
        with patch.dict(job["status"], executionCount=35), self.assertRaisesRegex(ValueError, "execution count"):
            s.preview_rehearsal_image_transition(job, execution, source, digest)

    def test_plan_rejects_job_metadata_that_replacement_would_discard(self):
        job, execution, _, candidate = self.generation_41_fixture()
        for field in ("labels", "annotations"):
            with self.subTest(field=field), patch.dict(job["metadata"], {
                field: {**job["metadata"].get(field, {}), "retain-this": "required"}
            }), self.assertRaisesRegex(ValueError, "Additional job metadata would be lost"):
                s.preview_rehearsal_image_transition(job, execution, "a" * 40, candidate)

    def test_recent_generations_require_reviewed_publication_before_preview(self):
        for generation, source, schema, index_field, deployed, previous_source in [
            (45, s.REHEARSAL_EDIT_SOURCE, s.REHEARSAL_EDIT_SCHEMA, "REHEARSAL_EDIT_INDEX", s.GEN45_INDEX_DIGEST, s.COLLECTOR_FIX_SOURCE),
            (48, s.CLOSING_SOURCE, s.CLOSING_SCHEMA, "CLOSING_INDEX", s.GEN48_INDEX_DIGEST, s.PARITY_SOURCE),
            (47, s.PARITY_SOURCE, s.PARITY_SCHEMA, "PARITY_INDEX", s.GEN47_INDEX_DIGEST, s.PATCH_INPUT_SOURCE),
            (46, s.PATCH_INPUT_SOURCE, s.PATCH_INPUT_SCHEMA, "PATCH_INPUT_INDEX", s.GEN46_INDEX_DIGEST, s.REHEARSAL_EDIT_SOURCE),
        ]:
            with self.subTest(generation=generation):
                self.check_pinned_preview(generation, source, schema, index_field, deployed, previous_source)

    def check_pinned_preview(self, generation, source, schema, index_field, deployed, previous_source):
        job, execution, index, digest = self.generation_41_fixture()
        job["metadata"]["generation"] = job["status"]["observedGeneration"] = generation
        s.h.promotion["container"](job["spec"])["image"] = s.checked_image(deployed)
        self.enterContext(patch.object(s, f"GEN{generation}_SPEC_SHA", s.checksum(job["spec"])))
        file = Path(self.enterContext(tempfile.TemporaryDirectory())) / "candidate.index.json"
        self.enterContext(patch.object(s, index_field, file))
        with self.assertRaisesRegex(ValueError, "Missing reviewed controller publication index"):
            s.preview_rehearsal_image_transition(job, execution, source, digest)
        file.write_bytes(index)
        with patch.object(rollout, "check_run_scope"):
            read = Mock(side_effect=[job, execution])
            preview = rollout.run("plan", "1", "a" * 40, digest, "", index, image_source=source, request=read)
        self.assertEqual([call.args[0] for call in read.call_args_list], ["GET", "GET"])
        self.assertEqual(preview["plan"]["schema"], schema)
        self.assertEqual(preview["requiredApprovalComment"], rollout.approval_comment(preview["planSha256"], generation))
        after = copy.deepcopy(job)
        after["metadata"].update(generation=generation + 1, resourceVersion="next-revision")
        after["status"]["observedGeneration"] = generation + 1
        s.h.promotion["container"](after["spec"])["image"] = s.checked_image(digest)
        receipt = s.verify_rehearsal_image_transition(preview, preview["planSha256"], job, execution, after, index)
        self.assertEqual((receipt["generation"], receipt["executionCount"], receipt["missionAuthorized"]), (generation + 1, 34, False))
        for wrong_source, wrong_digest in [(source, s.GEN44_INDEX_DIGEST), (previous_source, digest)]:
            with self.subTest(source=wrong_source, digest=wrong_digest), self.assertRaises(ValueError):
                s.preview_rehearsal_image_transition(job, execution, wrong_source, wrong_digest)
        with patch.dict(job["status"], executionCount=35), self.assertRaisesRegex(ValueError, "execution count"):
            s.transition_source(job)

    def test_direct_verifiers_accept_exact_protected_generation_42_summary(self):
        before, execution, after, index, digest = self.generation_42_transition_fixture()
        source = s.DRILL_PUBLICATION_CORE
        provider = Mock(side_effect=[before, execution])
        with patch.object(rollout, "check_run_scope"):
            protected = rollout.run("plan", "1", "a" * 40, digest, "", index, image_source=source, request=provider)
        self.assertEqual([call.args[0] for call in provider.call_args_list], ["GET", "GET"])

        bare = s.preview_rehearsal_image_transition(before, execution, source, digest)
        sha = bare["planSha256"]
        self.assertEqual(protected["planSha256"], sha)
        self.assertEqual(protected["requiredApprovalComment"], rollout.approval_comment(sha, 42))
        changed = [dict(protected, controllerAmd64Image=bare["plan"]["candidateImage"]),
                   dict(protected, requiredApprovalComment=rollout.approval_comment(sha, 41))]
        partial = [{key: value for key, value in protected.items() if key != missing}
                   for missing in ("controllerAmd64Image", "requiredApprovalComment")]
        verifiers = [(s.prospective_rehearsal_image_parity, (before, execution, index)),
                     (s.verify_rehearsal_image_transition, (before, execution, after, index))]
        for verify, args in verifiers:
            with self.subTest(verifier=verify.__name__):
                self.assertEqual(verify(protected, sha, *args), verify(bare, sha, *args))
                for invalid in changed:
                    with self.assertRaisesRegex(s.HandoffError, "differs from the verified image or approval comment"):
                        verify(invalid, sha, *args)
                for invalid in (*partial, dict(protected, unknown=True)):
                    with self.assertRaisesRegex(s.HandoffError, "Unexpected transition preview fields"):
                        verify(invalid, sha, *args)

    def test_generation_41_refresh_rejects_changed_baseline_execution_or_candidate(self):
        job, execution, _, digest = self.generation_41_fixture()
        for mapping, change in (
                (s.worker_image_pin(job["spec"]), {"value": "different-worker"}),
                (job["status"], {"executionCount": 35}),
                (job["status"]["latestCreatedExecution"], {"name": s.terminal.JOB + "-other"}),
                (job["metadata"]["labels"], {"cloud.googleapis.com/location": "us-central1"}),
                (execution["status"], {"extra": "changed"})):
            with self.subTest(change=change), patch.dict(mapping, change), self.assertRaises(ValueError):
                s.preview_rehearsal_image_transition(job, execution, "a" * 40, digest)
        for core, image, worker in ((s.REHEARSAL_SOURCE, digest, False),
                                    ("a" * 40, s.REHEARSAL_CONTROLLER_DIGEST, False),
                                    ("a" * 40, s.DEPLOYED_DIGEST, False), ("a" * 40, digest, True)):
            with self.subTest(core=core, image=image, worker=worker), self.assertRaises(ValueError):
                s.preview_rehearsal_image_transition(job, execution, core, image, update_worker=worker)

    def test_image_only_readback_verifies_but_prospective_parity_requires_repaired_worker(self):
        before, execution, after, index_bytes, preview = self.reviewed_transition_fixture()
        sha = preview["planSha256"]
        after["metadata"]["labels"]["run.googleapis.com/lastUpdatedTime"] = "provider-replacement-time"
        after["metadata"]["annotations"] = {"run.googleapis.com/lastModifier": "provider-updater@example.invalid"}
        after["spec"]["template"]["metadata"]["annotations"]["run.googleapis.com/client-name"] = "provider-client"
        evidence = s.verify_rehearsal_image_transition(preview, sha, before, execution, after, index_bytes)
        self.assertEqual(evidence, {"status": "IMAGE_TRANSITION_EXPORTS_VERIFIED", "planSha256": sha, "generation": 41,
                                    "executionCount": 34, "controllerAmd64Image": s.checked_image("sha256:" + "d" * 64),
                                    "missionAuthorized": False})
        parity = s.prospective_rehearsal_image_parity(preview, sha, before, execution, index_bytes)
        self.assertEqual((parity["status"], parity["requiredWorkerImage"], parity["missionAuthorized"]),
                         ("BLOCKED", s.REHEARSAL_WORKER_IMAGE, False))

    def test_explicit_two_image_proposal_and_readback_preserve_all_other_bindings(self):
        before, execution, after, index_bytes, preview = self.reviewed_transition_fixture(update_worker=True)
        plan = preview["plan"]
        sha = preview["planSha256"]
        self.assertEqual(plan["schema"], s.TWO_IMAGE_TRANSITION_SCHEMA)
        self.assertEqual(plan["candidateWorkerImage"], s.REHEARSAL_WORKER_IMAGE)
        self.assertEqual(plan["currentSpecSha256"], s.checksum(before["spec"]))
        self.assertEqual(plan["candidateSpecSha256"], s.checksum(after["spec"]))
        self.assertNotEqual(plan["currentWorkerImage"], plan["candidateWorkerImage"])
        self.assertEqual(s.prospective_rehearsal_image_parity(preview, sha, before, execution, index_bytes)["status"],
                         "REHEARSAL_IMAGE_PINS_MATCH_PROPOSAL")
        self.assertEqual(s.verify_rehearsal_image_transition(preview, sha, before, execution, after, index_bytes)["status"],
                         "IMAGE_TRANSITION_EXPORTS_VERIFIED")
        pin = s.worker_image_pin(after["spec"])
        with patch.dict(pin, value=plan["currentWorkerImage"]), self.assertRaisesRegex(gate.HandoffError, "reviewed image changes"):
            s.verify_rehearsal_image_transition(preview, sha, before, execution, after, index_bytes)

    def test_transition_refuses_packet_drift_history_changes_and_unverified_index(self):
        before, execution, after, index_bytes, preview = self.reviewed_transition_fixture()
        sha = preview["planSha256"]
        for receipt, pin, raw in ((dict(preview, missionAuthorized=0), sha, index_bytes),
                                  (dict(preview, extraField=True), sha, index_bytes),
                                  (preview, "f" * 64, index_bytes), (preview, sha, index_bytes + b"\n")):
            with self.subTest(pin=pin, fields=list(receipt), size=len(raw)), self.assertRaises(ValueError):
                s.verify_rehearsal_image_transition(receipt, pin, before, execution, after, raw)
        for target, changes in (
                (after["metadata"], {"resourceVersion": before["metadata"]["resourceVersion"]}),
                (after["metadata"], {"uid": "different-job"}),
                (after["metadata"], {"generation": 42}),
                (after["metadata"]["labels"], {"unreviewed": "changed"}),
                (after["metadata"], {"annotations": {"run.googleapis.com/launch-stage": "ALPHA"}}),
                (after["status"], {"executionCount": 35}),
                (after["status"], {"observedGeneration": 40}),
                (after["status"]["latestCreatedExecution"], {"name": s.terminal.JOB + "-other"}),
                (s.h.promotion["container"](after["spec"]), {"env": [{"name": "UNREVIEWED"}]}),
                (execution["metadata"], {"uid": "31d1550a-15be-442c-9d3b-90c5911774a5"})):
            with self.subTest(changes=changes), patch.dict(target, changes), self.assertRaises(ValueError):
                s.verify_rehearsal_image_transition(preview, sha, before, execution, after, index_bytes)

    def test_verified_transition_cli_uses_local_exports_and_index_without_cloud_access(self):
        before, execution, after, index_bytes, preview = self.reviewed_transition_fixture()
        with tempfile.TemporaryDirectory() as directory:
            files = [Path(directory) / f"{name}.json" for name in ("preview", "before", "execution", "after", "index")]
            for path, value in zip(files, (preview, before, execution, after)):
                path.write_text(json.dumps(value), encoding="utf-8")
            files[-1].write_bytes(index_bytes)
            args = [str(s.__file__), "--verify-rehearsal-image-transition", str(files[0]), preview["planSha256"],
                    *map(str, files[1:])]
            with patch.object(sys, "argv", args), patch.dict(s.os.environ, clear=True), patch("builtins.print") as output, \
                    patch.object(s.h, "request_cloud") as request, patch.object(s.terminal, "cloud") as cloud:
                s.main()
                request.assert_not_called()
                cloud.assert_not_called()
                self.assertEqual(json.loads(output.call_args.args[0])["status"], "IMAGE_TRANSITION_EXPORTS_VERIFIED")

    def test_reviewed_two_image_transition_previews_or_replaces_once_by_resource_version(self):
        before, execution, after, index, plan = self.reviewed_transition_fixture(update_worker=True)
        endpoint = s.h.promotion["ENDPOINT"]
        execution_path = f"{endpoint.rsplit('/jobs/', 1)[0]}/executions/{execution['metadata']['name']}"
        requested = {"apiVersion": "run.googleapis.com/v1", "kind": "Job",
                     "metadata": {"name": s.terminal.JOB, "namespace": "211508256780", "resourceVersion": "r"},
                     "spec": after["spec"]}
        for mode, lost_response in (("--preview", False), ("--apply", False), ("--apply", True)):
            with self.subTest(mode=mode, lost_response=lost_response):
                apply = mode == "--apply"
                calls = []

                def provider(method, path, body=None):
                    calls.append((method, path))
                    if path == execution_path:
                        self.assertEqual(method, "GET")
                        return execution
                    if method == "GET":
                        self.assertEqual(path, endpoint)
                        return after if ("PUT", endpoint) in calls else before
                    self.assertEqual(method, "PUT")
                    self.assertEqual(body, requested)
                    if path == endpoint and lost_response:
                        raise OSError("fixture lost the replace response")
                    self.assertIn(path, (endpoint, endpoint + "?dryRun=all"))
                    return {"spec": after["spec"]}

                report = s.rollout_reviewed_rehearsal_transition(provider, mode, plan, plan["planSha256"], index, pause=self.fail)
                sequence = [("GET", endpoint), ("GET", execution_path), ("PUT", endpoint + "?dryRun=all")]
                if apply:
                    sequence.append(("PUT", endpoint))
                self.assertEqual(calls, [*sequence, ("GET", endpoint)])
                self.assertEqual(report["generation"], 41 if apply else 40)
                self.assertEqual(report["executionCount"], 34)
                self.assertEqual(report["status"], "REHEARSAL_IMAGE_TRANSITION_VERIFIED" if apply else "SERVER_PREVIEW_VERIFIED")
                self.assertFalse(report["missionAuthorized"])

    def test_reviewed_transition_refuses_unapproved_plan_and_live_drift_before_replacement(self):
        before, execution, after, index, plan = self.reviewed_transition_fixture(update_worker=True)
        approval = plan["planSha256"]
        never = Mock()
        image_only = s.preview_rehearsal_image_transition(
            before, execution, plan["plan"]["candidateCore"], plan["plan"]["candidateImage"].rsplit("@", 1)[-1])
        for preview, sha in ((image_only, image_only["planSha256"]), (plan, "d" * 64)):
            with self.assertRaises(gate.HandoffError):
                s.rollout_reviewed_rehearsal_transition(never, "--apply", preview, sha, index)
        never.assert_not_called()
        for target, changes in (
                (before["metadata"], {"resourceVersion": "provider-drift"}),
                (execution["metadata"], {"uid": "1d7bd458-3c37-4c8d-b346-e772af5c1b1d"}),
                (execution["status"], {"runningCount": 1})):
            with self.subTest(changes=changes), patch.dict(target, changes):
                provider = Mock(side_effect=[before, execution])
                with self.assertRaises(gate.HandoffError):
                    s.rollout_reviewed_rehearsal_transition(provider, "--apply", plan, approval, index)
                self.assertEqual([call.args[0] for call in provider.call_args_list], ["GET", "GET"])
        bad_preview = copy.deepcopy(after["spec"])
        s.h.promotion["container"](bad_preview)["args"].append("--different")
        provider = Mock(side_effect=[before, execution, {"spec": bad_preview}])
        with self.assertRaisesRegex(ValueError, "Server preview changed"):
            s.rollout_reviewed_rehearsal_transition(provider, "--apply", plan, approval, index)
        self.assertEqual(provider.call_args.args[1], s.h.promotion["ENDPOINT"] + "?dryRun=all")

    def test_transition_baseline_reads_only_the_current_job_and_its_validated_execution(self):
        before, execution, _, _, _ = self.reviewed_transition_fixture(update_worker=True)
        endpoint = s.h.promotion["ENDPOINT"]
        execution_path = f"{endpoint.rsplit('/jobs/', 1)[0]}/executions/{execution['metadata']['name']}"
        provider = Mock(side_effect=[before, execution])
        self.assertEqual(s.read_rehearsal_transition_baseline(provider), (before, execution))
        self.assertEqual([call.args for call in provider.call_args_list], [("GET", endpoint), ("GET", execution_path)])
        provider = Mock(return_value=before)
        with (patch.dict(before["status"]["latestCreatedExecution"], name="../wrong"),
              self.assertRaisesRegex(gate.HandoffError, "Invalid latest")):
            s.read_rehearsal_transition_baseline(provider)
        provider.assert_called_once_with("GET", endpoint)

    def test_reviewed_replacement_holds_if_the_provider_readback_reports_new_execution_history(self):
        before, execution, after, index, plan = self.reviewed_transition_fixture(update_worker=True)
        after["status"]["executionCount"] = 35
        provider = Mock(side_effect=[before, execution, {"spec": after["spec"]}, {}, after])
        with self.assertRaisesRegex(gate.HandoffError, "execution history"):
            s.rollout_reviewed_rehearsal_transition(provider, "--apply", plan, plan["planSha256"], index, pause=self.fail)
        self.assertEqual([call.args[0] for call in provider.call_args_list], ["GET", "GET", "PUT", "PUT", "GET"])
        self.assertEqual(sum(call.args[:2] == ("PUT", s.h.promotion["ENDPOINT"]) for call in provider.call_args_list), 1)

    def test_predecessor_digest_cannot_be_reused_for_the_continuation(self):
        digest = s.continuation.IMAGE.split("@")[1]
        with self.assertRaisesRegex(ValueError, "Unreviewed successor"):
            s.binding(BOUND["run"], BOUND["sha"], s.WRITER, digest)
        request = Mock()
        with self.assertRaisesRegex(ValueError, "rollout scope"):
            s.rollout(request, digest, "--apply")
        request.assert_not_called()

    def test_no_claim_access_never_means_no_claim(self):
        with patch.object(s.writer, "preflight_access_token", return_value="fixture"):
            for code in (200, 403, 429, 500):
                with patch.object(s.writer, "request",return_value=(code, {})), self.assertRaises(ValueError):
                    s.require_unused_slot()
            with patch.object(s.writer, "request",return_value=(404, {})) as get:
                s.require_unused_slot()
                self.assertIn(".successor-2?", get.call_args.args[1])

    def test_rollout_is_image_only_and_has_no_run_call(self):
        self.v1["metadata"]["generation"] = self.v1["status"]["observedGeneration"] = 39
        s.h.promotion["container"](self.v1["spec"])["image"] = s.continuation.IMAGE
        calls = []
        def update(method, path, body=None):
            calls.append((method,path))
            if method == "GET":
                return failed_execution() if path == s.PREDECESSOR_PATH else copy.deepcopy(self.v1)
            self.assertEqual(body["metadata"]["resourceVersion"], "r")
            spec = copy.deepcopy(body["spec"])
            self.assertEqual(s.h.promotion["container"](spec)["image"], self.image)
            s.h.promotion["container"](spec)["image"] = s.continuation.IMAGE
            self.assertEqual(spec,self.v1["spec"])
            if "dryRun" not in path:
                self.v1["metadata"]["generation"] = self.v1["status"]["observedGeneration"] = 40
                self.v1["spec"] = body["spec"]
            return {"spec": body["spec"]}
        with patch.object(s.time, "sleep"):
            self.assertEqual(s.rollout(update,DIGEST,"--apply"),"RECOVERY_CONTROLLER_DEPLOYED")
        self.assertEqual([m for m,p in calls],["GET","GET","PUT","PUT","GET"])
