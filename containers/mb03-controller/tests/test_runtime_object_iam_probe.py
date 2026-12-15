"""Offline negative and positive checks for the provider-native read-only IAM verifier."""
import json
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import runtime_object_iam_probe as probe
from rehearsal_storage_access import PRINCIPAL, CREATE, READ, storage_access_plan

ATTEMPT = "1de355a4-a25a-44bd-8086-ba546b5613b0"
NEIGHBOR = "9397d8a8-a7d8-4274-a72b-7f7490fb2543"


class RuntimeObjectIamProbeTests(unittest.TestCase):
    def setUp(self):
        self.plan = storage_access_plan(ATTEMPT, NEIGHBOR)
        self.positive = next(c for c in self.plan["checks"] if c["expected"] == "CAN_ACCESS"
                             and c["permission"] == CREATE and c["object"])
        self.negative = next(c for c in self.plan["checks"] if c["expected"] == "CANNOT_ACCESS"
                             and c["permission"] == CREATE)
        self.read_positive = next(c for c in self.plan["checks"] if c["expected"] == "CAN_ACCESS"
                                  and c["permission"] == READ)
        self.read_negative = next(c for c in self.plan["checks"] if c["expected"] == "CANNOT_ACCESS"
                                  and c["permission"] == READ)
        self.readonly_plan = {**self.plan, "checks": [
            c for c in self.plan["checks"] if c["permission"] != CREATE]}

    def response(self, case, present):
        p = []
        if present:
            p.append(case["permission"])
        return lambda url, token: (200, json.dumps({"kind":"storage#testIamPermissionsResponse",
                                                    "permissions":p}).encode())

    def test_positive_and_negative_exact_object_results(self):
        a = probe.test_permission(self.read_positive, "fixture", self.response(self.read_positive, True))
        b = probe.test_permission(self.read_negative, "fixture", self.response(self.read_negative, False))
        self.assertTrue(a["matches"])
        self.assertTrue(b["matches"])

    def test_unexpected_allow_and_denial_block(self):
        self.assertFalse(probe.test_permission(self.read_positive, "fixture",
                         self.response(self.read_positive, False))["matches"])
        self.assertFalse(probe.test_permission(self.read_negative, "fixture",
                         self.response(self.read_negative, True))["matches"])

    def test_unsupported_missing_or_invalid_provider_response_is_blocked(self):
        for code, blob in ((400,b'{}'),(404,b'{}'),(403,b'{}'),(405,b'{}'),
                           (200,b'{}'),(200,b'{"kind":"other","permissions":[]}'),
                           (200,b'not json')):
            with self.subTest(code=code,blob=blob), self.assertRaises(Exception):
                probe.test_permission(self.read_positive,"fixture", lambda url, token:(code,blob))

    def test_url_path_encodes_object_and_uses_get_endpoint(self):
        urls=[]
        def request(url, token):
            urls.append(url)
            return 200,json.dumps({"kind":"storage#testIamPermissionsResponse",
                                   "permissions":[READ]}).encode()
        probe.test_permission(self.read_positive, "fixture", request)
        self.assertIn("/iam/testPermissions?permissions=storage.objects.get",urls[0])
        self.assertIn("%2F", urls[0])

    def test_full_matrix_requires_all_provider_receipts(self):
        result=probe.execute_probe(self.readonly_plan,identity_and_token=lambda:(PRINCIPAL,"fixture"),
            check=lambda case, token:{"matches":True})
        self.assertTrue(result["matchesExpected"])
        self.assertEqual(len(result["checks"]),len(self.readonly_plan["checks"]))
        self.assertFalse(result["missionExecutionAuthorized"])

    def test_one_failed_check_blocks_complete_matrix(self):
        calls=[0]
        def check(case, token):
            calls[0]+=1
            return {"matches":calls[0]!=1}
        result=probe.execute_probe(self.readonly_plan,identity_and_token=lambda:(PRINCIPAL,"fixture"),check=check)
        self.assertFalse(result["matchesExpected"])
        self.assertEqual(result["status"],"RUNTIME_OBJECT_IAM_PROBE_BLOCKED")

    def test_wrong_principal_fails_closed(self):
        with self.assertRaisesRegex(Exception,"Incorrect audited runtime identity"):
            probe.execute_probe(self.readonly_plan,identity_and_token=lambda:("other@example.invalid","fixture"),
                                check=lambda *args:{"matches":True})

    def test_missing_metadata_or_wrong_identity_refuses_token_usage(self):
        with self.assertRaisesRegex(Exception,"principal"):
            probe.runtime_identity_and_token(
                lambda path:"wrong@example.invalid" if path.endswith("/email") else
                '{"access_token":"bad","token_type":"Bearer"}')

    def test_exact_generation_50_create_matrix_refused_before_any_identity_or_network(self):
        called = []
        def forbidden_identity():
            called.append("identity")
            raise AssertionError("Should not request metadata or token")
        def forbidden_network(*_):
            called.append("network")
            raise AssertionError("Should not request object IAM API")
        with self.assertRaisesRegex(probe.ProofMethodUnsupported,
                                    "OBJECT_CREATE_TEST_UNSUPPORTED_FOR_EXACT_PATH"):
            probe.execute_probe(self.plan,identity_and_token=forbidden_identity,
                                check=forbidden_network)
        self.assertEqual(called, [])

    def test_even_mock_positive_create_cannot_be_certified(self):
        called = []
        with self.assertRaises(probe.ProofMethodUnsupported):
            probe.test_permission(self.positive, "fixture", lambda *x: called.append(x))
        with self.assertRaises(probe.ProofMethodUnsupported):
            probe.test_permission(self.negative, "fixture", lambda *x: called.append(x))
        self.assertEqual(called, [])

    def test_cli_reports_exact_safe_stage_not_generic_reason(self):
        with patch.object(sys,"argv",["probe","--attempt-nonce",ATTEMPT,
                                      "--neighbor-attempt-nonce",NEIGHBOR]), \
             patch.object(probe,"runtime_identity_and_token",
                          side_effect=AssertionError("No runtime identity should be requested")), \
             patch("builtins.print") as printed:
            self.assertEqual(probe.main(),1)
            output=json.loads(printed.call_args.args[0])
            self.assertEqual(output["stage"],"PROVIDER_METHOD_PREFLIGHT")
            self.assertEqual(output["reasonCode"],probe.UNSUPPORTED_CREATE_REASON)
            self.assertFalse(output["effectiveObjectWriteVerified"])
            self.assertFalse(output["missionExecutionAuthorized"])

    def test_execution_errors_never_print_secrets(self):
        with patch.object(sys,"argv",["probe","--attempt-nonce",ATTEMPT,
                                      "--neighbor-attempt-nonce",NEIGHBOR]), \
             patch.object(probe,"storage_access_plan",return_value=self.readonly_plan), \
             patch.object(probe,"runtime_identity_and_token",side_effect=OSError("secretvalue")), \
             patch("builtins.print") as printed:
            self.assertEqual(probe.main(),1)
            self.assertNotIn("secretvalue",printed.call_args.args[0])
            self.assertIn("BLOCKED",printed.call_args.args[0])


if __name__=="__main__":
    unittest.main()
