import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import writer_custodian as local
import writer_handoff as h

TIME = "2026-11-30T14:06:43Z"
EXPIRY = "2026-11-30T15:06:43Z"
NOW = h.timestamp(TIME)
BOUND = h.binding("12345", "a" * 40, "5")
ENV = {"GITHUB_RUN_ID": BOUND["run"], "GITHUB_RUN_ATTEMPT": "1", "GITHUB_SHA": BOUND["sha"],
       "WRITER_BASELINE_TIME": str(int(NOW))}


def comment(**change):
    body = {**BOUND, "expiresAt": EXPIRY, **change}
    return {"user": {"id": h.OWNER_ID}, "created_at": TIME, "updated_at": TIME,
            "body": h.PREFIX + json.dumps(body)}


class WriterHandoffTests(unittest.TestCase):
    def setUp(self):
        self.run = {"id": 12345, "run_attempt": 1, "head_sha": BOUND["sha"], "repository": {"full_name": h.REPO},
                    "head_branch": "main", "path": h.WORKFLOW, "event": "workflow_dispatch",
                    "actor": {"id": h.OWNER_ID}, "status": "in_progress"}
        self.job = {"name": "Writer readiness check only 5", "status": "in_progress", "steps": [
            {"name": "Verify interrupted readiness baseline", "conclusion": "success"},
            {"name": h.STEP, "status": "in_progress", "started_at": TIME}]}
        self.approval = {"user": {"login": "PlaybookNoReply"}, "state": "approved",
                         "environments": [{"name": "pbos-genesis-staging"}]}

    def approved(self, reviews=None, now=NOW):
        responses = [self.run, {"jobs": [self.job]}, [self.approval] if reviews is None else reviews]
        return h.approved_step(BOUND, Mock(side_effect=responses), lambda: now)

    def test_local_inventory_reads_once_with_separate_deadline(self):
        for secret, label in ((local.SECRET, "Writer"), ("mb03-mission-001-recovery-approval", "Approval")):
            args = ["secrets", "versions", "list", secret]
            with self.subTest(secret=secret), patch.object(local, "command", return_value=b"[]") as call:
                self.assertEqual(local.cloud(args), [])
                self.assertEqual(call.call_args.kwargs, {"timeout": 90})
                for failure in (subprocess.TimeoutExpired("sensitive fixture", 90),
                                subprocess.CalledProcessError(1, "sensitive fixture")):
                    call.reset_mock()
                    call.side_effect = failure
                    with self.assertRaisesRegex(h.HandoffError, label + " secret version inventory") as raised:
                        local.cloud(args)
                    self.assertNotIn("sensitive fixture", str(raised.exception))
                    call.assert_called_once()
            for output in (b"", b"null", b"{}", b"invalid"):
                with patch.object(local, "command", return_value=output), self.assertRaises(h.HandoffError):
                    local.cloud(args)

    def test_authentication_timeout_is_reported_without_secret_values_or_retry(self):
        with patch.object(local, "command", side_effect=subprocess.TimeoutExpired("secret fixture", 90)) as call:
            with self.assertRaisesRegex(h.HandoffError, "^Local staging authentication timed out after 90 seconds$"):
                local.preflight_access_token()
            call.assert_called_once_with(["gcloud", "auth", "print-access-token"], timeout=90)

    def test_secret_mutation_keeps_existing_timeout_and_single_attempt(self):
        with patch.object(subprocess, "check_output", side_effect=subprocess.TimeoutExpired("fixture", 30)) as call:
            with self.assertRaises(subprocess.TimeoutExpired):
                local.cloud(["secrets", "versions", "disable", "6", "--secret=" + local.SECRET])
            self.assertEqual(call.call_args.kwargs["timeout"], 30)
            call.assert_called_once()

    def test_requires_matching_run_review_and_successful_preflight(self):
        self.assertTrue(self.approved())
        for key, bad in (("head_sha", "b"*40), ("run_attempt", 2), ("status", "completed"), ("head_branch", "dev")):
            with patch.dict(self.run, {key: bad}), self.assertRaises(h.HandoffError):
                self.approved()
        for reviews in ([], [dict(self.approval, user={"login": "sgwalton87"})],
                        [dict(self.approval, environments=[{"name": "other"}])]):
            with self.assertRaises(h.HandoffError):
                self.approved(reviews)
        with patch.dict(self.job["steps"][0], conclusion="failure"), self.assertRaises(h.HandoffError):
            self.approved()
        with self.assertRaises(h.HandoffError):
            self.approved(now=NOW+240)

    def test_four_hour_approval_delay_never_opens_key_or_issues_token(self):
        checks = iter((False, False, True))
        hours = []
        key = Mock(side_effect=RuntimeError("end of fixture"))
        poll = local.wait_for_approval
        def simulate_wait(bound):
            def advance(_):
                hours.append(2)
                key.assert_not_called()
            poll(bound, lambda _: next(checks), advance)
        with patch.object(local, "gh_json", return_value={"id":h.OWNER_ID}), patch.object(local, "command", return_value=b"test"), \
             patch.object(local, "request", side_effect=lambda *args: (200,args[-1])), patch.object(local, "disabled_predecessors"), \
             patch.object(local, "wait_for_approval", side_effect=simulate_wait), patch.object(local,"approved_step",return_value=True), \
             patch.object(local,"app_jwt",key), patch.object(local,"github") as github:
            with self.assertRaisesRegex(RuntimeError,"end of fixture"):
                local.issue_and_watch(BOUND)
            github.assert_not_called()
        self.assertEqual(hours, [2, 2])
        key.assert_called_once()

    def test_only_fresh_immutable_run_specific_custodian_confirmation_counts(self):
        self.assertEqual(h.grant_expiry([comment()], BOUND, NOW, NOW), h.timestamp(EXPIRY))
        for c in (comment(sha="other"), comment(version="4"), comment(attempt=2), comment(manifest="wrong"),
                  comment(expiresAt=TIME), dict(comment(), updated_at=EXPIRY)):
            with self.assertRaises(h.HandoffError):
                h.grant_expiry([c], BOUND, NOW, NOW)
        for c in (comment(run="other"), dict(comment(), user={"id":1})):
            self.assertIsNone(h.grant_expiry([c], BOUND, NOW, NOW))
        with self.assertRaises(h.HandoffError):
            h.grant_expiry([comment(), comment()], BOUND, NOW, NOW)

    @patch.dict(os.environ, ENV)
    def test_timeout_and_disappearing_confirmation_fail_before_execution(self):
        with self.assertRaisesRegex(ValueError, "timed out"):
            h.wait_for_grant("5", Mock(return_value=[]), Mock(side_effect=[NOW,NOW,NOW,NOW+301]), lambda _:None)
        confirm = h.wait_for_grant("5", Mock(side_effect=[[comment()], []]), lambda:NOW, lambda _:None)
        with self.assertRaisesRegex(ValueError,"unavailable"):
            confirm()

    def test_ambiguous_disable_is_read_back_without_a_second_write(self):
        name = local.RESOURCE + "7"
        for metadata in ({"name": name, "state": "DISABLED"}, {"name": name, "state": "ENABLED"},
                         {"name": local.RESOURCE + "6", "state": "DISABLED"}):
            with patch.object(local, "cloud", side_effect=[subprocess.TimeoutExpired("fixture", 30), metadata]) as api:
                if metadata == {"name": name, "state": "DISABLED"}:
                    local.disable_verified(local.SECRET, "7", local.RESOURCE)
                else:
                    with self.assertRaises(h.HandoffError):
                        local.disable_verified(local.SECRET, "7", local.RESOURCE)
                self.assertEqual([c.args[0][2] for c in api.call_args_list], ["disable", "describe"])

    def test_scope_mismatch_revokes_before_storage_and_marker_prevents_second_mint(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(local, "KEY", Path(folder)/"fake.pem"), \
             patch.object(local,"gh_json",return_value={"id":h.OWNER_ID}), patch.object(local,"command",return_value=b"test"), \
             patch.object(local,"request",side_effect=lambda *args:(200,args[-1])) as cloud_request, \
             patch.object(local,"disabled_predecessors"), patch.object(local,"approved_step",return_value=True), \
             patch.object(local,"wait_for_approval"), patch.object(local,"app_jwt",return_value="fixture"), \
             patch.object(local,"github",side_effect=[(201,{"token":"fixture","expires_at":EXPIRY,"permissions":{}}),(204,{})]) as github:
            with self.assertRaises(h.HandoffError):
                local.issue_and_watch(BOUND)
            with self.assertRaises(FileExistsError):
                local.issue_and_watch(BOUND)
            self.assertEqual([c.args[0] for c in github.call_args_list],["POST","DELETE"])
            self.assertTrue(all(c.args[1].endswith(":testIamPermissions") for c in cloud_request.call_args_list))

    def test_issuer_cleanup_after_success_failure_or_inconclusive_readback(self):
        listing = [{"id": local.REPO_ID, "full_name": local.PLATFORM}]
        grant = {"token": "offline-fixture", "permissions": local.PERMISSIONS, "repositories": listing,
                 "expires_at": EXPIRY}
        metadata = {"name": local.RESOURCE + "5", "state": "ENABLED"}
        for outcome in ("success", "failure", "inconclusive", "lost acknowledgement", "metadata timeout"):
            status_reads = []
            def api(endpoint, *, body=None):
                if endpoint == "user":
                    return {"id": h.OWNER_ID}
                if endpoint == h.ISSUE:
                    self.assertNotIn("offline-fixture", body["body"])
                    if outcome == "lost acknowledgement":
                        raise subprocess.TimeoutExpired("fixture", 1)
                    return {**body, "user":{"id": h.OWNER_ID}}
                status_reads.append(endpoint)
                if outcome == "lost acknowledgement" and len(status_reads) == 1:
                    raise subprocess.TimeoutExpired("temporary read failure", 1)
                return {"head_sha": BOUND["sha"], "run_attempt": 1, "status": "completed",
                        "conclusion": "failure" if outcome == "failure" else "success"}

            def secret_api(host, path, method, bearer, body=None):
                if method == "GET":
                    self.assertEqual(path, "/v1/" + metadata["name"])
                    if outcome == "metadata timeout":
                        raise TimeoutError("private-fixture")
                    return 200, metadata
                if path.endswith(":addVersion"):
                    return 200, metadata
                return 200, body
            with self.subTest(outcome=outcome), tempfile.TemporaryDirectory() as folder, \
                 patch.object(local,"KEY",Path(folder)/"fake.pem"), patch.object(local,"gh_json",side_effect=api), \
                 patch.object(local,"command",return_value=b"fixture"), patch.object(local,"time") as clock, \
                 patch.object(local,"disabled_predecessors"), patch.object(local,"approved_step",return_value=True), \
                 patch.object(local,"wait_for_approval"), patch.object(local,"app_jwt",return_value="fixture"), \
                 patch.object(local,"request",side_effect=secret_api), \
                 patch.object(local,"cloud",side_effect=[{},dict(metadata,state="DISABLED")]) as cloud, \
                 patch.object(local,"github",side_effect=[(201,grant),(200,{"total_count":1,"repositories":listing}),(204,{})]) as github, \
                 patch.object(local,"verify_receipt",side_effect=ValueError("missing receipt") if outcome=="inconclusive" else None) as receipt:
                clock.time.return_value = NOW
                clock.monotonic.return_value = 0
                if outcome in ("success", "lost acknowledgement"):
                    local.issue_and_watch(BOUND)
                    receipt.assert_called_once_with("5")
                else:
                    with self.assertRaises(ValueError):
                        local.issue_and_watch(BOUND)
                if outcome == "metadata timeout":
                    self.assertEqual(status_reads, [])
                    receipt.assert_not_called()
                self.assertEqual([c.args[0] for c in github.call_args_list], ["POST","GET","DELETE"])
                self.assertEqual([c.args[0][2] for c in cloud.call_args_list], ["disable","describe"])
