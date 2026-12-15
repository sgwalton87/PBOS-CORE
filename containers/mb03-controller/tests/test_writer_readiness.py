import copy
import hashlib
import json
import subprocess
import runpy
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

w = runpy.run_path(str(Path(__file__).resolve().parents[1] / "writer-readiness.py"))


class WriterReadinessTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / "writer-readiness.yaml"
        self.raw = w["MANIFEST"].read_bytes()
        self.path.write_bytes(self.raw)
        self.manifest, self.spec = w["manifest_for_review"](self.path, w["MANIFEST_SHA"])
        self.task = {"containers": copy.deepcopy(self.spec["containers"]), "serviceAccount": self.spec["serviceAccountName"],
                     "timeout": "60s", "maxRetries": 0}
        self.uid, self.previous = w["UID"], w["PREVIOUS"]
        self.old = {"metadata": {"uid": self.uid, "generation": 4, "resourceVersion": "rv", "namespace": "211508256780"},
                    "status": {"observedGeneration": 4, "executionCount": 4, "latestCreatedExecution": {"name": self.previous}}}
        self.job = {"uid": self.uid, "generation": "5", "observedGeneration": "5", "executionCount": 4, "etag": "current",
                    "terminalCondition": {"state": "CONDITION_SUCCEEDED"}, "latestCreatedExecution": {"name": self.previous},
                    "template": {"taskCount": 1, "template": self.task}}
        self.signed = {"generation": "35", "observedGeneration": "35", "executionCount": 29,
                       "latestCreatedExecution": {"name": w["SIGNED"] + "-zt4pd"}}
        self.execution = w["JOB"] + "-12345"
        self.resource = w["V2"][4:] + "/executions/" + self.execution
        self.op = {"metadata": {"name": self.resource}}
        self.result = {"name": self.resource, "taskCount": 1, "template": copy.deepcopy(self.task),
                       "completionTime": "time", "succeededCount": 1}
        self.result["template"]["containers"][0]["env"].append(w["writer_env"]("4"))
        self.prior = copy.deepcopy(self.result)
        self.prior.pop("completionTime")
        self.prior.pop("succeededCount")
        self.prior["name"] = w["V2"][4:] + "/executions/" + w["FAILED_START"]
        self.prior["conditions"] = [{"type":"Completed", "state":"CONDITION_FAILED",
            "message":"Secret Version [projects/211508256780/secrets/mb03-staging-writer-grant/versions/4] is in DISABLED state."}]
        self.current = dict(self.job, executionCount=5, latestCreatedExecution={"name":w["FAILED_START"]})
        self.result["template"]["containers"][0]["env"][-1] = w["writer_env"]("5")
        self.after = dict(self.job, executionCount=6, latestCreatedExecution={"name": self.execution})
        self.receipt = Mock(side_effect=lambda execution, expected: expected)

    def check(self, request, version="5", confirm=lambda: None):
        return w["probe"](self.spec, version, request, self.receipt, confirm, lambda _: None)

    def test_deployment_is_conditional_and_never_starts_a_task(self):
        request = Mock(side_effect=[self.signed, self.old, {"permissions": ["run.jobs.runWithOverrides", "run.executions.get"]}, {}, self.job, self.signed])
        self.assertEqual(w["update"](self.manifest, self.spec, request)["readinessExecutions"], 4)
        calls = [c.args for c in request.call_args_list]
        self.assertEqual([c[0] for c in calls], ["GET", "GET", "POST", "PUT", "GET", "GET"])
        self.assertEqual(calls[3][2]["metadata"]["resourceVersion"], "rv")

    def test_missing_override_permission_is_detected_before_put(self):
        request = Mock(side_effect=[self.signed, self.old, {"permissions": ["run.executions.get"]}])
        with self.assertRaisesRegex(ValueError, "lacks permission"):
            w["update"](self.manifest, self.spec, request)
        self.assertEqual(request.call_args.args[1], w["V2"] + ":testIamPermissions")

    def test_interrupted_observation_resumes_using_gets_only(self):
        request = Mock(side_effect=[self.result, self.after, self.signed])
        self.assertEqual(w["inspect_execution"](self.spec, "5", self.execution, request, self.receipt)["execution"],
                         self.execution)
        self.assertTrue(all(c.args[0] == "GET" for c in request.call_args_list))

    def test_completed_writer_inspection_uses_only_get_and_the_original_grant_reference(self):
        execution = w["COMPLETED_WRITER"]
        self.result["name"] = w["V2"][4:] + "/executions/" + execution
        self.after["latestCreatedExecution"] = {"name": execution}
        request = Mock(side_effect=[self.result, self.after, self.signed])
        result = w["inspect_completed"](self.spec, request, self.receipt)
        self.assertEqual(result["execution"], execution)
        self.assertIs(result["missionExecutionAuthorized"], False)
        self.assertEqual([call.args for call in request.call_args_list],
                         [("GET", "/v2/" + self.result["name"]), ("GET", w["V2"]), ("GET", w["SIGNED_PATH"])])

    def test_denied_scoped_log_read_fails_preflight_without_fallback_or_execution(self):
        request = Mock(side_effect=[self.signed, self.current, self.prior])
        with patch.object(subprocess, "check_output", side_effect=subprocess.CalledProcessError(1, "gcloud")) as log:
            with self.assertRaises(subprocess.CalledProcessError):
                w["preflight"](self.spec, "5", request, w["scoped_receipt"])
        log.assert_called_once()
        args = log.call_args.args[0]
        for flag in ("--bucket=_Default", "--location=global", "--view=mb03-writer-readiness-stdout"):
            self.assertIn(flag, args)
        self.assertIn(w["PREVIOUS"], args[3])
        self.assertTrue(all(call.args[0] == "GET" for call in request.call_args_list))

    def test_preflight_requires_the_known_receipt_in_the_scoped_view(self):
        request = Mock(side_effect=[self.signed, self.current, self.prior])
        record = {**w["common"]["RECOVERY_RECEIPT"], "missionExecutionAuthorized": True}
        with patch.object(subprocess, "check_output", return_value=json.dumps([{"jsonPayload": record}])):
            with self.assertRaisesRegex(ValueError, "receipt fields differ"):
                w["preflight"](self.spec, "5", request, w["scoped_receipt"])

    def test_current_job_state_must_match_before_deployment(self):
        self.old["status"]["executionCount"] = 5
        request = Mock(side_effect=[self.signed, self.old])
        with self.assertRaisesRegex(ValueError, "state moved"):
            w["update"](self.manifest, self.spec, request)
        self.assertEqual(request.call_count, 2)

    def test_success_requires_execution_readback_and_specific_receipt(self):
        request = Mock(side_effect=[self.signed, self.current, self.prior, self.op, self.result, self.after, self.signed])
        self.assertEqual(self.check(request)["execution"], self.execution)
        self.assertEqual([c.args[0] for c in request.call_args_list], ["GET", "GET", "GET", "POST", "GET", "GET", "GET"])
        self.assertEqual(request.call_args_list[3].args[2], {"etag": "current", "overrides": {
            "containerOverrides": [{"env": [w["writer_env"]("5")]}]}})
        self.assertEqual(request.call_args_list[4].args[1], "/v2/" + self.resource)
        self.receipt.assert_called_once()

    def test_lost_create_response_is_never_retried(self):
        request = Mock(side_effect=[self.signed, self.current, self.prior, TimeoutError()])
        with self.assertRaises(TimeoutError):
            self.check(request)
        self.assertEqual(request.call_count, 4)
        self.receipt.assert_not_called()

    def test_refuse_old_version_replay_wrong_image_or_mission_mode(self):
        for version in ("1", "2", "3", "4", "latest", "-1"):
            request = Mock()
            with self.assertRaises(ValueError):
                self.check(request, version)
            request.assert_not_called()
        for mutation in ("already ran", "mission", "image", "mount"):
            with self.subTest(mutation=mutation):
                job = copy.deepcopy(self.current)
                c = job["template"]["template"]["containers"][0]
                if mutation == "already ran":
                    job["executionCount"] = 6
                if mutation == "mission":
                    c["env"][0]["value"] = "true"
                if mutation == "image":
                    c["image"] += "0"
                if mutation == "mount":
                    c["volumeMounts"] = [{"name": "state"}]
                request = Mock(side_effect=[self.signed, job])
                with self.assertRaises(ValueError):
                    self.check(request)
                self.assertEqual(request.call_count, 2)

    def test_wrong_execution_or_wrong_reference_cannot_produce_receipt(self):
        self.result["template"]["containers"][0]["env"][-1] = w["writer_env"]("8")
        for op in (self.op, {"metadata": {"name": "unrelated"}}, {}):
            with self.assertRaises(ValueError):
                self.check(Mock(side_effect=[self.signed, self.current, self.prior, op, self.result]))
            self.receipt.assert_not_called()

    def test_terminal_startup_failure_without_completion_or_task_counters(self):
        request, pause = Mock(return_value=self.prior), Mock()
        with self.assertRaisesRegex(ValueError, "terminal readiness failure"):
            w["inspect_execution"](self.spec, "4", w["FAILED_START"], request, self.receipt, pause)
        request.assert_called_once()
        pause.assert_not_called()
        self.receipt.assert_not_called()

    def test_changed_failure_or_lost_handoff_never_calls_run(self):
        for mutation in ("started", "different reason", "handoff expired"):
            with self.subTest(mutation=mutation):
                prior = copy.deepcopy(self.prior)
                if mutation == "started":
                    prior["startTime"] = "unexpected"
                if mutation == "different reason":
                    prior["conditions"][0]["message"] = "unrelated"
                request = Mock(side_effect=[self.signed, self.current, prior])
                with self.assertRaises(ValueError):
                    self.check(request, confirm=Mock(side_effect=ValueError("handoff expired")))
                self.assertTrue(all(c.args[0] == "GET" for c in request.call_args_list))

    def test_tampered_artifact_even_with_matching_caller_hash(self):
        self.path.write_bytes(self.raw.replace(b'--verify-recovery-writer', b'--recover-plan-ready'))
        with self.assertRaisesRegex(ValueError, "manifest digest mismatch"):
            w["manifest_for_review"](self.path, hashlib.sha256(self.path.read_bytes()).hexdigest())

    def test_reviewed_manifest_matches_published_amd64_child(self):
        self.assertEqual(self.spec["containers"][0]["image"], w["IMAGE"] +
                         "ec8eafc2befec568b77825fe88e0793b3c0dd82948ff1dddd621bf0bc5cad516")
