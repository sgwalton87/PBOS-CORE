"""Specific MB03 Gen50 session-initiation proof protocol tests (no network)."""
import json
import sys
import unittest
from pathlib import Path
from urllib.parse import quote
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import resumable_create_permission_proof as probe
from rehearsal_storage_access import storage_access_plan

ATTEMPT = probe.ATTEMPT
NEIGHBOR = probe.NEIGHBOR


class ResumableCreatePermissionProofTest(unittest.TestCase):
    def setUp(self):
        self.plan = storage_access_plan(ATTEMPT, NEIGHBOR)
        self.cases = probe.exact_cases(self.plan)
        self.allowed = self.cases[0]
        self.denied = next(c for c in self.cases if c["expected"] == "CANNOT_ACCESS")
        self.calls = []

    @staticmethod
    def location(case):
        return ("https://storage.googleapis.com/upload/storage/v1/b/" + case["bucket"]
                + "/o?uploadType=resumable&name=" + quote(case["object"], safe="")
                + "&upload_id=SESSION_SECRET_DO_NOT_LOG")

    def allowed_request(self, case):
        def request(method, path, **kwargs):
            self.calls.append((method, path, kwargs))
            if method == "POST":
                return 200, self.location(case)
            if method == "DELETE":
                return 499, None
            raise AssertionError("method must not be used")
        return request

    def test_case_matrix_is_exact_per_attempt_and_not_caller_defined(self):
        self.assertEqual([c["caseIndex"] for c in self.cases], list(probe.CREATE_INDICES))
        self.assertEqual(len(self.cases), 12)
        self.assertEqual(sum(c["expected"] == "CAN_ACCESS" for c in self.cases), 4)
        self.assertEqual(sum(c["expected"] == "CANNOT_ACCESS" for c in self.cases), 8)
        self.assertEqual(self.cases[0]["ifGenerationMatch"], "1796885104160993")
        self.assertEqual(next(c for c in self.cases if c["caseIndex"] == 18)["ifGenerationMatch"],
                         "1796753211994893")
        self.assertTrue(all(c["ifGenerationMatch"] == "0" for c in self.cases
                            if c["caseIndex"] not in (1, 18)))

    def test_changed_object_path_or_bucket_fails_before_token(self):
        altered = {**self.plan, "checks": list(self.plan["checks"])}
        item = altered["checks"][1]
        altered["checks"][1] = {**item, "object": item["object"] + "-different"}
        with self.assertRaisesRegex(Exception, "Pinned object creation path"):
            probe.exact_cases(altered)
        altered["checks"][1] = {**item, "bucket": probe.JOURNAL_BUCKET}
        with self.assertRaisesRegex(Exception, "Pinned object creation path"):
            probe.exact_cases(altered)

    def test_object_creation_session_is_immediately_cancelled(self):
        result = probe.run_one(self.allowed, "runtime-fixture", self.allowed_request(self.allowed))
        self.assertTrue(result["matches"])
        self.assertTrue(result["sessionCancelled"])
        self.assertEqual([x[0] for x in self.calls], ["POST", "DELETE"])
        self.assertEqual(self.calls[0][2]["body"], b"{}")
        self.assertEqual(self.calls[0][2]["headers"]["Content-Length"], "2")
        self.assertEqual(self.calls[1][2]["headers"]["Content-Length"], "0")
        self.assertIn("ifGenerationMatch=1796885104160993", self.calls[0][1])
        self.assertNotIn("SESSION_SECRET_DO_NOT_LOG", json.dumps(result))

    def test_forbidden_object_must_return_403_without_session(self):
        def forbidden(method, path, **kwargs):
            self.calls.append(method)
            return 403, None
        result = probe.run_one(self.denied, "runtime-fixture", forbidden)
        self.assertTrue(result["matches"])
        self.assertEqual(self.calls, ["POST"])
        self.assertEqual(result["observed"], "DENIED_403")

    def test_unexpected_forbidden_allow_must_cancel_then_block(self):
        with self.assertRaisesRegex(probe.ProbeBlocked,
                                    "CREATE_CASE_10_FORBIDDEN_SESSION_CREATED_AND_CANCELLED"):
            probe.run_one(self.denied, "runtime-fixture", self.allowed_request(self.denied))
        self.assertEqual([x[0] for x in self.calls], ["POST", "DELETE"])

    def test_missing_cancel_refuses_permission_proof(self):
        def fail_cancel(method, path, **kwargs):
            if method == "POST":
                return 200, self.location(self.allowed)
            return 403, None
        with self.assertRaisesRegex(probe.ProbeBlocked, "CREATE_CASE_01_CANCEL_HTTP_403_UNCONFIRMED"):
            probe.run_one(self.allowed, "runtime-fixture", fail_cancel)

    def test_400_404_412_not_misread_as_forbidden(self):
        for code in (400, 404, 405, 412, 429, 500):
            with self.subTest(code=code), self.assertRaisesRegex(probe.ProbeBlocked,
                                                                 "CREATE_CASE_10_HTTP_"):
                probe.run_one(self.denied, "fixture", lambda *a, **k:(code, None))

    def test_session_url_must_match_gcs_host_and_bucket(self):
        valid = self.location(self.allowed)
        self.assertIn("upload_id", probe.cancel_path(valid, self.allowed["bucket"], self.allowed["object"]))
        for url in (None, "", "http://storage.googleapis.com/upload/storage/v1/b/"
                    + self.allowed["bucket"] + "/o?upload_id=abc",
                    "https://attacker.example/upload/storage/v1/b/"
                    + self.allowed["bucket"] + "/o?upload_id=abc",
                    valid.replace(self.allowed["bucket"], "different-bucket"),
                    valid.replace("upload_id=", "invalid=")):
            with self.subTest(url=url), self.assertRaises(probe.ProbeBlocked):
                probe.cancel_path(url, self.allowed["bucket"], self.allowed["object"])

    def test_session_must_match_exact_object_and_unique_upload_id(self):
        valid = self.location(self.allowed)
        encoded_name = quote(self.allowed["object"], safe="")
        for url in (
            valid.replace("name=" + encoded_name, "name=wrong-object"),
            valid + "&name=other",
            valid + "&upload_id=ANOTHER",
            valid.replace("uploadType=resumable", "uploadType=media"),
            valid.replace("upload_id=SESSION_SECRET_DO_NOT_LOG", "upload_id="),
        ):
            with self.subTest(url=url), self.assertRaises(probe.ProbeBlocked):
                probe.cancel_path(url, self.allowed["bucket"], self.allowed["object"])

    def test_403_with_session_location_is_not_accepted_as_denial(self):
        with self.assertRaisesRegex(probe.ProbeBlocked,
                                    "CREATE_CASE_10_DENIAL_WITH_SESSION_LOCATION"):
            probe.run_one(self.denied, "runtime-fixture",
                          lambda *a, **k: (403, self.location(self.denied)))

    def test_full_12_case_matrix_only_POST_and_cancel_DELETE(self):
        def request(method, path, **kwargs):
            self.calls.append((method, path, kwargs))
            if method == "DELETE":
                return 499, None
            self.assertEqual(method, "POST")
            from urllib.parse import parse_qs, urlsplit
            name = parse_qs(urlsplit(path).query)["name"][0]
            case = next(c for c in self.cases if c["object"] == name)
            if case["expected"] == "CAN_ACCESS":
                return 200, self.location(case)
            return 403, None
        receipt = probe.evaluate(identity_and_token=lambda: (probe.PRINCIPAL, "runtime-fixture"),
                                 request=request,
                                 read_check=lambda case, token: {"matches":True,
                                                                  "observed":case["expected"]},
                                 state_generation_check=lambda token: True)
        self.assertEqual(receipt["createChecksPassed"], 12)
        self.assertEqual(receipt["positiveCreate"], 4)
        self.assertEqual(receipt["negativeCreate"], 8)
        self.assertEqual(receipt["providerReadChecksPassed"], 12)
        self.assertFalse(receipt["dataUploadPerformed"])
        self.assertFalse(receipt["missionExecutionAuthorized"])
        self.assertFalse(receipt["mb03Certified"])
        self.assertFalse(receipt["effectiveObjectWriteVerified"])
        self.assertTrue(receipt["independentReceiptAcceptanceRequired"])
        self.assertEqual(sum(x[0] == "POST" for x in self.calls), 12)
        self.assertEqual(sum(x[0] == "DELETE" for x in self.calls), 4)
        self.assertEqual(set(x[0] for x in self.calls), {"POST", "DELETE"})
        self.assertNotIn("runtime-fixture", json.dumps(receipt))

    def test_live_state_generation_read_matches_exact_object(self):
        name = probe.STATE_ROOT + "genesis-state.json"
        def current(bucket, key, *, token):
            self.assertEqual((bucket, key, token), (probe.BUCKET, name, "runtime-fixture"))
            return {"bucket": bucket, "name": key, "generation": probe.STATE_GENERATION}
        self.assertTrue(probe.assert_state_generation_fresh("runtime-fixture", read_object=current))

    def test_stale_state_generation_blocks_before_session_start(self):
        def stale(bucket, name, *, token):
            return {"bucket": bucket, "name": name, "generation": "1"}
        with self.assertRaisesRegex(probe.ProbeBlocked, "STATE_GENERATION_DRIFT"):
            probe.evaluate(
                identity_and_token=lambda: (probe.PRINCIPAL, "runtime-fixture"),
                request=lambda *a, **k: self.fail("No POST or DELETE on stale generation"),
                read_check=lambda case, token: {"matches": True, "observed": case["expected"]},
                state_generation_check=lambda token: probe.assert_state_generation_fresh(
                    token, read_object=stale))

    def test_unavailable_state_metadata_blocks_before_session_start(self):
        def unavailable(bucket, name, *, token):
            raise OSError("provider unavailable")
        with self.assertRaisesRegex(probe.ProbeBlocked, "STATE_GENERATION_READ_INCONCLUSIVE"):
            probe.evaluate(
                identity_and_token=lambda: (probe.PRINCIPAL, "runtime-fixture"),
                request=lambda *a, **k: self.fail("No POST or DELETE on missing readback"),
                read_check=lambda case, token: {"matches": True, "observed": case["expected"]},
                state_generation_check=lambda token: probe.assert_state_generation_fresh(
                    token, read_object=unavailable))

    def test_failed_noncreate_check_prevents_all_session_calls(self):
        with self.assertRaisesRegex(probe.ProbeBlocked, "READ_CASE_00_MISMATCH"):
            probe.evaluate(identity_and_token=lambda:(probe.PRINCIPAL,"runtime-fixture"),
                           request=lambda *a, **k:self.fail("No POST or DELETE permitted"),
                           read_check=lambda case, token:{"matches":False})

    def test_inconclusive_noncreate_check_has_exact_case_diagnostic(self):
        def fail(case, token):
            raise RuntimeError("secretvalue")
        with self.assertRaisesRegex(probe.ProbeBlocked, "READ_CASE_00_INCONCLUSIVE"):
            probe.evaluate(identity_and_token=lambda:(probe.PRINCIPAL,"runtime-fixture"),
                           request=lambda *a, **k:self.fail("No POST or DELETE permitted"),
                           read_check=fail)

    def test_wrong_runtime_identity_stops_before_session(self):
        with self.assertRaisesRegex(probe.ProbeBlocked, "WRONG_RUNTIME_IDENTITY"):
            probe.evaluate(identity_and_token=lambda: ("wrong@invalid", "private"),
                           request=lambda *a, **k: self.fail("No request allowed"))

    def test_default_command_is_nonexecuting(self):
        with patch.object(sys, "argv", ["proof","--attempt-nonce",ATTEMPT,
                                      "--neighbor-attempt-nonce",NEIGHBOR]), \
             patch.object(probe, "runtime_identity_and_token",
                          side_effect=AssertionError("No metadata allowed")), \
             patch("builtins.print") as printed:
            self.assertEqual(probe.main(), 0)
            self.assertEqual(json.loads(printed.call_args.args[0])["status"],
                             "MB03_REVIEW_ONLY_NO_PROVIDER_CALLS")

    def test_wrong_attempt_blocks_before_provider(self):
        with patch.object(sys,"argv",["proof","--attempt-nonce",NEIGHBOR,
                                     "--neighbor-attempt-nonce",ATTEMPT,"--execute"]),\
             patch.object(probe,"runtime_identity_and_token",
                          side_effect=AssertionError("Wrong attempt must not get token")), \
             patch("builtins.print") as printed:
            self.assertEqual(probe.main(),1)
            self.assertIn("ATTEMPT_OR_NEIGHBOR_MISMATCH",printed.call_args.args[0])

    def test_exception_text_never_leaks_token_or_session(self):
        with patch.object(sys,"argv",["proof","--attempt-nonce",ATTEMPT,
                                     "--neighbor-attempt-nonce",NEIGHBOR,"--execute"]), \
             patch.object(probe,"evaluate",
                          side_effect=OSError("SECRET_ACCESS_TOKEN_AND_SESSION_URL")), \
             patch("builtins.print") as printed:
            self.assertEqual(probe.main(), 1)
            output=printed.call_args.args[0]
            self.assertNotIn("SECRET_ACCESS_TOKEN",output)
            self.assertIn("BLOCKED",output)


if __name__=="__main__":
    unittest.main()
