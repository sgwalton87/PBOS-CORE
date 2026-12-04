import json
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import terminal_successor as review


class TerminalSuccessorReview(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        path = Path(__file__).resolve().parents[3] / "infra/mb03/mission-001-terminal-review.json"
        cls.packet = json.loads(path.read_text())

    def test_review_digest_and_evidence_separation(self):
        decision = self.packet["decision"]
        self.assertEqual(review.digest(json.dumps(decision, sort_keys=True, separators=(",", ":")).encode()),
                         self.packet["decisionSha256"])
        self.assertFalse(self.packet["executionAuthorized"])
        self.assertIs(decision["providerReportedCreate"]["provisioningStarted"], False)
        self.assertIs(decision["laterBoot"]["missionExecuted"], False)
        self.assertNotEqual(decision["laterBoot"]["execution"], decision["terminalExecution"])

    def test_boot_requires_exact_distinct_readiness_receipt(self):
        row = self.packet["decision"]["laterBoot"]
        def log(data):
            return b"2026-12-01T17:27:10Z " + json.dumps(data).encode() + b"\n"
        self.assertEqual(review.later_boot_receipt(log(row)), row)
        for data in (b"", log(row)*2, log(dict(row, exitCode=False)), log(dict(row, missionExecuted=True)),
                     log(dict(row, image="latest")), log(dict(row, execution=review.EXECUTION)),
                     log(dict(row, teardown="unknown"))):
            with self.subTest(data=data), self.assertRaises(ValueError):
                review.later_boot_receipt(data)

    def test_tree_preserves_sibling_and_rejects_changed_target(self):
        def tree_id(target):
            return review.git_id("tree", b"100644 a\0" + bytes.fromhex(target)
                                 + b"100644 b\0" + bytes.fromhex("12"*20))
        root = tree_id(review.PREIMAGE)
        entries = [{"path": n, "mode": "100644", "type": "blob", "sha": sha}
                   for n, sha in (("a", review.PREIMAGE), ("b", "12"*20))]
        response = {"sha": root, "truncated": False, "tree": entries}
        def project():
            return review.projected_tree(lambda _: response, root, ["a"], "11"*20)
        self.assertEqual(project(), tree_id("11"*20))
        entries[1]["sha"] = "34"*20
        with self.assertRaisesRegex(ValueError, "tree identity"):
            project()
        entries[0]["sha"] = "56"*20
        with self.assertRaisesRegex(ValueError, "preimage"):
            project()

    def test_publication_checks_exact_branch_and_all_pr_states(self):
        head = "refs/heads/" + review.BRANCH
        def ref(name):
            return {"ref": name, "object": {"type": "commit", "sha": "a" * 40}}
        for refs, prs, error in (([ref(head)], [], "branch"),
                                 ([ref("refs/heads/pbos")], [], "branch"),
                                 ([ref(head + "/preview")], [], "branch"),
                                 ([], [{"state": "closed"}], "PR"),
                                 ([], [{"draft": True}], "PR"),
                                 ({}, [], "branch"), ([], None, "PR"),
                                 ([ref("refs/heads/unrelated")], [], "branch"),
                                 ([{"ref": head + "-archive"}], [], "branch"),
                                 ([ref(head + "-archive"), ref("refs/heads/pbos/other")], [], None)):
            def read(path):
                if path == "/git/matching-refs/heads/pbos":
                    return refs
                self.assertEqual(path, "/pulls?state=all&head=sgwalton87%3A" + review.BRANCH + "&per_page=1")
                return prs
            with self.subTest(refs=refs, prs=prs):
                if error:
                    with self.assertRaisesRegex(ValueError, error):
                        review.verify_publication_absent(read)
                else:
                    review.verify_publication_absent(read)

    def test_moved_storage_generation_blocks_read(self):
        with patch.object(review, "cloud", return_value=b"999\n") as reader:
            with self.assertRaisesRegex(ValueError, "generation"):
                review.pinned(review.STATE, review.STATE_GEN)
            self.assertEqual(reader.call_count, 1)

    def test_wrong_state_bytes_stop_before_other_reads(self):
        def unexpected(*args):
            self.fail("should have stopped at state digest")
        with self.assertRaisesRegex(ValueError, "terminal state SHA"):
            review.inspect(unexpected, lambda *_: b"{}", unexpected, unexpected)
