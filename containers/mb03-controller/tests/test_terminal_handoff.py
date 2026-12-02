import copy
import sys
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import recovery_custodian as custodian
import writer_handoff as gate
import successor_handoff as s
from test_recovery_handoff import START, confirmation

DIGEST = "sha256:" + "a" * 64
BOUND = s.binding("123", "a" * 40, "11", DIGEST)
NONCE = "9ab94732-bb86-42d5-9b13-8d04d5c37968"


class SuccessorHandoff(unittest.TestCase):
    def setUp(self):
        self.image = s.checked_image(DIGEST)
        c = {"image": self.image, "args": ["./node_modules/.bin/tsx", "pbos/tools/mb03-protected-playbook-codex.ts",
                                            "--recover-plan-ready"], "env": []}
        self.v1 = {"metadata": {"name": s.terminal.JOB, "uid": s.h.promotion["UID"], "namespace": "211508256780",
                                "generation": 39, "resourceVersion": "r"},
                   "spec": {"template": {"metadata":{"annotations":{}}, "spec": {"template": {"spec": {"containers": [c]}}}}},
                   "status": {"observedGeneration": 39, "executionCount": 32, "conditions": [{"type":"Ready","status":"True"}],
                              "latestCreatedExecution": {"name":s.terminal.EXECUTION,"completionStatus":"EXECUTION_FAILED"}}}
        expected = copy.deepcopy(self.v1["spec"])
        s.h.promotion["container"](expected)["image"] = s.h.IMAGE
        self.addCleanup(patch.stopall)
        patch.object(s.h, "SPEC_HASH", s.checksum(expected)).start()
        self.v2 = {"uid":s.h.promotion["UID"], "generation":"39","observedGeneration":"39","etag":"e",
                   "terminalCondition":{"state":"CONDITION_SUCCEEDED"}, "executionCount":32,
                   "latestCreatedExecution":{"name":s.terminal.EXECUTION},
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
        with patch.object(custody, "preflight"), patch.object(custody, "check_publication"), \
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
        with patch.object(custody, "preflight"), patch.object(custody, "check_publication"), \
             patch.object(custodian.writer, "preflight_access_token"), patch.object(custody, "check_envelope", return_value=payload), \
             patch.object(custodian.subprocess, "check_output", side_effect=signer), patch.object(custodian.select, "select") as prompt, \
             patch.object(custodian.writer, "request") as store:
            with self.assertRaisesRegex(gate.HandoffError, "Insufficient protected handoff"):
                custody.confirm(BOUND, {"expires_at": payload["expiresAt"]}, "fixture")
            prompt.assert_not_called()
            store.assert_not_called()

    def test_consumed_writer_version_rejected_and_fresh_version_matches_workflow(self):
        with self.assertRaises(ValueError):
            s.binding(BOUND["run"], BOUND["sha"], "10", DIGEST)
        workflow = (s.h.HERE.parents[1] / ".github/workflows/mb03-playbook-controller-image.yml").read_text()
        self.assertIn("inputs.writer_secret_version == '" + s.WRITER + "'", workflow.split("\n  terminal-successor:")[1])
        self.assertEqual(BOUND["approvalVersion"], "4")

    def request(self, method, url, data=None):
        if method == "GET":
            return copy.deepcopy({s.h.promotion["ENDPOINT"]:self.v1, s.h.JOB:self.v2}[url])
        self.assertEqual((method, url), ("POST", s.h.JOB + ":run"))
        self.posts.append(data)
        return {"metadata":{"name":self.resource}}

    def submit(self, **changes):
        fields = dict(BOUND, **changes)
        return s.h.submit(BOUND, START, self.request, Mock(return_value=[confirmation(**fields)]),
                          lambda:START, self.fail, previous=s.terminal.EXECUTION,
                          prepare=lambda req, ticket:s.baseline(req, BOUND, ticket["nonce"]))

    def test_single_request_matches_approved_mode_versions_digest_and_nonce(self):
        self.assertEqual(self.submit(), self.resource)
        override, = self.posts[0]["overrides"]["containerOverrides"]
        self.assertEqual(override["args"][-1], "--terminal-successor")
        self.assertEqual(override["env"][-1], {"name":"PBOS_SUCCESSOR_OWNER_NONCE","value":NONCE})
        s.h.verify_executed_refs({"maxRetries":0,"containers":[dict(override,image=self.image)]}, "11",
                                 approval_version="4",mode="--terminal-successor",images=(self.image,))
        self.assertEqual(len(self.posts), 1)

    def test_ticket_or_controller_drift_stops_before_post(self):
        for field, value in dict(controllerDigest=s.h.IMAGE.split("@")[1], approvalVersion="3",
                                 generation=38,scopeDigest=s.h.DIGEST).items():
            with self.subTest(field=field), self.assertRaises(ValueError):
                self.submit(**{field:value})
        for target, mutation in ((self.v1["metadata"], {"generation":38}), (self.v1["status"], {"executionCount":33}),
                                 (self.v2["template"]["template"], {"maxRetries":1}),
                                 (s.h.promotion["container"](self.v1["spec"]), {"env":[{"name":"extra"}]})):
            with patch.dict(target, mutation), self.assertRaises(ValueError):
                self.submit()
        self.assertEqual(self.posts, [])

    def test_no_claim_access_never_means_no_claim(self):
        with patch.object(s.writer, "preflight_access_token", return_value="fixture"):
            for code in (200, 403, 429, 500):
                with patch.object(s.writer, "request",return_value=(code, {})), self.assertRaises(ValueError):
                    s.require_unused_slot()
            with patch.object(s.writer, "request",return_value=(404, {})) as get:
                s.require_unused_slot()
                self.assertIn(".successor-1?", get.call_args.args[1])

    def test_rollout_is_image_only_and_has_no_run_call(self):
        self.v1["metadata"]["generation"] = self.v1["status"]["observedGeneration"] = 38
        s.h.promotion["container"](self.v1["spec"])["image"] = s.h.IMAGE
        calls = []
        def update(method, path, body=None):
            calls.append((method,path))
            if method == "GET":
                return copy.deepcopy(self.v1)
            self.assertEqual(body["metadata"]["resourceVersion"], "r")
            spec = copy.deepcopy(body["spec"])
            self.assertEqual(s.h.promotion["container"](spec)["image"], self.image)
            s.h.promotion["container"](spec)["image"] = s.h.IMAGE
            self.assertEqual(spec,self.v1["spec"])
            if "dryRun" not in path:
                self.v1["metadata"]["generation"] = self.v1["status"]["observedGeneration"] = 39
                self.v1["spec"] = body["spec"]
            return {"spec": body["spec"]}
        with patch.object(s.time, "sleep"):
            self.assertEqual(s.rollout(update,DIGEST,"--apply"),"RECOVERY_CONTROLLER_DEPLOYED")
        self.assertEqual([m for m,p in calls],["GET","PUT","PUT","GET"])
