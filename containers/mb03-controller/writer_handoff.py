"""Run-bound, credential-free handoff between the protected job and local App custodian."""
import json
import os
import re
import subprocess
import time
from datetime import datetime, timezone

REPO = "sgwalton87/PBOS-CORE"
OWNER_ID = 294628948
MANIFEST = "4193f009fe11cd68e1f6742ac510546a50e28872bdb1d7737ecec6d831125de8"
WORKFLOW = ".github/workflows/mb03-playbook-controller-image.yml"
STEP = "Await approved custodian grant and check readiness"
def fresh_version(version):
    return isinstance(version, str) and re.fullmatch(r"[1-9][0-9]{0,17}", version) and int(version) > 4

PREFIX = "PBOS writer readiness handoff v1\n"
ISSUE = "repos/" + REPO + "/issues/95/comments"


class HandoffError(ValueError):
    """A sanitized diagnostic safe for the custodian terminal."""


def require(ok, message):
    if not ok:
        raise HandoffError(message)


def recovery_controller_args(args, mode):
    # The forward observer may inspect the existing recovery default before a
    # reviewed override, or a job already pinned to the forward entrypoint.
    # Historical modes continue to require the original recovery default.
    defaults = (("--recover-plan-ready", "--forward-continuation")
                if mode == "--forward-continuation" else ("--recover-plan-ready",))
    require(mode in ("--recover-plan-ready", "--terminal-successor", "--forward-continuation") and isinstance(args, list)
            and len(args) >= 2 and all(isinstance(arg, str) and arg for arg in args)
            and args[-1] in defaults, "Unexpected protected recovery controller arguments")
    return [*args[:-1], mode]


def gh_json(endpoint, *args, body=None):
    command = ["gh", "api", endpoint, *args]
    if body is not None:
        command.extend(["--method", "POST", "--input", "-"])
    return json.loads(subprocess.check_output(command, text=True, timeout=20,
                      input=json.dumps(body) if body is not None else None, stderr=subprocess.DEVNULL))


def binding(run, sha, version):
    require(re.fullmatch(r"[1-9][0-9]*", run) and re.fullmatch(r"[0-9a-f]{40}", sha)
            and fresh_version(version), "Unexpected writer run, commit or grant version")
    return {"run": run, "attempt": 1, "sha": sha, "manifest": MANIFEST, "version": version}


def timestamp(iso):
    dt = datetime.fromisoformat(iso.replace("Z", "+00:00"))
    require(dt.utcoffset() is not None, "Timezone missing")
    return dt.timestamp()


def approved_step(bound, api=gh_json, now=time.time, *, job_name=None, step=STEP,
                  baseline="Verify interrupted readiness baseline", window=180, return_deadline=False):
    base = "repos/" + REPO + "/actions/runs/" + bound["run"]
    run = api(base)
    require(str(run["id"]) == bound["run"] and run["run_attempt"] == 1 and run["head_sha"] == bound["sha"]
            and run["repository"]["full_name"] == REPO and run["head_branch"] == "main" and run["path"] == WORKFLOW
            and run["event"] == "workflow_dispatch" and run["actor"]["id"] == OWNER_ID
            and run["status"] != "completed", "Wrong, repeated or completed protected run")
    jobs = api(base + "/attempts/1/jobs")["jobs"]
    matches = [j for j in jobs if j["name"] == (job_name or "Writer readiness check only " + bound["version"])]
    if not matches:
        return False
    require(len(matches) == 1 and matches[0]["status"] != "completed", "Writer job has ended or is ambiguous")
    steps = matches[0]["steps"]
    active = [s for s in steps if s["name"] == step and s["status"] == "in_progress"]
    if not active:
        return False
    require(len(active) == 1, "Ambiguous protected handoff")
    require(any(s["name"] == baseline and s["conclusion"] == "success" for s in steps),
            "Staging preflight did not pass")
    reviews = api(base + "/approvals")
    require(any(r["user"]["login"] == "PlaybookNoReply" and r["state"] == "approved"
                and any(e["name"] == "pbos-genesis-staging" for e in r["environments"]) for r in reviews),
            "Independent staging approval missing")
    # Charge the time spent retrieving the review to the caller’s time budget.
    opened = timestamp(active[0]["started_at"])
    require(-2 <= now() - opened < window,
            "Insufficient protected handoff time remaining")
    return opened + window if return_deadline else True


def grant_expiry(comments, bound, start, now):
    matches = []
    for c in comments:
        body = c.get("body") or ""
        if c["user"]["id"] != OWNER_ID or not body.startswith(PREFIX):
            continue
        data = json.loads(body[len(PREFIX):])
        if data.get("run") != bound["run"]:
            continue
        expiry = timestamp(data["expiresAt"])
        require(data == {**bound, "expiresAt": data["expiresAt"]} and c["created_at"] == c["updated_at"]
                and start - 2 <= timestamp(c["created_at"]) <= now + 2
                and now + 20 * 60 <= expiry <= now + 61 * 60, "Edited, stale or mismatched writer handoff")
        matches.append(expiry)
    require(len(matches) <= 1, "Duplicate writer handoff")
    return matches[0] if matches else None


def wait_for_grant(version, api=gh_json, now=time.time, pause=time.sleep):
    bound = binding(os.environ["GITHUB_RUN_ID"], os.environ["GITHUB_SHA"], version)
    require(os.environ["GITHUB_RUN_ATTEMPT"] == "1", "Workflow retry forbidden")
    start = int(os.environ["WRITER_BASELINE_TIME"])
    require(-2 <= now() - start < 300, "Missing current protected baseline")
    since = datetime.fromtimestamp(start - 2, timezone.utc).isoformat()

    def lookup():
        comments = api(ISSUE, "--method", "GET", "-f", "since=" + since, "-F", "per_page=100")
        require(len(comments) < 100, "Handoff comment window ambiguous")
        return grant_expiry(comments, bound, start, now())

    def confirm():
        require(now() < start + 300 and lookup() is not None, "Fresh grant confirmation unavailable")

    while now() < start + 300:
        if lookup() is not None:
            return confirm
        pause(5)
    raise ValueError("Custodian handoff timed out before Cloud Run request")
