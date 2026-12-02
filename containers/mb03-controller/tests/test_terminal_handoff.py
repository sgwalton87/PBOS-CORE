import copy
import sys
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import successor_handoff as s
from test_recovery_handoff import START, confirmation

DIGEST = "sha256:" + "a" * 64
BOUND = s.binding("123", "a" * 40, "10", DIGEST)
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
        s.h.verify_executed_refs({"maxRetries":0,"containers":[dict(override,image=self.image)]}, "10",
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
