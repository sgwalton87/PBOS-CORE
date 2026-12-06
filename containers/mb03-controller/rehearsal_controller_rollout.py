"""Protected preview and exact image-only rollout of the existing staging controller."""
import argparse
import http.client
import json
import os
import re
import subprocess
from pathlib import Path

import successor_handoff as transition
from rehearsal_gate import read_evidence_export
from successor_handoff import approval_comment
from writer_handoff import HandoffError, OWNER_ID, REPO, gh_json, require

WORKFLOW = ".github/workflows/mb03-rollout-rehearsal-controller.yml"
ENVIRONMENT = "pbos-genesis-staging"
REVIEWER = 359396399


def check_run_scope(run_id, core, reviewed_plan_sha=None, api=gh_json, generation=41):
    require(isinstance(run_id, str) and re.fullmatch(r"[1-9][0-9]*", run_id)
            and re.fullmatch(r"[0-9a-f]{40}", core), "Expected the protected GitHub run and exact Core SHA")
    path = f"repos/{REPO}/actions/runs/{run_id}"
    run = api(path)
    require(str(run["id"]) == run_id and run["run_attempt"] == 1 and run["head_sha"] == core
            and run["head_branch"] == "main" and run["event"] == "workflow_dispatch" and run["path"] == WORKFLOW
            and run["repository"]["full_name"] == REPO and run["actor"]["id"] == OWNER_ID
            and run["status"] == "in_progress", "Expected an active, owner-dispatched rollout on exact main, attempt one")
    require(api(f"repos/{REPO}/git/ref/heads/main")["object"]["sha"] == core,
            "Core main changed since this rollout was queued")
    if reviewed_plan_sha is None:
        return
    require(re.fullmatch(r"[0-9a-f]{64}", reviewed_plan_sha), "Expected the independently reviewed transition plan SHA-256")
    reviews = [row for row in api(path + "/approvals")
               if row["user"]["id"] == REVIEWER and any(env["name"] == ENVIRONMENT for env in row["environments"])]
    require(len(reviews) == 1 and reviews[0]["state"] == "approved"
            and reviews[0].get("comment", "").strip() == approval_comment(reviewed_plan_sha, generation),
            "The protected environment reviewer did not approve this exact plan SHA-256")


def run(mode, run_id, core, digest, reviewed_sha, index, *, image_source=None, api=gh_json, request=transition.h.request_cloud):
    apply = mode == "apply"
    require(mode in ("plan", "apply") and (bool(reviewed_sha) == apply),
            "Apply requires a reviewed plan SHA-256 and plan mode requires it to be blank")
    approval = reviewed_sha if apply else None
    source = image_source or core
    generation, schema = {
        transition.DRILL_PUBLICATION_CORE: (42, transition.DRILL_REFRESH_SCHEMA),
        transition.WORKER_FIX_SOURCE: (43, transition.WORKER_FIX_SCHEMA),
        transition.COLLECTOR_FIX_SOURCE: (44, transition.COLLECTOR_FIX_SCHEMA),
        transition.REHEARSAL_EDIT_SOURCE: (45, transition.REHEARSAL_EDIT_SCHEMA),
        transition.CLOSING_SOURCE: (48, transition.CLOSING_SCHEMA),
        transition.PARITY_SOURCE: (47, transition.PARITY_SCHEMA),
        transition.PATCH_INPUT_SOURCE: (46, transition.PATCH_INPUT_SCHEMA),
    }.get(source, (41, transition.REFRESH_SCHEMA))
    require(source == core or generation in (42, 43, 44, 45, 46, 47, 48), "Unreviewed image source")
    check_run_scope(run_id, core, approval, api, generation)
    before, execution = transition.read_rehearsal_transition_baseline(request)
    preview = transition.preview_rehearsal_image_transition(before, execution, source, digest)
    require(preview["plan"]["schema"] == schema, f"Expected the generation-{generation} controller-only plan")
    if not apply:
        outcome = transition.prospective_rehearsal_image_parity(preview, preview["planSha256"], before, execution, index)
        require(outcome["status"] == "REHEARSAL_IMAGE_PINS_MATCH_PROPOSAL", "The proposal does not pin the reviewed worker")
        return {**preview, "controllerAmd64Image": outcome["controllerAmd64Image"],
                "requiredApprovalComment": approval_comment(preview["planSha256"], generation)}
    require(preview["planSha256"] == reviewed_sha, "The staging baseline or image differs from the reviewed plan")

    def checked_request(method, path, body=None):
        if method == "PUT" and path == transition.h.promotion["ENDPOINT"]:
            check_run_scope(run_id, core, approval, api, generation)
        return request(method, path, body) if body is not None else request(method, path)

    return transition.rollout_reviewed_rehearsal_transition(checked_request, "--apply", preview, reviewed_sha, index)


def main():
    parser = argparse.ArgumentParser(description="Preview or apply a protected staging controller-only rollout from a reviewed generation")
    parser.add_argument("--mode", choices=("plan", "apply"), required=True)
    parser.add_argument("--core", required=True)
    parser.add_argument("--image-source", help="Exact source commit of the published controller")
    parser.add_argument("--candidate-digest", required=True)
    parser.add_argument("--controller-index", type=Path, required=True)
    parser.add_argument("--reviewed-plan-sha", default="")
    args = parser.parse_args()
    try:
        index = read_evidence_export(args.controller_index, 1024 * 1024)
        result = run(args.mode, os.environ["GITHUB_RUN_ID"], args.core, args.candidate_digest, args.reviewed_plan_sha, index, image_source=args.image_source)
        print(json.dumps(result, sort_keys=True))
    except HandoffError as error:
        parser.exit(1, f"Controller rollout held: {error}\n")
    except (KeyError, OSError, TypeError, ValueError, AttributeError, http.client.HTTPException, subprocess.SubprocessError):
        parser.exit(1, "Controller rollout held: protected run, registry or Cloud Run evidence could not be verified\n")


if __name__ == "__main__":
    main()
