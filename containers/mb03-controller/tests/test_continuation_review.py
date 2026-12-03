import copy
import json
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import continuation_review as review


def failed_execution():
    return {"metadata": {"name": review.EXECUTION, "uid": review.UID, "labels": {
        "run.googleapis.com/job": review.old.JOB, "run.googleapis.com/jobUid": review.h.promotion["UID"],
        "run.googleapis.com/jobGeneration": "39", "cloud.googleapis.com/location": "us-west1"}},
        "spec": {"taskCount": 1, "template": {"spec": {"maxRetries": 0, "containers": [
            {"image": review.AMD64_IMAGE, "args": ["--terminal-successor"], "env": [
                {"name": "PBOS_SUCCESSOR_OWNER_NONCE", "value": review.NONCE}]}]}}},
        "status": {"failedCount": 1, "completionTime": "2026-12-02T08:10:59.112768Z", "conditions": [
            {"type": "Completed", "reason": "NonZeroExitCode", "status": "False"}]}}


class ContinuationReviewTests(unittest.TestCase):
    def test_owner_identity_text_and_issue_are_pinned(self):
        n = review.OWNER_COMMENT
        expected = review.old.digest(review.OWNER.encode())
        source = {"id": n, "html_url": f"{review.ISSUE}#issuecomment-{n}",
                  "issue_url": "https://api.github.com/repos/sgwalton87/PBOS-CORE/issues/95",
                  "user": {"id": 294628948, "login": "sgwalton87"},
                  "body": review.OWNER, "author_association": "OWNER"}
        self.assertEqual(review.check_record(source, n, expected)["bodySha256"], expected)
        for changes in ({"user": {"id": 1, "login": "sgwalton87"}}, {"body": review.OWNER + " Execute."},
                        {"issue_url": "https://api.github.com/repos/sgwalton87/PBOS-CORE/issues/96"}):
            with self.subTest(fields=list(changes)), self.assertRaises(ValueError):
                review.check_record({**source, **changes}, n, expected)

    def test_historical_execution_must_match_failed_signed_task(self):
        source = failed_execution()
        review.check_closed_execution(source)
        for path, value in (
            (("metadata", "uid"), "other"), (("metadata", "labels", "run.googleapis.com/jobGeneration"), "40"),
            (("spec", "taskCount"), 2), (("spec", "template", "spec", "maxRetries"), 1),
            (("spec", "template", "spec", "containers", 0, "image"), review.IMAGE),
            (("spec", "template", "spec", "containers", 0, "env", 0, "value"), "unrelated"),
            (("status", "conditions", 0, "status"), "True")):
            changed = copy.deepcopy(source)
            node = changed
            for name in path[:-1]:
                node = node[name]
            node[path[-1]] = value
            with self.subTest(path=path), self.assertRaises(ValueError):
                review.check_closed_execution(changed)

    def test_platform_ci_drift_rejected_even_if_blob_matches(self):
        record = {"type": "file", "path": ".github/workflows/ci.yml", "encoding": "base64",
                  "content": "eA==", "sha": review.old.git_id("blob", b"x")}
        with self.assertRaisesRegex(ValueError, "workflow bytes"):
            review.check_platform_ci(lambda _: record)

    def test_claim_conflict_stops_before_controller_or_publication_read(self):
        child = {"parentGeneration": review.old.JOURNAL_GEN, "decisionSha256": review.PREVIOUS_DECISION,
                 "nonce": review.NONCE}
        for key in child:
            def read_storage(uri, generation):
                self.assertEqual((uri, generation), (review.PREDECESSOR, review.GENERATION))
                return json.dumps({**child, key: "changed"}).encode()
            with self.subTest(key=key), patch.object(review, "check_record"), patch.object(review.old, "verify_terminal_state"), \
                    self.assertRaisesRegex(ValueError, "consumed successor"):
                review.inspect(get_comment=lambda _: {}, storage=read_storage, gcp=lambda *_: self.fail("unexpected call"))

    def test_post_rollout_checker_cannot_override_count_or_latest_execution(self):
        claim = {"parentGeneration": review.old.JOURNAL_GEN, "decisionSha256": review.PREVIOUS_DECISION,
                 "nonce": review.NONCE}
        status = {"executionCount": 33, "observedGeneration": 40, "conditions": [{"type": "Ready", "status": "True"}],
                  "latestCreatedExecution": {"name": review.EXECUTION, "completionStatus": "EXECUTION_FAILED"}}
        meta = {"uid": review.h.promotion["UID"], "name": review.old.JOB,
                "namespace": "211508256780", "generation": 40}
        for change in ({"executionCount": 34}, {"latestCreatedExecution": {"name": "other"}}):
            job = {"metadata": meta, "status": {**status, **change}}
            with self.subTest(change=change), patch.object(review, "check_record"), \
                    patch.object(review.old, "verify_terminal_state"), self.assertRaisesRegex(ValueError, f"expected 33 executions, latest {review.EXECUTION}; "
                                                   f"observed {job['status']['executionCount']}, latest "
                                                   f"{job['status']['latestCreatedExecution']['name']}"):
                review.inspect(storage=lambda *_: json.dumps(claim).encode(), get_comment=lambda _: {},
                               gcp=lambda *_: json.dumps(job).encode(), deployed_job_check=lambda _: None)

    def test_reviewed_packet_is_preparation_only_and_preserves_both_generations(self):
        records = Path(__file__).resolve().parents[3] / "infra/mb03"
        packet = json.loads((records / "mission-001-continuation-review.json").read_text())
        prior = json.loads((records / "mission-001-terminal-review.json").read_text())
        current = packet["decision"]
        self.assertIs(packet["executionAuthorized"], False)
        self.assertEqual(packet["status"], "READY_FOR_POLICY_REVIEW")
        self.assertEqual(current["predecessorDecisionSha256"], prior["decisionSha256"])
        for key in ("runId", "missionId", "reservation", "reservationGeneration", "candidatePublicationBase",
                    "beforeBlob", "contentSha256", "branch", "path", "expectedHeadTree"):
            self.assertEqual(current[key], prior["decision"][key], key)
        self.assertEqual(current["predecessorReservation"], review.PREDECESSOR)
        self.assertEqual(current["predecessorGeneration"], review.GENERATION)
        self.assertEqual(current["terminalExecution"], review.EXECUTION)
        self.assertEqual(review.old.digest(json.dumps(current, sort_keys=True, separators=(",", ":")).encode()),
                         packet["decisionSha256"])
