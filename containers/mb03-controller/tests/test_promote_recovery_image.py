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
        c["image"] = "old-image"
        c["args"].pop()
        c["env"].pop()
        self.live["metadata"].update(uid=p.UID, generation=33, resourceVersion="original", namespace="211508256780")
        self.live["status"] = {"observedGeneration": 33, "executionCount": 29,
                               "latestCreatedExecution": {"name": p.PREVIOUS, "completionStatus": "EXECUTION_SUCCEEDED"},
                               "conditions": [{"type": "Ready", "status": "True"}]}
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
        self.live["metadata"].update(generation=34, resourceVersion="next")
        self.live["status"]["observedGeneration"] = 34
        return self.live

    def test_generated_manifest_is_published_pin_and_numbered_secret_only(self):
        c = p.container(p.reviewed_manifest()["spec"])
        self.assertTrue(c["image"].endswith("@sha256:f6615396a91ec24df159f19d0c5a6d9c450bb52e0d28467b991d09d24564b296"))
        self.assertEqual(c["args"][-1], "--recover-plan-ready")
        self.assertEqual(c["env"][-1]["valueFrom"]["secretKeyRef"], {"name": "mb03-staging-writer-grant", "key": "1"})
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
        for field, key, value in [("metadata","uid","other"),("metadata","generation",34),
                                  ("status","executionCount",30),("spec","extra",True),
                                  ("metadata","labels",{"unreviewed":"label"})]:
            with self.subTest(key=key):
                self.live = copy.deepcopy(original)
                self.live[field][key] = value
                with self.assertRaises(ValueError):
                    p.promote("--apply", self.api)
                self.assertEqual(self.writes, [])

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
