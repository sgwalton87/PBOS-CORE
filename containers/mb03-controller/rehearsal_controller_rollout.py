"""Protected rollout of the existing staging controller, including a disabled forward preparation."""
import argparse
import base64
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


def check_run_scope(run_id, core, reviewed_plan_sha=None, api=gh_json, generation=41, *, disabled=False, activation=False):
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
    if activation:
        from a1_disabled_rollout import approval_text
        expected = approval_text(reviewed_plan_sha, True)
    else:
        expected = approval_comment(reviewed_plan_sha, generation, disabled=disabled)
    reviews = [row for row in api(path + "/approvals")
               if row["user"]["id"] == REVIEWER and any(env["name"] == ENVIRONMENT for env in row["environments"])]
    require(len(reviews) == 1 and reviews[0]["state"] == "approved"
            and reviews[0].get("comment", "").strip() == expected,
            "The protected environment reviewer did not approve this exact plan SHA-256")


def read_forward_publication(source, run_id):
    """Reuse the authenticated artifact reader; never accept a caller-authored proof file."""
    require(isinstance(source, str) and re.fullmatch(r"[0-9a-f]{40}", source)
            and isinstance(run_id, str) and re.fullmatch(r"[1-9][0-9]*", run_id),
            "Expected the exact forward image source and publication run")
    root = Path(__file__).resolve().parents[2]
    result = subprocess.run(
        ["node", "--import", "tsx", str(root / "pbos/tools/mb03-verify-forward-image-publication.ts"),
         "--source", source, "--run-id", run_id],
        cwd=root, check=True, capture_output=True, timeout=65,
    )
    require(0 < len(result.stdout) <= 2 * 1024 * 1024, "Unexpected forward publication result size")
    publication = json.loads(result.stdout)
    fields = {"runId", "sourceCommit", "artifactId", "artifactSha256", "image", "controllerAmd64Image"}
    require(isinstance(publication, dict) and set(publication) == fields | {"controllerManifestBase64"},
            "Unexpected forward publication evidence fields")
    require(publication["runId"] == run_id and publication["sourceCommit"] == source
            and type(publication["artifactId"]) is int and publication["artifactId"] > 0
            and isinstance(publication["artifactSha256"], str)
            and re.fullmatch(r"sha256:[0-9a-f]{64}", publication["artifactSha256"]),
            "Forward publication identity differs from the requested source or run")
    encoded = publication.pop("controllerManifestBase64")
    require(isinstance(encoded, str), "Expected the authenticated raw controller manifest")
    index = base64.b64decode(encoded, validate=True)
    require(0 < len(index) <= 1024 * 1024, "Unexpected controller manifest size")
    image = publication["image"]
    require(isinstance(image, str) and image == transition.checked_image(image.rsplit("@", 1)[-1]),
            "Forward publication names an unexpected controller image")
    amd64 = transition.h.readiness["common"]["execution_image_from_index"](image, index)
    require(amd64 == publication["controllerAmd64Image"], "Forward publication runtime image differs")
    return publication, index


