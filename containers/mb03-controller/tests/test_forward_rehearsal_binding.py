import copy
import sys
import unittest
from pathlib import Path

sys.path.insert(
    0, str(Path(__file__).resolve().parents[1])
)

from rehearsal_gate import (
    check_forward_decision_binding,
    digest,
    HandoffError,
)


def fixture():
    deployment = {
        "controllerImage": "synthetic-image",
        "jobGeneration": "50"
    }

    receipt = {
        "missionId": "MB03-MISSION-001",
        "status": "PASS",
        "plannedDeployment": deployment,
        "execution": "synthetic-test-execution"
    }

    packet = {
        "receipt": receipt,
        "reviewComment": 123
    }

    decision = {
        "schema":
            "pbos.mb03.forward-deployment-decision.v1",
        "missionId": "MB03-MISSION-001",
        "repository": "sgwalton87/playbook-platform",
        "executionAuthorized": False,
        "rehearsalReceiptSha256": digest(receipt),
        "rehearsalReviewComment": 123,
        "deployment": copy.deepcopy(deployment)
    }

    return decision, packet


class ForwardRehearsalBindingTests(unittest.TestCase):

    def test_exact_binding(self):
        decision, packet = fixture()
        check_forward_decision_binding(decision, packet)

    def test_tampered_receipt(self):
        decision, packet = fixture()
        packet["receipt"]["execution"] = "substituted"
        with self.assertRaises(HandoffError):
            check_forward_decision_binding(decision, packet)

    def test_review_substitution(self):
        decision, packet = fixture()
        decision["rehearsalReviewComment"] = 456
        with self.assertRaises(HandoffError):
            check_forward_decision_binding(decision, packet)

    def test_deployment_drift(self):
        decision, packet = fixture()
        decision["deployment"]["jobGeneration"] = "51"
        with self.assertRaises(HandoffError):
            check_forward_decision_binding(decision, packet)

    def test_wrong_mission(self):
        decision, packet = fixture()
        decision["missionId"] = "MB03-MISSION-002"
        with self.assertRaises(HandoffError):
            check_forward_decision_binding(decision, packet)

    def test_execution_flag(self):
        decision, packet = fixture()
        decision["executionAuthorized"] = True
        with self.assertRaises(HandoffError):
            check_forward_decision_binding(decision, packet)

    def test_failed_rehearsal(self):
        decision, packet = fixture()
        packet["receipt"]["status"] = "FAIL"
        decision["rehearsalReceiptSha256"] = digest(
            packet["receipt"]
        )
        with self.assertRaises(HandoffError):
            check_forward_decision_binding(decision, packet)



from unittest.mock import patch
import rehearsal_gate as gate


class ForwardRehearsalIntegrationTests(unittest.TestCase):

    def test_runs_existing_verification_sequence(self):
        decision, packet = fixture()

        receipt = packet["receipt"]
        receipt["secretVersionRetirementProof"] = {
            "versions": []
        }
        decision["rehearsalReceiptSha256"] = digest(receipt)

        with patch.multiple(
            gate,
            load_packet=unittest.mock.DEFAULT,
            gh_json=unittest.mock.DEFAULT,
            deployment=unittest.mock.DEFAULT,
            check=unittest.mock.DEFAULT,
            verify_execution=unittest.mock.DEFAULT,
            verify_github=unittest.mock.DEFAULT,
            verify_ack_drill=unittest.mock.DEFAULT,
            check_credential_controls=unittest.mock.DEFAULT,
        ) as mocks:

            mocks["load_packet"].return_value = packet
            mocks["deployment"].return_value = decision["deployment"]
            mocks["verify_ack_drill"].return_value = {}

            gate.require_passing_rehearsal(
                "--terminal-successor",
                forward_decision=decision
            )

            self.assertEqual(mocks["check"].call_count, 2)
            self.assertEqual(mocks["deployment"].call_count, 2)
            self.assertEqual(mocks["gh_json"].call_count, 2)

            mocks["verify_execution"].assert_called_once()
            mocks["verify_github"].assert_called_once()
            mocks["verify_ack_drill"].assert_called_once()
            mocks["check_credential_controls"].assert_called_once()

    def test_rejects_binding_before_provider_queries(self):
        decision, packet = fixture()
        decision["rehearsalReceiptSha256"] = "0" * 64

        with patch.object(
            gate, "load_packet", return_value=packet
        ), patch.object(gate, "gh_json") as api:

            with self.assertRaises(HandoffError):
                gate.require_passing_rehearsal(
                    "--terminal-successor",
                    forward_decision=decision
                )

            api.assert_not_called()

    def test_provider_verification_failure_is_fatal(self):
        decision, packet = fixture()

        with patch.object(
            gate, "load_packet", return_value=packet
        ), patch.object(
            gate, "gh_json", return_value={}
        ), patch.object(
            gate, "deployment",
            return_value=decision["deployment"]
        ), patch.object(
            gate, "check"
        ), patch.object(
            gate, "verify_execution",
            side_effect=HandoffError("Synthetic provider failure")
        ):

            with self.assertRaises(HandoffError):
                gate.require_passing_rehearsal(
                    "--terminal-successor",
                    forward_decision=decision
                )


if __name__ == "__main__":
    unittest.main()
