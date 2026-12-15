"""Synthetic Cloud Run dry-run receipts; no cloud access, credentials or job starts."""
import copy
import json
import runpy
import unittest
from pathlib import Path

v = runpy.run_path(str(Path(__file__).resolve().parents[1] / "validate-writer-reference.py"))
p = v["rollout"]


class ReceiptTests(unittest.TestCase):
    def setUp(self):
        self.job = {"uid": p["UID"], "generation": "35", "observedGeneration": "35", "etag": "fixture",
                    "executionCount": 29, "latestCreatedExecution": {"name": p["PREVIOUS"]},
                    "terminalCondition": {"state": "CONDITION_SUCCEEDED"},
                    "template": {"template": {"containers": [{"image": p["IMAGE"], "name": "controller",
                                 "args": ["--recover-plan-ready"], "env": []}]}}}
        self.entry = p["writer_validation_request"](self.job, "3")["overrides"]["containerOverrides"][0]["env"][0]
        self.c = {"image": p["IMAGE"], "name": "controller", "env": [self.entry]}
        self.resource = {"@type": v["EXECUTION"], "job": v["JOBS"][1], "template": {"containers": [self.c]}}
        self.op = {"name": v["PARENTS"][0] + "/operations/test-id", "metadata": self.resource}
        self.terminal = {**self.op, "done": True, "response": self.resource}
        self.calls = []
        self.receipts = []
        self.poll = self.terminal

    def api(self, method, path, body=None):
        self.calls.append((method, path))
        if path == v["JOB_PATH"]:
            self.assertEqual(method, "GET")
            return copy.deepcopy(self.job)
        if method == "POST":
            self.assertEqual(path, v["JOB_PATH"] + ":run")
            self.assertEqual(body, p["writer_validation_request"](self.job, "3"))
            self.assertIs(body["validateOnly"], True)
            return self.op
        self.assertEqual((method, path), ("GET", "/v2/" + self.op["name"]))
        self.assertEqual(self.receipts[0]["phase"], "initial")
        if isinstance(self.poll, Exception):
            raise self.poll
        return self.poll

    def validate(self):
        return v["validate"]("3", self.api, self.receipts.append, lambda _: None)

    def test_initial_metadata_captured_before_poll_and_terminal_match(self):
        self.assertEqual(self.validate(), "TERMINAL_REFERENCE_VERIFIED")
        self.assertEqual([r["phase"] for r in self.receipts], ["initial", "poll", "jobReadback"])
        self.assertTrue(self.receipts[0]["metadataChecks"]["writerReference"])
        self.assertEqual([m for m, _ in self.calls], ["GET", "POST", "GET", "GET"])

    def test_partial_metadata_can_be_followed_by_complete_response(self):
        self.op["metadata"] = {"@type": v["EXECUTION"], "template": {}}
        self.assertEqual(self.validate(), "TERMINAL_REFERENCE_VERIFIED")

    def test_initial_receipt_survives_404_without_new_post(self):
        self.poll = ValueError("HTTP 404")
        with self.assertRaisesRegex(ValueError, "404"):
            self.validate()
        self.assertTrue(self.receipts[0]["metadataChecks"]["writerReference"])
        self.assertFalse(self.receipts[0]["done"])
        self.assertEqual([m for m, _ in self.calls], ["GET", "POST", "GET", "GET"])

    def test_metadata_only_never_proves_terminal_validation(self):
        self.poll = self.op
        self.assertEqual(self.validate(), "INCONCLUSIVE")
        self.assertEqual(sum(m == "POST" for m, _ in self.calls), 1)
        self.assertEqual(self.receipts[-1]["phase"], "jobReadback")

    def test_done_without_matching_response_is_inconclusive(self):
        self.poll = {**self.op, "done": True}
        self.assertEqual(self.validate(), "INCONCLUSIVE")

    def test_reject_wrong_or_ambiguous_scope_and_hide_raw_values(self):
        for change in ("version", "secret", "duplicate", "inline", "image", "job", "execution", "container", "type"):
            with self.subTest(change=change):
                self.setUp()
                ref = self.entry["valueSource"]["secretKeyRef"]
                if change in ref:
                    ref[change] = "unexpected-sensitive-value"
                elif change == "duplicate":
                    self.c["env"].append(dict(self.entry))
                elif change == "inline":
                    self.entry["value"] = "unexpected-sensitive-value"
                elif change == "image":
                    self.c["image"] = "different-image"
                elif change == "job":
                    self.resource["job"] = "another-job"
                elif change == "execution":
                    self.resource["name"] = v["JOBS"][0] + "-other/executions/id"
                elif change == "container":
                    self.c["name"] = "another-container"
                else:
                    self.resource["@type"] = "not-an-execution"
                self.assertEqual(self.validate(), "PROVIDER_FIELDS_MISMATCH")
                self.assertNotIn("unexpected-sensitive-value", json.dumps(self.receipts))

    def test_provider_error_with_matching_metadata_never_passes(self):
        self.op["error"] = {"message": "unexpected-sensitive-value"}
        self.assertEqual(self.validate(), "PROVIDER_ERROR_OR_INVALID_OPERATION")
        self.assertNotIn("unexpected-sensitive-value", json.dumps(self.receipts))

    def test_other_operation_rejected(self):
        self.poll = {**self.terminal, "name": self.op["name"] + "-other"}
        with self.assertRaisesRegex(ValueError, "identity changed"):
            self.validate()

    def test_wrong_operation_project_never_polled(self):
        self.op["name"] = "projects/other/locations/us-west1/operations/test"
        with self.assertRaisesRegex(ValueError, "identity"):
            self.validate()
        self.assertEqual(len(self.calls), 3)

    def test_changed_history_or_etag_blocks_after_terminal_response(self):
        for key, value in (("executionCount", 30), ("etag", "changed")):
            with self.subTest(key=key):
                self.setUp()
                with self.assertRaises(ValueError):
                    v["validate"]("3", self.api, self.receipts.append, lambda _: self.job.update({key: value}))
                self.assertEqual(self.calls[-1], ("GET", v["JOB_PATH"]))
