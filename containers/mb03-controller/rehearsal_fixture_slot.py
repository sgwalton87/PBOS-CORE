"""Inspect the disposable publication destination before the signing window starts."""
import argparse
import json
import re
import subprocess
from urllib.parse import urlencode

from rehearsal_gate import (CI_BLOB, CI_WORKFLOW_ID, DRILL_BRANCH, FIXTURE_BASE, FIXTURE_BRANCH, FIXTURE_ID,
                            FIXTURE_REPO, exact_integer, verify_fixture_ref, verify_fixture_workflow)
from writer_handoff import HandoffError, gh_json, require


def inspect_fixture_slot(*, ack_drill, api=gh_json):
    branch = DRILL_BRANCH if ack_drill else FIXTURE_BRANCH
    root = f"repos/{FIXTURE_REPO}"
    repository = api(root)
    require(isinstance(repository, dict) and exact_integer(repository.get("id"), FIXTURE_ID)
            and repository.get("full_name") == FIXTURE_REPO and repository.get("private") is True
            and repository.get("default_branch") == "main", "Disposable repository identity, visibility or default branch changed")
    require(repository.get("archived") is False and repository.get("disabled") is False
            and repository.get("has_pull_requests") is True, "Disposable repository is unavailable for proposals")
    verify_fixture_ref(root, "main", FIXTURE_BASE, api)
    tree = api(f"{root}/git/trees/{FIXTURE_BASE}?recursive=1")
    require(isinstance(tree, dict) and tree.get("truncated") is False and isinstance(tree.get("tree"), list),
            "Incomplete disposable base tree")
    path = "docs/pbos-missions/MB03-MISSION-001.md"
    entries = [entry for entry in tree["tree"] if entry["path"] == path]
    require(len(entries) == 1 and entries[0].get("type") == "blob" and entries[0].get("mode") == "100644"
            and entries[0].get("sha") == "7e046b0a3b1526a8a683eef2e3a9991c40325094",
            "Disposable input document changed")
    verify_fixture_workflow(FIXTURE_BASE, api)
    pages = api(f"{root}/git/matching-refs/heads/pbos?per_page=100", "--paginate", "--slurp")
    require(isinstance(pages, list) and pages and all(isinstance(page, list) for page in pages),
            "Incomplete disposable branch inventory")
    target = "refs/heads/" + branch
    for page in pages:
        for ref in page:
            name = ref["ref"]
            require(isinstance(name, str) and name.startswith("refs/heads/pbos")
                    and ref["object"]["type"] == "commit" and re.fullmatch(r"[a-f0-9]{40}", ref["object"]["sha"]),
                    "Malformed disposable branch inventory")
            require(name != target and not name.startswith(target + "/") and not target.startswith(name + "/"),
                    f"Existing Git ref conflicts with {branch}")
    query = urlencode({"state": "all", "head": "sgwalton87:" + branch, "per_page": 1})
    require(api(root + "/pulls?" + query) == [], f"Prior proposal found or inventory unavailable for {branch}")
    verify_fixture_ref(root, "main", FIXTURE_BASE, api)
    return {"status": "DISPOSABLE_PUBLICATION_SLOT_AVAILABLE", "repository": FIXTURE_REPO, "repositoryId": FIXTURE_ID,
            "branch": branch, "baseSha": FIXTURE_BASE, "workflowId": CI_WORKFLOW_ID, "workflowBlob": CI_BLOB,
            "missionExecutionAuthorized": False}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("ack-drill", "full"))
    args = parser.parse_args()
    try:
        print(json.dumps(inspect_fixture_slot(ack_drill=args.mode == "ack-drill")))
    except HandoffError as exc:
        parser.exit(1, f"Inspection held: {exc}\n")
    except (KeyError, ValueError, TypeError, AttributeError, OSError, subprocess.SubprocessError):
        parser.exit(1, "Inspection held: missing or unreadable GitHub evidence\n")
