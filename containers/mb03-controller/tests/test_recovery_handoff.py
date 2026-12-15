import copy
import hashlib
import json
import sys
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import recovery_handoff as h
import recovery_custodian as custodian
import writer_handoff as handoff

START = 1796047200
DEPLOYED_SPEC_HASH = h.SPEC_HASH
BOUND = h.binding("123", "a" * 40, "9")
def utc(t):
    return h.datetime.fromtimestamp(t, h.timezone.utc).isoformat()

def confirmation(**updates):
    fields = {**BOUND, "nonce": "9ab94732-bb86-42d5-9b13-8d04d5c37968",
              "issuedAt": utc(START), "expiresAt": utc(START + 900), "grantExpiresAt": utc(START + 3600), **updates}
    return {"user": {"id": h.OWNER_ID}, "created_at": utc(START), "updated_at": utc(START),
            "body": h.PREFIX + json.dumps(fields)}

class RecoveryTests(unittest.TestCase):
    def test_custodian_fingerprints_exactly_one_public_key(self):
        public = (custodian.ROOT / "docs/reviews/mb03-staging-signer-rotation-20261130/public.pem").read_bytes()
        fingerprint = "44f5ac7bb1e41e9f979ca0733a3eae1b73bf4745151f1071c7dfda630da0e99a"
        self.assertEqual(custodian.public_key_fingerprint(public), fingerprint)
        self.assertEqual(custodian.public_key_fingerprint(public.replace(b"\n", b"\r\n")), fingerprint)
        for extra in (public, b"-----BEGIN PRIVATE KEY-----\nfixture\n-----END PRIVATE KEY-----"):
            with self.assertRaisesRegex(handoff.HandoffError, "public key only"):
                custodian.public_key_fingerprint(public + extra)

    def setUp(self):
        p = h.promotion
        self.v1 = {"metadata": {"name": p["JOB"], "uid": p["UID"], "generation": 38, "resourceVersion": "r", "namespace": "211508256780"},
                   "spec": {"fixture": 1}, "status": {"observedGeneration": 38, "executionCount": 31,
                   "latestCreatedExecution": {"name": h.LAST_SIGNED, "completionStatus": "EXECUTION_FAILED"},
                   "conditions": [{"type": "Ready", "status": "True"}]}}
        self.v2 = {"uid": p["UID"], "generation": 38, "observedGeneration": 38, "etag": "reviewed",
                   "latestCreatedExecution": {"name": h.LAST_SIGNED}, "executionCount": 31,
                   "terminalCondition": {"state": "CONDITION_SUCCEEDED"},
                   "template": {"template": {"containers": [{"image": h.IMAGE, "args": ["--recover-plan-ready"],
                                                             "env": [], "name": "controller"}]}}}
        digest = hashlib.sha256(b'{"fixture":1}').hexdigest()
        self.addCleanup(patch.stopall)
        patch.object(h, "SPEC_HASH", digest).start()
        self.posts = []
        self.execution = h.JOB[4:] + "/executions/" + p["JOB"] + "-fresh"
        self.api = Mock(return_value=[confirmation()])

    def cloud(self, method, path, body=None):
        if method == "GET":
            return copy.deepcopy({h.promotion["ENDPOINT"]: self.v1, h.JOB: self.v2}[path])
        self.assertEqual((method, path), ("POST", h.JOB + ":run"))
        self.posts.append(body)
        return {"metadata": {"name": self.execution}}

    def submit(self):
        return h.submit(BOUND, START, self.cloud, self.api, lambda: START, self.fail)

    def test_rollout_and_recovery_use_the_published_linux_image(self):
        root = h.HERE.parents[1]
        index = (root / "infra/mb03/hosted-lease-controller.index.json").read_bytes()
        self.assertEqual(h.IMAGE, h.CONTROLLER + hashlib.sha256(index).hexdigest())
        linux, = [item for item in json.loads(index)["manifests"]
                  if item["platform"] == {"os": "linux", "architecture": "amd64"}]
        self.assertEqual(h.AMD64_IMAGE, h.IMAGE.split("@")[0] + "@" + linux["digest"])
        workflow = (root / ".github/workflows/mb03-deploy-signed-controller.yml").read_text()
        self.assertIn("inputs.recovery_manifest_sha256 == '" + h.promotion["PACKAGE_MANIFEST_SHA"] + "'", workflow)

    def test_retired_or_implicit_writer_never_reaches_cloud(self):
        for version in ("7", "8", "latest", "07", "", None, "7;anything"):
            with self.subTest(version=version), self.assertRaises(handoff.HandoffError):
                h.binding("123", "a" * 40, version)

    def test_future_number_is_bound_through_ticket_override_and_task(self):
        bound = h.binding("123", "a" * 40, "10")
        with self.assertRaises(handoff.HandoffError):
            h.submit(bound, START, self.cloud, self.api, lambda: START, self.fail)
        self.assertEqual(self.posts, [])
        self.api.return_value = [confirmation(version="10")]
        h.submit(bound, START, self.cloud, self.api, lambda: START, self.fail)
        container, = self.posts[0]["overrides"]["containerOverrides"]
        container.update(image=h.AMD64_IMAGE, args=["--recover-plan-ready"])
        task = {"containers": [container], "maxRetries": 0}
        h.verify_executed_refs(task, "10")
        with self.assertRaises(handoff.HandoffError):
            h.verify_executed_refs(task, "9")

    def test_exactly_one_paired_override_and_no_inline_values(self):
        self.assertEqual(self.submit(), self.execution)
        self.assertEqual(len(self.posts), 1)
        self.assertEqual(self.posts[0], {"etag":"reviewed", "overrides":{"containerOverrides":[{
            "name":"controller", "env":[
                {"name":"PBOS_GITHUB_APP_WRITER_GRANT_JSON", "valueSource":{"secretKeyRef":{
                    "secret":"mb03-staging-writer-grant","version":"9"}}},
                {"name":"PBOS_RECOVERY_APPROVAL_JSON","valueSource":{"secretKeyRef":{
                    "secret":h.APPROVAL, "version":"3"}}}]}]}})
        self.assertEqual(self.api.call_count, 2)

    def test_lost_response_after_submission_never_retransmits(self):
        def lose(method, path, body=None):
            result = self.cloud(method, path, body)
            if method == "POST":
                raise TimeoutError("lost response")
            return result
        with self.assertRaises(TimeoutError):
            h.submit(BOUND, START, lose, self.api, lambda: START, self.fail)
        self.assertEqual(len(self.posts), 1)

    def test_invalid_window_binding_and_conflicting_acks(self):
        for changes in ({"expiresAt": utc(START + 659)}, {"expiresAt": utc(START + 901)},
                        {"issuedAt": utc(START + 1)}, {"grantExpiresAt": utc(START + 899)},
                        {"scopeDigest": "wrong"}, {"approvalVersion": "latest"}, {"attempt": 2}):
            self.api.return_value = [confirmation(**changes)]
            with self.subTest(changes=changes), self.assertRaises(handoff.HandoffError):
                self.submit()
        self.api.return_value = [confirmation(), confirmation()]
        with self.assertRaises(handoff.HandoffError):
            self.submit()
        self.assertEqual(self.posts, [])

    def test_missing_or_withdrawn_authorization_fails_before_post(self):
        for c in (dict(confirmation(), user={"id": 0}), confirmation(run="124")):
            self.assertIsNone(h.live_ticket(BOUND, START, START, Mock(return_value=[c])))
        self.api.side_effect = [[confirmation()], []]
        with self.assertRaises(handoff.HandoffError):
            self.submit()
        with self.assertRaises(ValueError):
            h.submit(BOUND, START, self.cloud, Mock(return_value=[]), lambda: START+901, self.fail)
        self.assertEqual(self.posts, [])

    def test_live_spec_history_and_generation_drift_block_before_post(self):
        for target, changes in ((self.v1["metadata"], {"generation": 35}), (self.v2, {"generation": 35}), (self.v2, {"executionCount":29}),
                                (self.v1, {"spec":{"fixture":2}}), (self.v2, {"reconciling":True})):
            with self.subTest(changes=changes), patch.dict(target, changes), self.assertRaises(ValueError):
                self.submit()
        self.assertEqual(self.posts, [])

    def test_retired_image_blocks_before_post(self):
        container, = self.v2["template"]["template"]["containers"]
        with patch.dict(container, image=h.promotion["IMAGE"]), self.assertRaises(ValueError):
            self.submit()
        self.assertEqual(self.posts, [])

    def test_execution_readback_requires_both_exact_secret_references(self):
        c, = h.baseline(self.cloud, "9")["overrides"]["containerOverrides"]
        c["args"] = ["--recover-plan-ready"]
        task = {"containers":[c], "maxRetries":0}
        for image in (h.IMAGE, h.AMD64_IMAGE):
            c["image"] = image
            h.verify_executed_refs(task, "9")
        c["image"] = h.promotion["IMAGE"]
        with self.assertRaises(handoff.HandoffError):
            h.verify_executed_refs(task, "9")
        c["image"] = h.AMD64_IMAGE
        c["env"].pop()
        with self.assertRaises(handoff.HandoffError):
            h.verify_executed_refs(task, "9")

    def test_failed_task_reports_exact_controller_rejection_and_secondary_failure(self):
        primary = "Sandbox provisioning rejected: EXPIRY_AFTER_DEADLINE"
        secondary = " Remote worker cleanup also failed; reconcile the existing attempt."
        failed = {"name": self.execution, "taskCount": 1, "failedCount": 1}
        read = Mock(return_value=failed)
        with patch.object(h.subprocess, "check_output", return_value=primary + secondary) as logs:
            with self.assertRaises(handoff.HandoffError) as error:
                h.observe(self.execution, read, "11", self.fail)
        self.assertIn(primary + secondary, str(error.exception))
        self.assertIn(self.execution.rsplit("/", 1)[-1], logs.call_args.args[0][3])
        read.assert_called_once_with("GET", "/v2/" + self.execution)

    def test_missing_log_access_or_untrusted_text_returns_only_the_execution_link(self):
        execution = self.execution.rsplit("/", 1)[-1]
        for result in (Mock(return_value="untrusted private detail"), Mock(side_effect=OSError())):
            with self.subTest(result=result), patch.object(h.subprocess, "check_output", result):
                message = h.failure_detail(execution)
                self.assertNotIn("untrusted private detail", message)
                self.assertIn("/" + execution + "/logs?", message)

    def test_completion_requires_rotated_controller_and_single_new_execution(self):
        overrides = h.baseline(self.cloud, "9")["overrides"]["containerOverrides"]
        container, = overrides
        container.update(args=["--recover-plan-ready"], image=h.AMD64_IMAGE)
        completed = {"name": self.execution, "taskCount": 1, "succeededCount": 1, "completionTime": utc(START),
                     "template": {"containers": overrides, "maxRetries": 0}}
        current = dict(self.v2, latestCreatedExecution={"name": self.execution}, executionCount=32)
        h.observe(self.execution, Mock(side_effect=[completed, current]), "9", self.fail)
        for change in ({"generation": 35}, {"observedGeneration": 35}, {"executionCount": 31}):
            with self.subTest(change=change), self.assertRaises(handoff.HandoffError):
                h.observe(self.execution, Mock(side_effect=[completed, dict(current, **change)]), "9", self.fail)

    def test_custodian_waits_for_protected_run_and_verified_writer_before_signing(self):
        custody = custodian.RecoveryCustody("unused","unused")
        gate = Mock(side_effect=[False, False, True, False])
        wait = custodian.writer.wait_for_approval
        with patch.object(custodian.writer, "wait_for_approval", side_effect=lambda b, check: wait(b, check, lambda _: None)), \
             patch.object(custody,"preflight"), patch.object(custody,"approved", side_effect=gate), \
             patch.object(custodian.writer,"gh_json",return_value={"id": h.OWNER_ID}), \
             patch.object(custodian.writer,"disabled_predecessors"), patch.object(custodian.writer.time,"sleep"), \
             patch.object(custodian.writer,"command",return_value=b"fixture"), \
             patch.object(custodian.writer,"request",side_effect=lambda *a:(200,a[-1])), \
             patch.object(custody,"confirm") as sign, patch.object(custodian.writer,"app_jwt") as app_key:
            # A protected step disappearing after the wait must still block issuance.
            with self.assertRaisesRegex(handoff.HandoffError, "no longer accepts"):
                custodian.writer.issue_and_watch(BOUND, custody)
            sign.assert_not_called()
            app_key.assert_not_called()

    def test_recovery_uses_independent_review_and_recovery_step_only(self):
        with patch.object(h, "approved_step") as check:
            h.approved(BOUND)
            check.assert_called_once_with(BOUND, job_name=h.NAME + " / writer 9", step=h.WAIT, baseline=h.PRECHECK, window=720, return_deadline=False)
        workflow = (h.HERE.parents[1]/".github/workflows/mb03-playbook-controller-image.yml").read_text()
        job = workflow.split("\n  recover-mission-001:\n")[1].split("\n  publish-staging-image:\n")[0]
        for required in (h.NAME, h.WAIT, h.PRECHECK, "environment: pbos-genesis-staging",
                         "github.run_attempt == '1'", "github.actor_id == '294628948'", "refs/heads/main",
                         DEPLOYED_SPEC_HASH):
            self.assertIn(required, job)

    def test_signer_and_owner_confirm_before_any_approval_is_stored(self):
        import io
        custody = custodian.RecoveryCustody("private-fixture","public-fixture")
        data = json.loads(confirmation()["body"][len(h.PREFIX):])
        payload = {k:data[k] for k in ("nonce","scopeDigest","issuedAt","expiresAt")}
        raw = json.dumps({"pin":{"runId":h.PIN}, "publicationBase":h.BASE, "approval":{"payload":payload,
                          "signatureBase64":"fixture-signature"}}).encode()
        meta = {"name":custodian.RESOURCE+"3","state":"ENABLED"}
        for consent in ("DECLINE", "EXECUTE "+payload["nonce"]):
            custody.stored = None
            response = io.StringIO(consent + "\n")
            with patch.object(custodian, "github_preflight") as target, patch.object(custodian, "require_passing_rehearsal"), patch.object(custody, "preflight"), \
                 patch.object(h, "approved", return_value=START + 720), patch.object(custodian.select, "select",return_value=([1],[],[])), \
                 patch.object(custodian.sys, "stdin", response), patch.object(custodian.time, "time", return_value=START), \
                 patch.object(custodian.writer, "command", return_value=b"fixture"), \
                 patch.object(custodian.subprocess, "check_output", return_value=raw) as signer, \
                 patch.object(custodian.writer, "cloud",side_effect=[[{"name":custodian.RESOURCE+v,"state":"DISABLED"} for v in ("1","2")],{},dict(meta,state="DISABLED")]), \
                 patch.object(custodian.writer, "request", return_value=(200,meta)) as store:
                if consent == "DECLINE":
                    with self.assertRaises(handoff.HandoffError):
                        custody.confirm(BOUND, {"expires_at":data["grantExpiresAt"]}, "fixture")
                    store.assert_not_called()
                else:
                    message = custody.confirm(BOUND, {"expires_at":data["grantExpiresAt"]}, "fixture")
                    self.assertEqual(json.loads(message[len(h.PREFIX):]), data)
                    self.assertNotIn("fixture-signature", message)
                    self.assertEqual(custody.stored, "3")
                    self.assertEqual([c.args[2] for c in store.call_args_list], ["POST", "GET"])
                    custody.cleanup()
                signer.assert_called_once()
                target.assert_called_once_with("fixture")

    def test_preflight_only_requires_clean_source_and_never_enters_issuance(self):
        sha = "a" * 40
        for marker, dirty in ((False, False), (True, False), (False, True)):
            with self.subTest(marker=marker, dirty=dirty), patch.object(custodian.os, "chdir"), \
                 patch.object(custodian.writer, "command", side_effect=[sha.encode(), b" M file" if dirty else b""]), \
                 patch.object(custodian.writer, "verify_version_state"), patch.object(custodian.writer, "preflight_access_token"), \
                 patch.object(custodian.writer, "check_writer_access") as access, \
                 patch.object(custodian.RecoveryCustody, "preflight") as preflight, \
                 patch.object(custodian.os.path, "lexists", return_value=marker), \
                 patch.object(custodian.writer, "issue_and_watch") as issue:
                args = ("--preflight-only", sha, "9", "private-fixture", "public-fixture")
                if marker or dirty:
                    with self.assertRaises(handoff.HandoffError):
                        custodian.main(*args)
                else:
                    custodian.main(*args)
                    access.assert_called_once_with("9")
                    preflight.assert_called_once_with()
                issue.assert_not_called()

    def test_github_base_movement_stops_before_signer(self):
        custody = custodian.RecoveryCustody("unused", "unused")
        with patch.object(custodian.writer, "github", return_value=(200, {"object":{"sha":"other"}})), \
             patch.object(custodian.subprocess, "check_output") as signer, self.assertRaises(handoff.HandoffError):
            custody.confirm(BOUND, {}, "fixture")
        signer.assert_not_called()

    def test_old_execution_id_never_acknowledges_new_submission(self):
        def old(method, path, body=None):
            result = self.cloud(method, path, body)
            if method == "POST":
                return {"metadata":{"name":h.JOB[4:]+"/executions/"+h.LAST_SIGNED}}
            return result
        with self.assertRaises(handoff.HandoffError):
            h.submit(BOUND, START, old, self.api, lambda:START, self.fail)
        self.assertEqual(len(self.posts), 1)

    def test_slow_final_read_cannot_spend_the_dispatch_margin(self):
        now = Mock(side_effect=[START, START, START, START, START+241])
        with self.assertRaisesRegex(handoff.HandoffError, "margin"):
            h.submit(BOUND, START, self.cloud, self.api, now, self.fail)
        self.assertEqual(self.posts, [])

    def test_approval_inventory_requires_exact_disabled_predecessor(self):
        old = {"name": custodian.RESOURCE + "1", "state": "DISABLED"}
        previous = [old, dict(old, name=custodian.RESOURCE + "2")]
        for inventory in ([], [old], [old, old], [old, dict(previous[1], state="ENABLED")],
                          [old, dict(old, name=custodian.writer.RESOURCE + "2")], previous):
            with self.subTest(inventory=inventory), patch.object(custodian.writer, "cloud", return_value=inventory) as query:
                if inventory == previous:
                    custodian.writer.disabled_predecessors(h.APPROVAL_VERSION, h.APPROVAL, custodian.RESOURCE)
                else:
                    with self.assertRaises(handoff.HandoffError):
                        custodian.writer.disabled_predecessors(h.APPROVAL_VERSION, h.APPROVAL, custodian.RESOURCE)
                query.assert_called_once_with(["secrets", "versions", "list", h.APPROVAL])

    def test_package_and_writer_receipts_are_tied_to_distinct_executions(self):
        # Task validators have their own manifest-level tests. Exercise routing, scope and order here.
        common = h.readiness["common"]
        writer = h.readiness["COMPLETED_WRITER"]
        job = {"uid":h.readiness["UID"],"generation":6,"observedGeneration":6,"executionCount":7,
               "latestCreatedExecution":{"name":h.PACKAGE_EXECUTION},"terminalCondition":{"state":"CONDITION_SUCCEEDED"},
               "template":{"taskCount":1,"template":{"source":"current job"}}}
        get = Mock(return_value=job)
        tasks = Mock(side_effect=lambda name, _: {"source":name})
        package_check, writer_check = Mock(), Mock()
        receipt = Mock(side_effect=lambda name, expected: expected)
        with patch.dict(common, verify_task_bindings=package_check), patch.dict(h.readiness, completed_task=tasks, verify_task=writer_check):
            result = h.verified_readiness_receipts(get, receipt)
            get.assert_called_once_with("GET", h.readiness["V2"])
            self.assertEqual([call.args[0] for call in package_check.call_args_list],
                             [{"source":"current job"},{"source":h.PACKAGE_EXECUTION}])
            self.assertEqual(package_check.call_args_list[1].kwargs, {"executed":True})
            self.assertEqual(writer_check.call_args.args[0], {"source":writer})
            self.assertEqual(writer_check.call_args.args[2], "5")
            self.assertEqual(receipt.call_args_list[0].args,(writer,h.readiness["writer_receipt"](writer)))
            self.assertEqual(receipt.call_args_list[1].args,(h.PACKAGE_EXECUTION,common["RECOVERY_RECEIPT"]))
            self.assertEqual(result["packageReceipt"]["runId"],h.PIN)
            for field, value in (("uid","other"),("generation",5),("executionCount",8),
                                 ("latestCreatedExecution",{"name":writer})):
                with self.subTest(field=field), patch.dict(job,{field:value}), self.assertRaises(handoff.HandoffError):
                    h.verified_readiness_receipts(get, receipt)
            self.assertEqual(receipt.call_count,2)
