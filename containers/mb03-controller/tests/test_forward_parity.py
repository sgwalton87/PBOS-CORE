import copy
import sys
import unittest
from pathlib import Path

sys.path.insert(
    0, str(Path(__file__).resolve().parents[1])
)

from forward_parity import (
    check_scope_aware_parity,
    digest,
)
from writer_handoff import HandoffError


def fixture():
    mission = {
        "workerImage": "immutable-worker",
        "controllerImage": "immutable-controller",
        "model": "gpt-4.1-mini",
        "isolationPolicy": "a" * 64,
        "repositoryId": "mission-repository",
        "publisherPath": "mission-publisher",
        "verifierPath": "mission-verifier",
    }

    rehearsal = {
        **mission,
        "isolationPolicy": "b" * 64,
        "repositoryId": "disposable-repository",
        "publisherPath": "disposable-publisher",
        "verifierPath": "disposable-verifier",
    }

    reviewed = {
        "schema": "pbos.mb03.scope-aware-parity.v1",
        "missionExecutionAuthorized": False,
        "missionContractSha256": digest(mission),
        "rehearsalContractSha256": digest(rehearsal),
        "isolationProfiles": {
            "mission": mission["isolationPolicy"],
            "rehearsal": rehearsal["isolationPolicy"],
        },
        "differences": {
            key: {
                "mission": mission[key],
                "rehearsal": rehearsal[key],
            }
            for key in mission
            if mission[key] != rehearsal[key]
        },
    }

    return mission, rehearsal, reviewed


class ForwardParityTests(unittest.TestCase):

    def test_accepts_exact_scope_specific_bindings(self):
        m, r, p = fixture()

        result = check_scope_aware_parity(
            m, r, p, copy.deepcopy(p)
        )

        self.assertEqual(
            result["status"],
            "SCOPE_AWARE_PARITY_BINDINGS_VERIFIED"
        )

        self.assertFalse(
            result["missionExecutionAuthorized"]
        )

    def test_rejects_worker_image_drift(self):
        m, r, p = fixture()
        r["workerImage"] = "substituted"

        with self.assertRaises(HandoffError):
            check_scope_aware_parity(m, r, p, p)

    def test_rejects_controller_image_drift(self):
        m, r, p = fixture()
        r["controllerImage"] = "substituted"

        with self.assertRaises(HandoffError):
            check_scope_aware_parity(m, r, p, p)

    def test_rejects_model_drift(self):
        m, r, p = fixture()
        r["model"] = "substituted"

        with self.assertRaises(HandoffError):
            check_scope_aware_parity(m, r, p, p)

    def test_rejects_substituted_isolation_profile(self):
        m, r, p = fixture()

        p["isolationProfiles"]["mission"] = "c" * 64

        with self.assertRaises(HandoffError):
            check_scope_aware_parity(m, r, p, p)

    def test_rejects_missing_difference(self):
        m, r, p = fixture()

        del p["differences"]["repositoryId"]

        with self.assertRaises(HandoffError):
            check_scope_aware_parity(m, r, p, p)

    def test_rejects_independent_evidence_drift(self):
        m, r, p = fixture()

        observed = copy.deepcopy(p)
        observed["missionContractSha256"] = "f" * 64

        with self.assertRaises(HandoffError):
            check_scope_aware_parity(
                m, r, p, observed
            )

    def test_rejects_execution_authority(self):
        m, r, p = fixture()
        p["missionExecutionAuthorized"] = True

        with self.assertRaises(HandoffError):
            check_scope_aware_parity(m, r, p, p)



from forward_parity import (
    verify_independent_parity_review,
    verify_reviewed_forward_parity,
    REVIEWER_ID,
    REVIEW_ISSUE,
    REVIEW_PREFIX,
)
from unittest.mock import patch


class IndependentParityReviewTests(unittest.TestCase):

    def review_fixture(self):
        mission, rehearsal, reviewed = fixture()

        review = {
            "id": 123,
            "issue_url": REVIEW_ISSUE,
            "user": {
                "id": REVIEWER_ID,
                "login": "PlaybookNoReply",
            },
            "body": REVIEW_PREFIX + digest(reviewed),
        }

        return mission, rehearsal, reviewed, review

    def test_accepts_exact_review(self):
        _, _, reviewed, review = self.review_fixture()

        result = verify_independent_parity_review(
            reviewed, review, 123
        )

        self.assertEqual(
            result["paritySha256"], digest(reviewed)
        )

    def test_rejects_wrong_reviewer(self):
        _, _, reviewed, review = self.review_fixture()

        review["user"]["id"] = 294628948

        with self.assertRaises(HandoffError):
            verify_independent_parity_review(
                reviewed, review, 123
            )

    def test_rejects_wrong_issue(self):
        _, _, reviewed, review = self.review_fixture()

        review["issue_url"] = REVIEW_ISSUE + "0"

        with self.assertRaises(HandoffError):
            verify_independent_parity_review(
                reviewed, review, 123
            )

    def test_rejects_modified_review_digest(self):
        _, _, reviewed, review = self.review_fixture()

        review["body"] = REVIEW_PREFIX + "0" * 64

        with self.assertRaises(HandoffError):
            verify_independent_parity_review(
                reviewed, review, 123
            )

    def test_rejects_substituted_comment(self):
        _, _, reviewed, review = self.review_fixture()

        with self.assertRaises(HandoffError):
            verify_independent_parity_review(
                reviewed, review, 456
            )

    def test_reads_review_twice(self):
        m, r, reviewed, review = self.review_fixture()

        with patch(
            "writer_handoff.gh_json",
            return_value=review
        ) as api:

            result = verify_reviewed_forward_parity(
                m, r, reviewed,
                copy.deepcopy(reviewed), 123
            )

            self.assertEqual(api.call_count, 2)
            self.assertFalse(
                result["missionExecutionAuthorized"]
            )

    def test_rejects_review_change(self):
        m, r, reviewed, review = self.review_fixture()

        changed = copy.deepcopy(review)
        changed["body"] = "Review withdrawn"

        with patch(
            "writer_handoff.gh_json",
            side_effect=[review, changed]
        ):

            with self.assertRaises(HandoffError):
                verify_reviewed_forward_parity(
                    m, r, reviewed,
                    copy.deepcopy(reviewed), 123
                )


if __name__ == "__main__":
    unittest.main()
