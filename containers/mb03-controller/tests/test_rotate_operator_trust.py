import copy
import hashlib
import importlib.util
import json
import unittest
from pathlib import Path
from unittest.mock import patch

module = importlib.util.spec_from_file_location("rotation", Path(__file__).resolve().parents[1] / "rotate-operator-trust.py")
rotation = importlib.util.module_from_spec(module)
module.loader.exec_module(rotation)
rollout = rotation.rollout
IMAGE = rollout["IMAGE"].split("@")[0] + "@sha256:" + "1" * 64


class RotationTests(unittest.TestCase):
    def setUp(self):
        self.live = rollout["reviewed_manifest"]()
        self.live["metadata"].update(uid=rollout["UID"], generation=35, resourceVersion="before", namespace="211508256780")
        self.live["status"] = {"observedGeneration": 35, "executionCount": 29,
                               "latestCreatedExecution": {"name": rollout["PREVIOUS"], "completionStatus": "EXECUTION_SUCCEEDED"},
                               "conditions": [{"type": "Ready", "status": "True"}]}
        digest = hashlib.sha256(json.dumps(self.live["spec"], sort_keys=True, separators=(",", ":")).encode()).hexdigest()
        pin = patch.object(rotation, "BASELINE_SHA", digest)
        pin.start()
        self.addCleanup(pin.stop)
        self.writes = 0
        self.change_preview = False
        self.lose_response = False

    def api(self, method, path, body=None):
        self.assertIn(path, [rotation.ENDPOINT, rotation.ENDPOINT + "?dryRun=all"])
        if method == "GET":
            return copy.deepcopy(self.live)
        self.assertEqual(method, "PUT")
        self.assertEqual(body["metadata"]["resourceVersion"], "before")
        if "dryRun" in path:
            result = copy.deepcopy(body)
            if self.change_preview:
                rollout["container"](result["spec"])["args"] = []
            return result
        self.writes += 1
        self.live["spec"] = copy.deepcopy(body["spec"])
        self.live["metadata"]["generation"] = self.live["status"]["observedGeneration"] = 36
        if self.lose_response:
            raise TimeoutError()
        return self.live

    def test_rotation_reads_back_version_and_image_without_changing_execution_history(self):
        self.lose_response = True
        result = rotation.activate(IMAGE, self.api)
        self.assertEqual((result["generation"], result["executionCount"], self.writes), (36, 29, 1))
        c = rollout["container"](self.live["spec"])
        self.assertEqual(c["image"], IMAGE)
        self.assertEqual(c["args"][-1], "--recover-plan-ready")
        self.assertEqual([e["value"] for e in c["env"] if e["name"] == "PBOS_APPROVAL_PUBLIC_KEY_SHA256"], [rotation.NEW])
        volumes = self.live["spec"]["template"]["spec"]["template"]["spec"]["volumes"]
        self.assertEqual([v["secret"]["items"] for v in volumes if v["name"] == "operator-public-key"],
                         [[{"key": "2", "path": "public.pem"}]])

    def test_drift_is_rejected_before_write(self):
        self.change_preview = True
        with self.assertRaisesRegex(ValueError, "Server preview"):
            rotation.activate(IMAGE, self.api)
        self.assertEqual(self.writes, 0)

    def test_execution_count_change_blocks_rotation(self):
        self.live["status"]["executionCount"] += 1
        with self.assertRaisesRegex(ValueError, "Execution history"):
            rotation.activate(IMAGE, self.api)
        self.assertEqual(self.writes, 0)
