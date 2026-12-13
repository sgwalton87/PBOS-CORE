import base64
import copy
import hashlib
import json
import sys
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

CONTROLLER = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(CONTROLLER))
import rehearsal_controller_rollout as rollout

CORE = "a" * 40
PLAN_SHA = "b" * 64
IMAGE_DIGEST = "sha256:" + "c" * 64
RUN_ID = "123"
RUN_PATH = f"repos/{rollout.REPO}/actions/runs/{RUN_ID}"
MAIN_PATH = f"repos/{rollout.REPO}/git/ref/heads/main"


class ProtectedRehearsalControllerRollout(unittest.TestCase):
    def setUp(self):
        self.run_info = {"id": int(RUN_ID), "run_attempt": 1, "head_sha": CORE, "head_branch": "main",
                         "event": "workflow_dispatch", "path": rollout.WORKFLOW,
                         "repository": {"full_name": rollout.REPO}, "actor": {"id": rollout.OWNER_ID}, "status": "in_progress"}
        self.main = {"object": {"sha": CORE}}
        self.review = {"user": {"id": rollout.REVIEWER}, "state": "approved",
                       "environments": [{"name": rollout.ENVIRONMENT}], "comment": rollout.approval_comment(PLAN_SHA)}
        self.resources = {RUN_PATH: self.run_info, MAIN_PATH: self.main, RUN_PATH + "/approvals": [self.review]}
        self.api = Mock(side_effect=self.resources.__getitem__)

    def test_requires_current_owner_attempt_on_this_exact_workflow_and_main(self):
        rollout.check_run_scope(RUN_ID, CORE, PLAN_SHA, self.api)
        for target, changes in ((self.run_info, {"run_attempt": 2}), (self.run_info, {"head_branch": "topic"}),
            (self.run_info, {"event": "pull_request"}), (self.run_info, {"status": "completed"}),
            (self.run_info, {"path": ".github/workflows/unrelated.yml"}), (self.run_info["actor"], {"id": rollout.REVIEWER}),
            (self.main["object"], {"sha": "f" * 40})):
            with self.subTest(changes=changes), patch.dict(target, changes), self.assertRaises(rollout.HandoffError):
                rollout.check_run_scope(RUN_ID, CORE, PLAN_SHA, self.api)

    def test_requires_distinct_reviewer_exact_plan_and_staging_environment(self):
        for target, changes in ((self.review["user"], {"id": rollout.OWNER_ID}), (self.review, {"state": "rejected"}),
            (self.review["environments"][0], {"name": "another"}), (self.review, {"comment": "Approved"}),
            (self.review, {"comment": rollout.approval_comment("f" * 64)})):
            with self.subTest(changes=changes), patch.dict(target, changes), self.assertRaisesRegex(rollout.HandoffError, "exact plan"):
                rollout.check_run_scope(RUN_ID, CORE, PLAN_SHA, self.api)

    def test_plan_reads_baseline_and_gives_exact_approval_text_without_replacement(self):
        preview = {"status": "IMAGE_TRANSITION_PREVIEW", "planSha256": PLAN_SHA, "plan": {"schema": rollout.transition.REFRESH_SCHEMA}, "missionAuthorized": False}
        request = Mock(side_effect=AssertionError("unexpected provider call"))
        with (
            patch.object(rollout.transition, "read_rehearsal_transition_baseline", return_value=("job", "execution")),
            patch.object(rollout.transition, "preview_rehearsal_image_transition", return_value=preview) as prepare,
            patch.object(rollout.transition, "prospective_rehearsal_image_parity",
                         return_value={"status": "REHEARSAL_IMAGE_PINS_MATCH_PROPOSAL", "controllerAmd64Image": "child"}) as parity,
            patch.object(rollout.transition, "rollout_reviewed_rehearsal_transition") as apply,
        ):
            result = rollout.run("plan", RUN_ID, CORE, IMAGE_DIGEST, "", b"index", api=self.api, request=request)
        prepare.assert_called_once_with("job", "execution", CORE, IMAGE_DIGEST)
        parity.assert_called_once_with(preview, PLAN_SHA, "job", "execution", b"index")
        apply.assert_not_called()
        request.assert_not_called()
        self.assertEqual(result, {**preview, "controllerAmd64Image": "child", "requiredApprovalComment": rollout.approval_comment(PLAN_SHA)})
        self.assertNotIn(RUN_PATH + "/approvals", [entry.args[0] for entry in self.api.call_args_list])

    def test_generation_42_uses_published_source_and_separate_current_workflow_commit(self):
        source = rollout.transition.DRILL_PUBLICATION_CORE
        preview = {"plan": {"schema": rollout.transition.DRILL_REFRESH_SCHEMA}, "planSha256": PLAN_SHA}
        with (
            patch.object(rollout.transition, "read_rehearsal_transition_baseline", return_value=("job", "execution")),
            patch.object(rollout.transition, "preview_rehearsal_image_transition", return_value=preview) as prepare,
            patch.object(rollout.transition, "prospective_rehearsal_image_parity",
                         return_value={"status": "REHEARSAL_IMAGE_PINS_MATCH_PROPOSAL", "controllerAmd64Image": "child"}),
            patch.object(rollout.transition, "rollout_reviewed_rehearsal_transition") as apply,
        ):
            args = dict(api=self.api, request=Mock(), image_source=source)
            result = rollout.run("plan", RUN_ID, CORE, IMAGE_DIGEST, "", b"index", **args)
            prepare.assert_called_once_with("job", "execution", source, IMAGE_DIGEST)
            self.assertIn("generation-42", result["requiredApprovalComment"])
            with self.assertRaisesRegex(rollout.HandoffError, "exact plan"):
                rollout.run("apply", RUN_ID, CORE, IMAGE_DIGEST, PLAN_SHA, b"index", **args)
            apply.assert_not_called()
            self.review["comment"] = result["requiredApprovalComment"]
            rollout.run("apply", RUN_ID, CORE, IMAGE_DIGEST, PLAN_SHA, b"index", **args)
            apply.assert_called_once()
            with self.assertRaisesRegex(rollout.HandoffError, "image source"):
                rollout.run("plan", RUN_ID, CORE, IMAGE_DIGEST, "", b"index", api=self.api, image_source="0" * 40)

    def test_old_two_image_plan_cannot_enter_the_generation_41_workflow(self):
        old = {"plan": {"schema": rollout.transition.TWO_IMAGE_TRANSITION_SCHEMA}}
        with (
            patch.object(rollout.transition, "read_rehearsal_transition_baseline", return_value=("job", "execution")),
            patch.object(rollout.transition, "preview_rehearsal_image_transition", return_value=old),
            patch.object(rollout.transition, "rollout_reviewed_rehearsal_transition") as apply,
            self.assertRaisesRegex(rollout.HandoffError, "generation-41 controller-only plan"),
        ):
            rollout.run("apply", RUN_ID, CORE, IMAGE_DIGEST, PLAN_SHA, b"index", api=self.api, request=Mock())
        apply.assert_not_called()

    def test_apply_rechecks_review_at_the_replacement_and_refuses_drift(self):
        endpoint = rollout.transition.h.promotion["ENDPOINT"]
        request = Mock(return_value={})

        def changed_approval(write, *_args):
            write("PUT", endpoint + "?dryRun=all", {})
            self.review["comment"] = "Withdrawn"
            write("PUT", endpoint, {})

        with (
            patch.object(rollout.transition, "read_rehearsal_transition_baseline", return_value=("job", "execution")),
            patch.object(rollout.transition, "preview_rehearsal_image_transition", return_value={"planSha256": PLAN_SHA, "plan": {"schema": rollout.transition.REFRESH_SCHEMA}}) as prepare,
            patch.object(rollout.transition, "rollout_reviewed_rehearsal_transition", side_effect=changed_approval) as apply,
        ):
            with self.assertRaisesRegex(rollout.HandoffError, "exact plan"):
                rollout.run("apply", RUN_ID, CORE, IMAGE_DIGEST, PLAN_SHA, b"index", api=self.api, request=request)
            request.assert_called_once_with("PUT", endpoint + "?dryRun=all", {})
            self.review["comment"] = rollout.approval_comment(PLAN_SHA)
            prepare.return_value = {"planSha256": "e" * 64, "plan": {"schema": rollout.transition.REFRESH_SCHEMA}}
            with self.assertRaisesRegex(rollout.HandoffError, "differs from the reviewed plan"):
                rollout.run("apply", RUN_ID, CORE, IMAGE_DIGEST, PLAN_SHA, b"index", api=self.api, request=request)
            self.assertEqual(apply.call_count, 1)


