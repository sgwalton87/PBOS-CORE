"""Exercise the one-time protected rollout with synthetic Cloud Run responses."""
import copy
import hashlib
import importlib.util
import json
import unittest
from pathlib import Path
from unittest.mock import patch

module = importlib.util.spec_from_file_location("promotion", Path(__file__).resolve().parents[1] / "promote-recovery-image.py")
p = importlib.util.module_from_spec(module)
module.loader.exec_module(p)


class RolloutTests(unittest.TestCase):
    def setUp(self):
        manifest = p.reviewed_manifest()
        self.live = copy.deepcopy(manifest)
        c = p.container(self.live["spec"])
        c["env"].append({"name": "PBOS_GITHUB_APP_WRITER_GRANT_JSON",
                         "valueFrom": {"secretKeyRef": {"name": "mb03-staging-writer-grant", "key": "1"}}})
        self.live["metadata"].update(uid=p.UID, generation=34, resourceVersion="original", namespace="211508256780")
        self.live["status"] = {"observedGeneration": 34, "executionCount": 29,
                               "latestCreatedExecution": {"name": p.PREVIOUS, "completionStatus": "EXECUTION_SUCCEEDED"},
                               "conditions": [{"type": "Ready", "status": "False",
                                               "reason": "SecretsAccessCheckFailed",
                                               "message": "Secret projects/211508256780/secrets/mb03-staging-writer-grant/versions/1 was not found"}]}
        baseline = json.dumps(self.live["spec"], sort_keys=True, separators=(",", ":")).encode()
        mock = patch.object(p, "LIVE_SPEC_SHA", hashlib.sha256(baseline).hexdigest())
        mock.start()
        self.addCleanup(mock.stop)
        self.writes = []

    def api(self, method, path, body=None):
        if method == "GET" and path == p.ENDPOINT:
            return copy.deepcopy(self.live)
        self.assertEqual(method, "PUT")
        self.assertEqual(body["metadata"]["resourceVersion"], "original")
        if path == p.ENDPOINT + "?dryRun=all":
            return copy.deepcopy(body)
        self.assertEqual(path, p.ENDPOINT)
        self.writes.append(path)
        self.live["spec"] = copy.deepcopy(body["spec"])
        self.live["metadata"].update(generation=35, resourceVersion="next")
        self.live["status"]["observedGeneration"] = 35
        self.live["status"]["conditions"] = [{"type": "Ready", "status": "True"}]
        return self.live

    def test_deployment_has_pinned_controller_and_no_ephemeral_grant(self):
        c = p.container(p.reviewed_manifest()["spec"])
        self.assertTrue(c["image"].endswith("@sha256:f6615396a91ec24df159f19d0c5a6d9c450bb52e0d28467b991d09d24564b296"))
        self.assertEqual(c["args"][-1], "--recover-plan-ready")
        self.assertNotIn("PBOS_GITHUB_APP_WRITER_GRANT_JSON", [v["name"] for v in c["env"]])
        self.assertNotIn("PBOS_RECOVERY_APPROVAL_JSON", [v["name"] for v in c["env"]])

    def test_preview_never_applies(self):
        self.assertEqual(p.promote("--preview", self.api), "SERVER_PREVIEW_VERIFIED")
        self.assertEqual(self.writes, [])

    def test_apply_once_refuses_replay(self):
        self.assertEqual(p.promote("--apply", self.api), "RECOVERY_CONTROLLER_DEPLOYED")
        with self.assertRaises(ValueError):
            p.promote("--apply", self.api)
        self.assertEqual(len(self.writes), 1)

    def test_drift_rejected_before_write(self):
        original = copy.deepcopy(self.live)
        for field, key, value in [("metadata","uid","other"),("metadata","generation",33),
                                  ("status","executionCount",30),("spec","extra",True),
                                  ("metadata","labels",{"unreviewed":"label"})]:
            with self.subTest(key=key):
                self.live = copy.deepcopy(original)
                self.live[field][key] = value
                with self.assertRaises(ValueError):
                    p.promote("--apply", self.api)
                self.assertEqual(self.writes, [])

    def test_unrelated_unready_baseline_blocks_before_preview(self):
        for field, value in [("status", "True"), ("reason", "Unauthorized"), ("message", "different secret")]:
            with self.subTest(field=field):
                condition = self.live["status"]["conditions"][0]
                with patch.dict(condition, {field: value}), self.assertRaisesRegex(ValueError, "baseline readiness"):
                    p.promote("--apply", self.api)
                self.assertFalse(self.writes)

    def test_terminal_unready_reports_reason_and_never_retries(self):
        def rejected(method, path, body=None):
            result = self.api(method, path, body)
            if method == "PUT" and path == p.ENDPOINT:
                self.live["status"]["conditions"] = [{"type": "Ready", "status": "False",
                                                      "reason": "SecretsAccessCheckFailed"}]
            return result
        with self.assertRaisesRegex(ValueError, "Job is not ready: SecretsAccessCheckFailed"):
            p.promote("--apply", rejected)
        self.assertEqual(self.writes, [p.ENDPOINT])

    def test_bad_server_preview_blocks_apply(self):
        def altered(method, path, body=None):
            result = self.api(method, path, body)
            if "dryRun" in path:
                p.container(result["spec"])["args"] = []
            return result
        with self.assertRaises(ValueError):
            p.promote("--apply", altered)
        self.assertFalse(self.writes)

    def test_lost_update_response_is_never_retried(self):
        def lost(method, path, body=None):
            result = self.api(method, path, body)
            if method == "PUT" and path == p.ENDPOINT:
                raise TimeoutError("synthetic lost response")
            return result
        self.assertEqual(p.promote("--apply", lost), "RECOVERY_CONTROLLER_DEPLOYED")
        self.assertEqual(len(self.writes), 1)

    def test_unconfirmed_write_polls_without_resending(self):
        writes = []
        def unknown(method, path, body=None):
            if method == "PUT" and path == p.ENDPOINT:
                writes.append(path)
                raise TimeoutError("synthetic status unknown")
            return self.api(method, path, body)
        with self.assertRaisesRegex(ValueError, "Update not confirmed"):
            p.promote("--apply", unknown, lambda _: None)
        self.assertEqual(writes, [p.ENDPOINT])

    def test_readback_detects_binding_drift(self):
        def changed(method, path, body=None):
            result = self.api(method, path, body)
            if method == "PUT" and path == p.ENDPOINT:
                p.container(self.live["spec"])["env"].pop()
            return result
        with self.assertRaisesRegex(ValueError, "Deployed task differs"):
            p.promote("--apply", changed)
        self.assertEqual(len(self.writes), 1)

    def test_readback_detects_unexpected_execution(self):
        def changed(method, path, body=None):
            result = self.api(method, path, body)
            if method == "PUT" and path == p.ENDPOINT:
                self.live["status"]["executionCount"] += 1
            return result
        with self.assertRaises(ValueError):
            p.promote("--apply", changed)
        self.assertEqual(len(self.writes), 1)

