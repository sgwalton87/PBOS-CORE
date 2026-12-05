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


if __name__ == "__main__":
    unittest.main()
