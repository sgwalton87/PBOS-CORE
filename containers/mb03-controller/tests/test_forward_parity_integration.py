import copy
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(
    0, str(Path(__file__).resolve().parents[1])
)
sys.path.insert(
    0, str(Path(__file__).resolve().parent)
)

from test_forward_parity import fixture

from forward_parity import (
    digest,
    REVIEWER_ID,
    REVIEW_ISSUE,
    REVIEW_PREFIX,
)

from rehearsal_gate import (
    check_forward_parity_packet,
    HandoffError,
)


def evidence():
    mission, rehearsal, record = fixture()

    packet = {
        "receipt": {
            "missionContract": mission,
            "observedContract": rehearsal,
            "forwardParity": {
                "record": record,
                "reviewComment": 123,
            },
        }
    }

    review = {
        "id": 123,
        "issue_url": REVIEW_ISSUE,
        "user": {
            "id": REVIEWER_ID,
            "login": "PlaybookNoReply",
        },
        "body": REVIEW_PREFIX + digest(record),
    }

    return packet, copy.deepcopy(record), review


class ForwardParityIntegrationTests(unittest.TestCase):

    def test_exact_reviewed_parity(self):
        packet, observed, review = evidence()

        with patch(
            "writer_handoff.gh_json",
            return_value=review
        ) as api:

            result = check_forward_parity_packet(
                packet, observed
            )

            self.assertEqual(api.call_count, 2)
            self.assertFalse(
                result["missionExecutionAuthorized"]
            )
            self.assertFalse(
                result["certificationGranted"]
            )

    def test_rejects_unreviewed_packet(self):
        packet, observed, review = evidence()
        review["body"] = "Engineering proposal only"

        with patch(
            "writer_handoff.gh_json",
            return_value=review
        ):
            with self.assertRaises(HandoffError):
                check_forward_parity_packet(
                    packet, observed
                )

    def test_rejects_observed_drift(self):
        packet, observed, review = evidence()

        observed["isolationProfiles"]["mission"] = (
            "f" * 64
        )

        with patch(
            "writer_handoff.gh_json",
            return_value=review
        ):
            with self.assertRaises(HandoffError):
                check_forward_parity_packet(
                    packet, observed
                )

    def test_rejects_unapproved_worker_change(self):
        packet, observed, review = evidence()

        packet["receipt"]["observedContract"][
            "workerImage"
        ] = "substituted"

        with patch(
            "writer_handoff.gh_json",
            return_value=review
        ):
            with self.assertRaises(HandoffError):
                check_forward_parity_packet(
                    packet, observed
                )

    def test_rejects_extra_packet_authority(self):
        packet, observed, review = evidence()

        packet["receipt"]["forwardParity"][
            "executionAuthorized"
        ] = True

        with self.assertRaises(HandoffError):
            check_forward_parity_packet(
                packet, observed
            )

    def test_rejects_withdrawn_review(self):
        packet, observed, review = evidence()

        withdrawn = copy.deepcopy(review)
        withdrawn["body"] = "Review withdrawn"

        with patch(
            "writer_handoff.gh_json",
            side_effect=[review, withdrawn]
        ):
            with self.assertRaises(HandoffError):
                check_forward_parity_packet(
                    packet, observed
                )


if __name__ == "__main__":
    unittest.main()