class WriterValidationTests(unittest.TestCase):
    def setUp(self):
        self.job = {"uid": p.UID, "generation": "35", "observedGeneration": "35", "etag": "fixture",
                    "executionCount": 29, "latestCreatedExecution": {"name": p.PREVIOUS},
                    "terminalCondition": {"state": "CONDITION_SUCCEEDED"},
                    "template": {"template": {"containers": [{"image": p.IMAGE,
                                 "args": ["--recover-plan-ready"], "env": []}]}}}

    def test_emits_only_the_version_reference_in_validation_mode(self):
        self.assertEqual(p.writer_validation_request(self.job, "2"), {
            "validateOnly": True, "etag": "fixture", "overrides": {"containerOverrides": [{"env": [{
                "name": "PBOS_GITHUB_APP_WRITER_GRANT_JSON", "valueSource": {"secretKeyRef": {
                    "secret": "mb03-staging-writer-grant", "version": "2"}}}]}]}})

    def test_rejects_revoked_version_aliases_and_malformed_versions(self):
        for v in ("1", "0", "latest", "02", "2/other", " 2", "2\n", "-2"):
            with self.subTest(version=v), self.assertRaises(ValueError):
                p.writer_validation_request(self.job, v)

    def test_requires_ready_repaired_job_and_unchanged_history(self):
        for field, value in (("generation", "34"), ("uid", "other"), ("executionCount", 30),
                             ("terminalCondition", {"state": "CONDITION_FAILED"})):
            with self.subTest(field=field), patch.dict(self.job, {field: value}), self.assertRaises(ValueError):
                p.writer_validation_request(self.job, "2")