class DisabledForwardControllerRollout(unittest.TestCase):
    def setUp(self):
        ProtectedRehearsalControllerRollout.setUp(self)
        self.source = "d" * 40
        self.publication_id = "456"
        self.index = json.dumps({"schemaVersion": 2, "mediaType": "application/vnd.oci.image.index.v1+json",
            "manifests": [{"mediaType": "application/vnd.oci.image.manifest.v1+json", "size": 1,
                           "digest": "sha256:" + "e" * 64,
                           "platform": {"os": "linux", "architecture": "amd64"}}]}, separators=(",", ":")).encode()
        self.image = rollout.transition.checked_image("sha256:" + hashlib.sha256(self.index).hexdigest())
        self.publication = {"runId": self.publication_id, "sourceCommit": self.source, "artifactId": 789,
                            "artifactSha256": "sha256:" + "f" * 64, "image": self.image,
                            "controllerAmd64Image": rollout.transition.checked_image("sha256:" + "e" * 64)}
        self.reader = Mock(return_value=(self.publication, self.index))
        self.preview = {"status": "IMAGE_TRANSITION_PREVIEW", "planSha256": PLAN_SHA,
                        "plan": {"schema": rollout.transition.DISABLED_SCHEMAS[51], "workflowCore": CORE,
                                 "candidateCore": self.source, "imagePublication": copy.deepcopy(self.publication)},
                        "missionAuthorized": False, "missionExecutionDisabled": True}

    def call(self, mode="plan", **kwargs):
        return rollout.run(mode, RUN_ID, CORE, "", PLAN_SHA if mode == "apply" else "", b"",
                           image_source=self.source, image_publication_run_id=self.publication_id,
                           api=self.api, request=kwargs.pop("request", Mock()), publication_reader=self.reader, **kwargs)

    def test_forward_plan_binds_different_workflow_and_image_sources_without_replacement(self):
        request = Mock(side_effect=AssertionError("unexpected provider write"))
        with (
            patch.object(rollout.transition, "read_rehearsal_transition_baseline", return_value=("job", "execution")),
            patch.object(rollout.transition, "preview_rehearsal_image_transition", return_value=self.preview) as prepare,
            patch.object(rollout.transition, "prospective_rehearsal_image_parity",
                         return_value={"status": "REHEARSAL_IMAGE_PINS_MATCH_PROPOSAL",
                                       "controllerAmd64Image": self.publication["controllerAmd64Image"]}),
            patch.object(rollout.transition, "rollout_reviewed_rehearsal_transition") as apply,
        ):
            result = self.call(request=request)
        self.reader.assert_called_once_with(self.source, self.publication_id)
        prepare.assert_called_once_with("job", "execution", self.source, self.image.rsplit("@", 1)[-1],
                                        forward_publication=self.publication, workflow_core=CORE)
        self.assertTrue(result["missionExecutionDisabled"])
        self.assertEqual(result["requiredApprovalComment"], rollout.approval_comment(PLAN_SHA, 51, disabled=True))
        apply.assert_not_called()
        request.assert_not_called()

    def test_forward_apply_rejects_old_approval_before_publication_or_cloud_access(self):
        request = Mock()
        self.review["comment"] = rollout.approval_comment(PLAN_SHA, 51)
        with self.assertRaisesRegex(rollout.HandoffError, "exact plan"):
            self.call("apply", request=request)
        request.assert_not_called()
        self.reader.assert_not_called()

    def test_generation_50_approval_cannot_authorize_generation_51(self):
        self.review["comment"] = rollout.approval_comment(PLAN_SHA, 50, disabled=True)
        request = Mock()
        with self.assertRaisesRegex(rollout.HandoffError, "exact plan"):
            self.call("apply", request=request)
        request.assert_not_called()
        self.reader.assert_not_called()

    def test_forward_rejects_mixed_or_mismatched_publication_before_provider_reads(self):
        request = Mock()
        for run_id, digest, index in (("0", "", b""), ("456", IMAGE_DIGEST, b""), ("456", "", b"local")):
            with self.subTest(run_id=run_id, digest=digest, index=index), self.assertRaises(rollout.HandoffError):
                rollout.run("plan", RUN_ID, CORE, digest, "", index, image_source=self.source,
                            image_publication_run_id=run_id, api=self.api, request=request, publication_reader=self.reader)
        self.reader.assert_not_called()
        for field, value in (("runId", "999"), ("sourceCommit", "a" * 40)):
            with self.subTest(field=field), patch.dict(self.publication, {field: value}), self.assertRaisesRegex(rollout.HandoffError, "identity"):
                self.call(request=request)
        request.assert_not_called()

    def test_forward_apply_rechecks_publication_before_the_single_write(self):
        self.review["comment"] = rollout.approval_comment(PLAN_SHA, 51, disabled=True)
        endpoint = rollout.transition.h.promotion["ENDPOINT"]
        request = Mock(return_value={})

        def replace_once(write, *_args):
            write("PUT", endpoint + "?dryRun=all", {})
            write("PUT", endpoint, {})
            return {"status": "REHEARSAL_IMAGE_TRANSITION_VERIFIED", "missionExecutionDisabled": True}

        with (
            patch.object(rollout.transition, "read_rehearsal_transition_baseline", return_value=("job", "execution")),
            patch.object(rollout.transition, "preview_rehearsal_image_transition", return_value=self.preview),
            patch.object(rollout.transition, "rollout_reviewed_rehearsal_transition", side_effect=replace_once),
        ):
            result = self.call("apply", request=request)
        self.assertTrue(result["missionExecutionDisabled"])
        self.assertEqual(self.reader.call_count, 2)
        self.assertEqual([call.args[:2] for call in request.call_args_list],
                         [("PUT", endpoint + "?dryRun=all"), ("PUT", endpoint)])

    def test_publication_drift_or_failed_readback_blocks_actual_replacement(self):
        self.review["comment"] = rollout.approval_comment(PLAN_SHA, 51, disabled=True)
        endpoint = rollout.transition.h.promotion["ENDPOINT"]

        def replace(write, *_args):
            write("PUT", endpoint + "?dryRun=all", {})
            write("PUT", endpoint, {})

        changed = {**self.publication, "artifactSha256": "sha256:" + "a" * 64}
        for second in ((changed, self.index), (self.publication, b"changed"), rollout.HandoffError("artifact expired")):
            request = Mock()
            self.reader.side_effect = [(self.publication, self.index), second]
            with (
                self.subTest(second=type(second).__name__),
                patch.object(rollout.transition, "read_rehearsal_transition_baseline", return_value=("job", "execution")),
                patch.object(rollout.transition, "preview_rehearsal_image_transition", return_value=self.preview),
                patch.object(rollout.transition, "rollout_reviewed_rehearsal_transition", side_effect=replace),
                self.assertRaises(rollout.HandoffError),
            ):
                self.call("apply", request=request)
            request.assert_called_once_with("PUT", endpoint + "?dryRun=all", {})

    def test_approval_or_main_drift_during_publication_read_blocks_actual_replacement(self):
        endpoint = rollout.transition.h.promotion["ENDPOINT"]

        def replace(write, *_args):
            write("PUT", endpoint + "?dryRun=all", {})
            write("PUT", endpoint, {})

        for target, key, value in ((self.review, "comment", "Withdrawn"), (self.main["object"], "sha", "f" * 40)):
            self.review["comment"] = rollout.approval_comment(PLAN_SHA, 51, disabled=True)
            self.main["object"]["sha"] = CORE
            calls = []

            def read(*_args):
                calls.append(True)
                if len(calls) == 2:
                    target[key] = value
                return self.publication, self.index

            self.reader.side_effect = read
            request = Mock()
            with (
                self.subTest(key=key),
                patch.object(rollout.transition, "read_rehearsal_transition_baseline", return_value=("job", "execution")),
                patch.object(rollout.transition, "preview_rehearsal_image_transition", return_value=self.preview),
                patch.object(rollout.transition, "rollout_reviewed_rehearsal_transition", side_effect=replace),
                self.assertRaises(rollout.HandoffError),
            ):
                self.call("apply", request=request)
            self.assertEqual(len(calls), 2)
            request.assert_called_once_with("PUT", endpoint + "?dryRun=all", {})

    def test_authenticated_reader_uses_existing_cli_and_verifies_raw_index_binding(self):
        output = {**self.publication, "controllerManifestBase64": base64.b64encode(self.index).decode()}
        with patch.object(rollout.subprocess, "run", return_value=Mock(stdout=json.dumps(output).encode())) as child:
            publication, index = rollout.read_forward_publication(self.source, self.publication_id)
        self.assertEqual((publication, index), (self.publication, self.index))
        args = child.call_args.args[0]
        self.assertEqual(args[:3], ["node", "--import", "tsx"])
        self.assertTrue(args[3].endswith("pbos/tools/mb03-verify-forward-image-publication.ts"))
        self.assertEqual(args[4:], ["--source", self.source, "--run-id", self.publication_id])
        self.assertEqual(child.call_args.kwargs["timeout"], 65)
        for field, value in (("runId", "999"), ("sourceCommit", "e" * 40), ("artifactId", True),
                             ("controllerAmd64Image", self.image), ("controllerManifestBase64", "!"),
                             ("controllerManifestBase64", base64.b64encode(self.index + b" ").decode())):
            with (self.subTest(field=field), patch.dict(output, {field: value}),
                  patch.object(rollout.subprocess, "run", side_effect=lambda *a, **k: Mock(stdout=json.dumps(output).encode())),
                  self.assertRaises((ValueError, rollout.HandoffError))):
                rollout.read_forward_publication(self.source, self.publication_id)


if __name__ == "__main__":
    unittest.main()
