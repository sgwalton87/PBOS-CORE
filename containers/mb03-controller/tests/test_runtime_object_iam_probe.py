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

    def response(self, case, present):
        p = []
        if present:
            p.append(case["permission"])
        return lambda url, token: (200, json.dumps({"kind":"storage#testIamPermissionsResponse",
                                                    "permissions":p}).encode())

    def test_positive_and_negative_exact_object_results(self):
        a = probe.test_permission(self.positive, "fixture", self.response(self.positive, True))
        b = probe.test_permission(self.negative, "fixture", self.response(self.negative, False))
        self.assertTrue(a["matches"])
        self.assertTrue(b["matches"])

    def test_unexpected_allow_and_denial_block(self):
        self.assertFalse(probe.test_permission(self.positive, "fixture",
                         self.response(self.positive, False))["matches"])
        self.assertFalse(probe.test_permission(self.negative, "fixture",
                         self.response(self.negative, True))["matches"])

    def test_unsupported_missing_or_invalid_provider_response_is_blocked(self):
        for code, blob in ((404,b'{}'),(403,b'{}'),(405,b'{}'),
                           (200,b'{}'),(200,b'{"kind":"other","permissions":[]}'),
                           (200,b'not json')):
            with self.subTest(code=code,blob=blob), self.assertRaises(Exception):
                probe.test_permission(self.positive,"fixture", lambda url, token:(code,blob))

    def test_url_path_encodes_object_and_uses_get_endpoint(self):
        urls=[]
        def request(url, token):
            urls.append(url)
            return 200,json.dumps({"kind":"storage#testIamPermissionsResponse",
                                   "permissions":[CREATE]}).encode()
        probe.test_permission(self.positive, "fixture", request)
        self.assertIn("/iam/testPermissions?permissions=storage.objects.create",urls[0])
        self.assertIn("%2F", urls[0])

    def test_full_matrix_requires_all_provider_receipts(self):
        result=probe.execute_probe(self.plan,identity_and_token=lambda:(PRINCIPAL,"fixture"),
            check=lambda case, token:{"matches":True})
        self.assertTrue(result["matchesExpected"])
        self.assertEqual(len(result["checks"]),len(self.plan["checks"]))
        self.assertFalse(result["missionExecutionAuthorized"])

    def test_one_failed_check_blocks_complete_matrix(self):
        calls=[0]
        def check(case, token):
            calls[0]+=1
            return {"matches":calls[0]!=1}
        result=probe.execute_probe(self.plan,identity_and_token=lambda:(PRINCIPAL,"fixture"),check=check)
        self.assertFalse(result["matchesExpected"])
        self.assertEqual(result["status"],"RUNTIME_OBJECT_IAM_PROBE_BLOCKED")

    def test_wrong_principal_fails_closed(self):
        with self.assertRaisesRegex(Exception,"Incorrect audited runtime identity"):
            probe.execute_probe(self.plan,identity_and_token=lambda:("other@example.invalid","fixture"),
                                check=lambda *args:{"matches":True})

    def test_missing_metadata_or_wrong_identity_refuses_token_usage(self):
        with self.assertRaisesRegex(Exception,"principal"):
            probe.runtime_identity_and_token(
                lambda path:"wrong@example.invalid" if path.endswith("/email") else
                '{"access_token":"bad","token_type":"Bearer"}')

    def test_execution_errors_never_print_secrets(self):
        with patch.object(sys,"argv",["probe","--attempt-nonce",ATTEMPT,
                                      "--neighbor-attempt-nonce",NEIGHBOR]), \
             patch.object(probe,"runtime_identity_and_token",side_effect=OSError("secretvalue")), \
             patch("builtins.print") as printed:
            self.assertEqual(probe.main(),1)
            self.assertNotIn("secretvalue",printed.call_args.args[0])
            self.assertIn("BLOCKED",printed.call_args.args[0])


if __name__=="__main__":
    unittest.main()
