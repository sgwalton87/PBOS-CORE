import copy
import json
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
    check_forward_parity_bindings,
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


def bound_evidence():
    packet, _, review = evidence()
    candidate = json.loads((Path(__file__).resolve().parents[3] /
                            "infra/mb03/mission-001-forward-candidate.json").read_text())
    receipt = packet["receipt"]
    mission, rehearsal = receipt["missionContract"], receipt["observedContract"]
    mission["isolationPolicy"] = candidate["missionIsolationProfile"]
    record = receipt["forwardParity"]["record"]
    record.update(missionContractSha256=digest(mission),
                  isolationProfiles={"mission": mission["isolationPolicy"],
                                     "rehearsal": rehearsal["isolationPolicy"]},
                  differences={key: {"mission": mission[key], "rehearsal": rehearsal[key]}
                               for key in mission if mission[key] != rehearsal[key]})
    receipt.update(missionId="MB03-MISSION-001", status="PASS",
                   plannedDeployment=copy.deepcopy(candidate["deployment"]),
                   attemptNonce="964d9946-79c8-4185-bbdf-3594d0a735b5",
                   workerShutdownProof={"archive": {"value": {"provision": {"payload": {
                       "isolationProfile": rehearsal["isolationPolicy"]}}}}})
    packet["reviewComment"] = 456
    decision = {"schema": "pbos.mb03.forward-deployment-decision.v1",
                "missionId": receipt["missionId"], "repository": candidate["repository"],
                "executionAuthorized": False, "deployment": copy.deepcopy(receipt["plannedDeployment"]),
                "rehearsalReceiptSha256": digest(receipt), "rehearsalReviewComment": 456,
                "missionIsolationProfile": candidate["missionIsolationProfile"], "coreCommit": "a" * 40}
    policies = {name: {key: contract[key] for key in ("publisherPath", "verifierPath")}
                for name, contract in (("mission", mission), ("rehearsal", rehearsal))}
    review["body"] = REVIEW_PREFIX + digest(record)
    return packet, decision, copy.deepcopy(record), review, policies


class ForwardParityIntegrationTests(unittest.TestCase):

    def test_exact_forward_controller_pair_requires_independent_matching_evidence(self):
        dedicated="pbos-mb03-a1-controller@pbos-genesis-staging.iam.gserviceaccount.com"
        shared="pbos-mb03-playbook-codex@pbos-genesis-staging.iam.gserviceaccount.com"

        def verify(m=dedicated, r=shared, generation="54", omit=False, drift=False):
            packet, _, review = evidence()
            receipt = packet["receipt"]
            receipt["plannedDeployment"] = dict(jobGeneration=generation, controllerIdentity=m,
                                                 jobUid="573e3868-7259-4621-bae3-329ebbb44079")
            mission, rehearsal = receipt["missionContract"], receipt["observedContract"]
            mission["controllerIdentity"], rehearsal["controllerIdentity"] = m, r
            record = receipt["forwardParity"]["record"]
            record.update(missionContractSha256=digest(mission), rehearsalContractSha256=digest(rehearsal))
            if m != r and not omit:
                record["differences"]["controllerIdentity"] = dict(mission=m, rehearsal=r)
            review["body"] = REVIEW_PREFIX + digest(record)
            observed = copy.deepcopy(record)
            if drift:
                observed["differences"].pop("controllerIdentity")
            with patch("writer_handoff.gh_json",return_value=review):
                return check_forward_parity_packet(packet,observed)

        self.assertFalse(verify()["missionExecutionAuthorized"])
        for invalid in [dict(m=shared),dict(r=dedicated),dict(m=shared,r=dedicated),dict(m="other"),
                        dict(r="other"),dict(generation="53"),dict(omit=True),dict(drift=True)]:
            with self.subTest(invalid=invalid), self.assertRaises(HandoffError):
                verify(**invalid)

    def test_missing_reviewed_parity_packet_fails_explicitly(self):
        packet, decision, observed, _, _ = bound_evidence()
        del packet["receipt"]["forwardParity"]
        decision["rehearsalReceiptSha256"] = digest(packet["receipt"])
        with patch("rehearsal_gate.derive_forward_publication_policies") as source, \
             patch("writer_handoff.gh_json") as api:
            with self.assertRaisesRegex(HandoffError, "requires an independently reviewed parity packet"):
                check_forward_parity_bindings(packet, decision, observed)
            source.assert_not_called()
            api.assert_not_called()

    def test_scope_pins_and_independent_review_are_both_required(self):
        packet, decision, observed, review, policies = bound_evidence()
        with patch("rehearsal_gate.derive_forward_publication_policies", return_value=policies), \
             patch("writer_handoff.gh_json", return_value=review):
            result = check_forward_parity_bindings(packet, decision, observed)
            self.assertEqual(result["status"], "SCOPE_AWARE_PARITY_BINDINGS_VERIFIED")
            self.assertFalse(result["missionExecutionAuthorized"])

    def test_review_cannot_override_source_reconstructed_policy(self):
        packet, decision, observed, review, policies = bound_evidence()
        policies["mission"]["publisherPath"] = "changed-source-policy"
        with patch("rehearsal_gate.derive_forward_publication_policies", return_value=policies), \
             patch("writer_handoff.gh_json", return_value=review) as api:
            with self.assertRaisesRegex(HandoffError, "Forward mission policy differs: publisherPath"):
                check_forward_parity_bindings(packet, decision, observed)
            api.assert_not_called()

    def test_matching_source_does_not_replace_independent_review(self):
        packet, decision, observed, review, policies = bound_evidence()
        review["user"]["id"] = 294628948
        with patch("rehearsal_gate.derive_forward_publication_policies", return_value=policies), \
             patch("writer_handoff.gh_json", return_value=review):
            with self.assertRaisesRegex(HandoffError, "Independent parity reviewer mismatch"):
                check_forward_parity_bindings(packet, decision, observed)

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
