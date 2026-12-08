import copy
import contextlib
import io
import json
import sys
import tempfile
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

    def test_requires_observed_parity_before_loading_receipt_or_querying_providers(self):
        decision, _ = fixture()
        with patch.object(gate, "load_packet") as packet, patch.object(gate, "gh_json") as api:
            with self.assertRaisesRegex(HandoffError, "requires independently observed parity"):
                gate.require_passing_rehearsal("--forward-continuation", forward_decision=decision)
            packet.assert_not_called()
            api.assert_not_called()
        with self.assertRaisesRegex(HandoffError, "requires independently observed parity"):
            gate.check({"receipt": {}}, {}, {}, 0, forward_decision=decision)

    def test_forward_mode_and_decision_cannot_be_mixed_with_historical_mode(self):
        decision, _ = fixture()
        cases = (("--forward-continuation", None), ("--terminal-successor", decision),
                 ("--recover-plan-ready", decision))
        for mode, external in cases:
            with self.subTest(mode=mode), patch.object(gate, "load_packet") as packet:
                with self.assertRaisesRegex(HandoffError, "own controller mode and external decision"):
                    gate.require_passing_rehearsal(mode, forward_decision=external,
                                                  independently_observed_parity={})
                packet.assert_not_called()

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
                "--forward-continuation",
                forward_decision=decision,
                independently_observed_parity={}
            )

            self.assertEqual(mocks["check"].call_count, 2)
            self.assertEqual(mocks["deployment"].call_count, 2)
            self.assertEqual(mocks["gh_json"].call_count, 2)
            for call in mocks["check"].call_args_list:
                self.assertEqual(call.kwargs["independently_observed_parity"], {})
                self.assertEqual(call.kwargs["forward_decision"], decision)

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

            with self.assertRaisesRegex(HandoffError, "rehearsal digest mismatch"):
                gate.require_passing_rehearsal(
                    "--forward-continuation",
                    forward_decision=decision,
                    independently_observed_parity={}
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

            with self.assertRaisesRegex(HandoffError, "Synthetic provider failure"):
                gate.require_passing_rehearsal(
                    "--forward-continuation",
                    forward_decision=decision,
                    independently_observed_parity={}
                )


class ForwardRehearsalCliTests(unittest.TestCase):

    def exports(self, folder):
        decision, _ = fixture()
        decision["coreCommit"] = "a" * 40
        wrapper = {"decision": decision, "decisionSha256": digest(decision),
                   "status": "READY_FOR_INDEPENDENT_DECISION_REVIEW"}
        decision_path = Path(folder) / "decision.json"
        parity_path = Path(folder) / "observed-parity.json"
        decision_path.write_text(json.dumps(wrapper))
        parity_path.write_text(json.dumps({"schema": "pbos.mb03.scope-aware-parity.v1"}))
        return wrapper, decision_path, parity_path

    def test_cli_success_requires_full_provider_gate_and_grants_no_authority(self):
        with tempfile.TemporaryDirectory() as folder:
            wrapper, decision_path, parity_path = self.exports(folder)
            output = io.StringIO()
            with patch.object(gate, "require_passing_rehearsal") as verify, contextlib.redirect_stdout(output):
                gate.main(["verify-forward-rehearsal", "--decision", str(decision_path),
                           "--observed-parity", str(parity_path)])
                verify.assert_called_once_with("--forward-continuation", forward_decision=wrapper["decision"],
                    independently_observed_parity={"schema": "pbos.mb03.scope-aware-parity.v1"})
            result = json.loads(output.getvalue())
            self.assertEqual(result["status"], "FORWARD_REHEARSAL_READBACK_VERIFIED")
            self.assertEqual(result["decisionSha256"], wrapper["decisionSha256"])
            self.assertFalse(result["missionExecutionAuthorized"])
            self.assertFalse(result["certificationGranted"])

    def test_cli_never_prints_verified_when_provider_readback_fails(self):
        with tempfile.TemporaryDirectory() as folder:
            _, decision_path, parity_path = self.exports(folder)
            output, errors = io.StringIO(), io.StringIO()
            with patch.object(gate, "require_passing_rehearsal", side_effect=HandoffError("Synthetic provider drift")), \
                 contextlib.redirect_stdout(output), contextlib.redirect_stderr(errors):
                with self.assertRaises(SystemExit) as stopped:
                    gate.main(["verify-forward-rehearsal", "--decision", str(decision_path),
                               "--observed-parity", str(parity_path)])
            self.assertEqual(stopped.exception.code, 1)
            self.assertEqual(output.getvalue(), "")
            self.assertIn("Synthetic provider drift", errors.getvalue())

    def test_invalid_wrapper_is_rejected_before_provider_reads(self):
        for change in ("digest", "status", "schema", "authority", "extra field", "duplicate field"):
            with self.subTest(change=change), tempfile.TemporaryDirectory() as folder:
                wrapper, decision_path, parity_path = self.exports(folder)
                if change == "digest": wrapper["decisionSha256"] = "0" * 64
                if change == "status": wrapper["status"] = "EXECUTION_AUTHORIZED"
                if change == "schema": wrapper["decision"]["schema"] = "unknown"
                if change == "authority": wrapper["decision"]["executionAuthorized"] = True
                if change == "extra field": wrapper["executionAuthorized"] = True
                raw = json.dumps(wrapper)
                if change == "duplicate field": raw = raw[:-1] + ', "decisionSha256": "' + "0" * 64 + '"}'
                decision_path.write_text(raw)
                with patch.object(gate, "require_passing_rehearsal") as verify:
                    with self.assertRaises(HandoffError):
                        gate.verify_forward_rehearsal(decision_path, parity_path)
                    verify.assert_not_called()


if __name__ == "__main__":
    unittest.main()