def run(mode, run_id, core, digest, reviewed_sha, index, *, image_source=None, image_publication_run_id=None,
        api=gh_json, request=transition.h.request_cloud, publication_reader=read_forward_publication):
    apply = mode == "apply"
    require(mode in ("plan", "apply") and (bool(reviewed_sha) == apply),
            "Apply requires a reviewed plan SHA-256 and plan mode requires it to be blank")
    approval = reviewed_sha if apply else None
    source = image_source or core
    disabled = image_publication_run_id is not None
    generation, schema = (51, transition.DISABLED_SCHEMAS[51]) if disabled else {
        transition.DRILL_PUBLICATION_CORE: (42, transition.DRILL_REFRESH_SCHEMA),
        transition.WORKER_FIX_SOURCE: (43, transition.WORKER_FIX_SCHEMA),
        transition.COLLECTOR_FIX_SOURCE: (44, transition.COLLECTOR_FIX_SCHEMA),
        transition.REHEARSAL_EDIT_SOURCE: (45, transition.REHEARSAL_EDIT_SCHEMA),
        transition.CLOSING_SOURCE: (48, transition.CLOSING_SCHEMA),
        transition.PARITY_SOURCE: (47, transition.PARITY_SCHEMA),
        transition.PATCH_INPUT_SOURCE: (46, transition.PATCH_INPUT_SCHEMA),
    }.get(source, (41, transition.REFRESH_SCHEMA))
    require(isinstance(source, str) and re.fullmatch(r"[0-9a-f]{40}", source)
            and (disabled or source == core or generation in (42, 43, 44, 45, 46, 47, 48)), "Unreviewed image source")
    if disabled:
        require(isinstance(image_publication_run_id, str) and re.fullmatch(r"[1-9][0-9]*", image_publication_run_id)
                and digest == "" and index == b"", "Forward rollout requires authenticated publication instead of supplied image evidence")
    check_run_scope(run_id, core, approval, api, generation, disabled=disabled)
    publication = None
    if disabled:
        publication, index = publication_reader(source, image_publication_run_id)
        require(publication["runId"] == image_publication_run_id and publication["sourceCommit"] == source,
                "Forward publication identity differs from the requested source or run")
        digest = publication["image"].rsplit("@", 1)[-1]
    before, execution = transition.read_rehearsal_transition_baseline(request)
    kwargs = {"forward_publication": publication, "workflow_core": core} if disabled else {}
    preview = transition.preview_rehearsal_image_transition(before, execution, source, digest, **kwargs)
    require(preview["plan"]["schema"] == schema, f"Expected the generation-{generation} controller-only plan")
    if not apply:
        outcome = transition.prospective_rehearsal_image_parity(preview, preview["planSha256"], before, execution, index)
        require(outcome["status"] == "REHEARSAL_IMAGE_PINS_MATCH_PROPOSAL", "The proposal does not pin the reviewed worker")
        return {**preview, "controllerAmd64Image": outcome["controllerAmd64Image"],
                "requiredApprovalComment": approval_comment(preview["planSha256"], generation, disabled=disabled)}
    require(preview["planSha256"] == reviewed_sha, "The staging baseline or image differs from the reviewed plan")

    def checked_request(method, path, body=None):
        if method == "PUT" and path == transition.h.promotion["ENDPOINT"]:
            if disabled:
                current_publication, current_index = publication_reader(source, image_publication_run_id)
                require(current_publication == publication and current_index == index,
                        "Forward publication changed before replacement")
            check_run_scope(run_id, core, approval, api, generation, disabled=disabled)
        return request(method, path, body) if body is not None else request(method, path)

    return transition.rollout_reviewed_rehearsal_transition(checked_request, "--apply", preview, reviewed_sha, index)


def a1_release(mode, run_id, core, source, publication_run, reviewed, raw, *, activation=False,
               api=gh_json, request=transition.h.request_cloud, reader=read_forward_publication):
    import a1_disabled_rollout as a1
    require(mode in ("plan", "apply") and bool(reviewed) == (mode == "apply")
            and core == source, "A1 requires one reviewed release on current main")
    def check():
        check_run_scope(run_id, core, reviewed or None, api, 53 if activation else 52, disabled=not activation, activation=activation)
    check()
    original = reader(source, publication_run)
    def reconfirm():
        require(reader(source, publication_run) == original, "A1 publication changed")
        check()
    return a1.run(mode, core, reviewed, raw, original[0], request, reconfirm, activation=activation)


def main():
    parser = argparse.ArgumentParser(description="Preview or apply a protected controller rollout from a reviewed generation")
    parser.add_argument("--mode", choices=("plan", "apply"), required=True)
    parser.add_argument("--core", required=True)
    parser.add_argument("--image-source", help="Exact source commit of the published controller")
    parser.add_argument("--image-publication-run-id", help="Authenticated publication for a generation-51 rollout with execution disabled")
    phase = parser.add_mutually_exclusive_group()
    phase.add_argument("--a1-disabled", action="store_true")
    phase.add_argument("--a1-activate", action="store_true")
    parser.add_argument("--candidate-digest", default="")
    parser.add_argument("--controller-index", type=Path)
    parser.add_argument("--reviewed-plan-sha", default="")
    args = parser.parse_args()
    try:
        require(bool(args.image_publication_run_id) != bool(args.controller_index),
                "Choose the forward publication run or the historical controller index")
        require(bool(args.candidate_digest) == bool(args.controller_index), "Historical rollout requires its exact image digest and index")
        if args.a1_disabled or args.a1_activate:
            require(args.image_publication_run_id and not args.controller_index and not args.candidate_digest,
                    "A1 requires authenticated image publication only")
            result = a1_release(args.mode, os.environ["GITHUB_RUN_ID"], args.core, args.image_source,
                                args.image_publication_run_id, args.reviewed_plan_sha, os.environ["A1_BINDINGS"], activation=args.a1_activate)
            print(json.dumps(result, sort_keys=True))
            return
        index = read_evidence_export(args.controller_index, 1024 * 1024) if args.controller_index else b""
        result = run(args.mode, os.environ["GITHUB_RUN_ID"], args.core, args.candidate_digest, args.reviewed_plan_sha, index,
                     image_source=args.image_source, image_publication_run_id=args.image_publication_run_id)
        print(json.dumps(result, sort_keys=True))
    except HandoffError as error:
        parser.exit(1, f"Controller rollout held: {error}\n")
    except (KeyError, OSError, TypeError, ValueError, AttributeError, http.client.HTTPException, subprocess.SubprocessError):
        parser.exit(1, "Controller rollout held: protected run, registry or Cloud Run evidence could not be verified\n")


if __name__ == "__main__":
    main()
