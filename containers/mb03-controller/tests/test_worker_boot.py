import copy
import json
import sys
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import recovery_handoff as h
import worker_boot as boot
import test_existing_readiness as fixtures


class WorkerBootTest(unittest.TestCase):
    def setUp(self):
        # Start with the same reviewed task as the historical package check, including Cloud Run defaults.
        fixture = fixtures.TestExistingReadiness()
        fixture.setUp()
        self.addCleanup(fixture.doCleanups)
        self.old = fixture.old
        self.r = h.readiness
        self.old["metadata"].update(name=self.r["JOB"], generation=8)
        self.old["status"].update(observedGeneration=8, executionCount=9, conditions=[{"type":"Ready","status":"True"}],
                                  latestCreatedExecution={"name":boot.FAILED_BOOT,"completionStatus":"EXECUTION_FAILED"})
        spec = self.old["spec"] = fixture.manifest["spec"]
        h.promotion["container"](spec)["image"] = ("us-west1-docker.pkg.dev/pbos-genesis-staging/pbos-executor/"
            "mb03-playbook-controller@sha256:1b2808d06e3e44efbcf98fa1de5c361de2e824c65e9873efa4f3141a7eb3952e")
        spec["template"]["spec"]["taskCount"] = 1
        task = spec["template"]["spec"]["template"]["spec"]
        task["timeoutSeconds"] = "600"
        limits = {"limits":{"cpu":"1000m","memory":"512Mi"}}
        task["containers"][0]["resources"] = limits
        self.job = fixture.ready
        self.job.update(generation=9, observedGeneration=9, executionCount=9, latestCreatedExecution={"name":boot.FAILED_BOOT})
        task = self.job["template"]["template"]
        task.update(timeout="600s", executionEnvironment="EXECUTION_ENVIRONMENT_GEN2")
        c, = task["containers"]
        c.update(image=boot.IMAGE, resources=limits)
        for mount in c["volumeMounts"]:
            mount.pop("readOnly", None)
        self.executed = copy.deepcopy(task)
        self.executed["containers"][0].update(image=self.r["common"]["execution_image"](boot.IMAGE, boot.INDEX), args=boot.ARGS)
        self.execution = self.r["JOB"] + "-boot1"
        self.after = dict(self.job, executionCount=10, latestCreatedExecution={"name":self.execution})
        self.calls = []
        self.submitted = False
        self.updated = False
        self.receipt = Mock(side_effect=lambda execution, expected: expected)

    def cloud(self, method, path, body=None):
        self.calls.append((method, path, body))
        if path == self.r["V1"] and method == "GET":
            if not self.updated:
                return self.old
            live = copy.deepcopy(self.old)
            live["metadata"]["generation"] = live["status"]["observedGeneration"] = 9
            h.promotion["container"](live["spec"])["image"] = boot.IMAGE
            return live
        if path == self.r["V1"] + "?dryRun=all":
            return body
        if method == "PUT" and path == self.r["V1"]:
            self.assertEqual(body["metadata"]["resourceVersion"], "rv1")
            self.updated = True
            return {}
        if path.endswith(":testIamPermissions"):
            return body
        if path == self.r["V2"]:
            return self.after if self.submitted else self.job
        if path == self.r["V2"] + ":run":
            self.assertFalse(self.submitted)
            self.assertEqual(body, {"etag":self.job["etag"],"overrides":{"containerOverrides":[{"args":boot.ARGS}]}})
            self.submitted = True
            return {"metadata":{"name":self.r["V2"][4:] + "/executions/" + self.execution}}
        self.fail((method, path))

    def test_bound_single_update_and_override_preserve_key_and_run_history(self):
        with patch.object(h, "historical_readiness_receipts") as prior, patch.dict(self.r, completed_task=Mock(return_value=self.executed)):
            result = boot.run_once(h, self.cloud, self.receipt, self.fail)
        prior.assert_called_once()
        self.assertEqual(result["execution"], self.execution)
        self.assertEqual(result["teardown"], "stopped")
        self.assertIs(result["missionExecuted"], False)
        self.assertTrue(self.submitted)

    def test_drift_unreadable_history_and_ambiguous_start_fail_closed(self):
        self.old["spec"]["template"]["spec"]["taskCount"] = 2
        with self.assertRaisesRegex(ValueError, "spec changed"):
            boot.run_once(h, self.cloud, self.receipt, self.fail)
        self.assertFalse(self.updated)
        self.old["spec"]["template"]["spec"]["taskCount"] = 1
        with patch.object(h, "historical_readiness_receipts", side_effect=ValueError("old receipt missing")), self.assertRaisesRegex(ValueError,"old receipt"):
            boot.run_once(h, self.cloud, self.receipt, self.fail)
        self.assertFalse(self.updated)

        def lost(method, path, body=None):
            result = self.cloud(method, path, body)
            if path.endswith(":run"):
                raise TimeoutError("simulated lost response")
            return result
        with patch.object(h, "historical_readiness_receipts"), self.assertRaises(TimeoutError):
            boot.run_once(h, lost, self.receipt, self.fail)
        self.assertEqual(len([call for call in self.calls if call[1].endswith(":run")]), 1)

    def test_successor_rejects_task_overrides_drift_and_history_reuse(self):
        for field, value in (("args", ["--verify-bindings"]), ("image", "other"), ("env", [])):
            task = copy.deepcopy(self.executed)
            task["containers"][0][field] = value
            with self.subTest(field=field), patch.dict(self.r, completed_task=Mock(return_value=task)), self.assertRaises(ValueError):
                boot.verify_successor(self.after, self.r, self.cloud, self.receipt)
        for job in (dict(self.after, generation=8), dict(self.after, executionCount=9),
                    dict(self.after, latestCreatedExecution={"name":boot.FAILED_BOOT})):
            with self.assertRaises(ValueError):
                boot.verify_successor(job, self.r, self.cloud, self.receipt)
        self.receipt.assert_not_called()

    def test_only_reconciled_failed_boot_can_precede_update(self):
        for changes in ({"executionCount": 8}, {"executionCount": 10}, {"observedGeneration": 7},
                        {"latestCreatedExecution": {"name": boot.FAILED_BOOT, "completionStatus": "EXECUTION_SUCCEEDED"}},
                        {"latestCreatedExecution": {"name": "another-execution", "completionStatus": "EXECUTION_FAILED"}}):
            with self.subTest(changes=changes), patch.dict(self.old["status"], changes), self.assertRaisesRegex(ValueError, "baseline moved"):
                boot.run_once(h, self.cloud, self.receipt, self.fail)
        self.assertTrue(all(method == "GET" for method, _, _ in self.calls))

    def test_failed_boot_is_never_accepted_for_mission_recovery(self):
        failed = dict(self.job, generation=8, observedGeneration=8, executionCount=9,
                      latestCreatedExecution={"name": boot.FAILED_BOOT})
        with self.assertRaisesRegex(ValueError, "verification history changed"):
            h.verified_readiness_receipts(lambda *_: failed, self.receipt)
        self.receipt.assert_not_called()

    def test_historical_receipts_still_required_after_boot(self):
        with patch.dict(self.r, completed_task=Mock(side_effect=[self.executed, ValueError("package task absent")])), self.assertRaisesRegex(ValueError, "package task"):
            h.verified_readiness_receipts(lambda *_: self.after, self.receipt)

    def test_successful_transition_keeps_all_three_receipts_bound_to_their_own_executions(self):
        common = self.r["common"]
        with patch.dict(self.r, completed_task=Mock(side_effect=[self.executed, {}, {}]), verify_task=Mock()), \
             patch.dict(common, verify_task_bindings=Mock()):
            result = h.verified_readiness_receipts(lambda *_: self.after, self.receipt)
        self.assertEqual([c.args[0] for c in self.receipt.call_args_list],
                         [self.execution, self.r["COMPLETED_WRITER"], h.PACKAGE_EXECUTION])
        self.assertEqual(result["workerBootReceipt"]["execution"], self.execution)
        self.assertEqual(result["packageReceipt"], common["RECOVERY_RECEIPT"])
        self.assertEqual(result["priorWriterReceipt"], self.r["writer_receipt"](self.r["COMPLETED_WRITER"]))

    def test_receipt_requires_sandbox_identity_without_exposing_extra_fields(self):
        common = self.r["common"]
        fields = {"status":"WORKER_IMAGE_BOOT_VERIFIED","execution":self.execution,"teardown":"stopped"}
        record = dict(fields, sandboxName="pbos-readiness-6ce074d6-b49d-4d25-bcfb-ce13864556bf",
                      sessionId="sbx_test1", untrusted="ignored")
        for session in ("sbx_test1", None):
            with patch.object(common["subprocess"], "check_output", return_value=json.dumps([{"jsonPayload":dict(record,sessionId=session)}])):
                if session:
                    result = common["read_receipt"](self.execution, fields)
                    self.assertEqual(result["sessionId"], session)
                    self.assertNotIn("untrusted", result)
                else:
                    with self.assertRaisesRegex(ValueError, "resource identity"):
                        common["read_receipt"](self.execution, fields)
