"""One protected handoff for the interrupted Mission 001. Only numbered references leave custody."""
import hashlib
import json
import os
import re
import runpy
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

import worker_boot
from writer_handoff import (HandoffError, ISSUE, OWNER_ID, approved_step, gh_json, require, timestamp)

HERE = Path(__file__).resolve().parent
promotion = runpy.run_path(str(HERE / "promote-recovery-image.py"))
readiness = runpy.run_path(str(HERE / "writer-readiness.py"))
request_cloud = readiness["common"]["cloud_request"]
JOB = readiness["SIGNED_PATH"]
APPROVAL = "mb03-mission-001-recovery-approval"
APPROVAL_VERSION = "3"
# Image publication 46522607209. Verify the rollout before accepting a handoff.
GENERATION = 38
EXECUTIONS = 31
LAST_SIGNED = promotion["JOB"] + "-22slb"
PACKAGE_EXECUTION = readiness["JOB"] + "-5jh5m"
CONTROLLER = "us-west1-docker.pkg.dev/pbos-genesis-staging/pbos-executor/mb03-playbook-controller@sha256:"
IMAGE = promotion["PACKAGE_IMAGE"]
AMD64_IMAGE = CONTROLLER + "799576a1036371428e3beb5867dc0316ffd1be989e5202648d40ffe28e81865c"
SPEC_HASH = "a6835b2bea93cb8a89f40df553392cd9fbdeba04fe8a9e8a0212742d383918f9"
PIN = "f634c6a2-57ca-41f2-8f02-1975ac8f7ef2"
DIGEST = "d4335325a0aad6bad5e6327e03a6f5ebed26562a41b4950c4b4b55e1873401e1"
BASE = "c556c418ec453a866cbec266922f394edeab6fb6"
PREFIX = "PBOS Mission 001 paired recovery handoff v1\n"
PRECHECK = "Verify signed job and prior writer receipt"
WAIT = "Await exact recovery authorization and submit once"
NAME = "Recover interrupted Mission 001 once"


def checked_writer_version(version):
    require(isinstance(version, str) and re.fullmatch(r"[1-9][0-9]{0,18}", version)
            and int(version) >= 9, "Expected an explicitly approved writer version after retired version 8")
    return version



def binding(run, sha, version):
    require(re.fullmatch(r"[1-9][0-9]*", run) and re.fullmatch(r"[0-9a-f]{40}", sha),
            "Invalid protected run binding")
    return {"run": run, "sha": sha, "attempt": 1, "version": checked_writer_version(version),
            "approvalVersion": APPROVAL_VERSION, "recovery": PIN, "scopeDigest": DIGEST}


def approved(bound, reserve=0, *, return_deadline=False):
    return approved_step(bound, job_name=NAME + " / writer " + bound["version"], step=WAIT, baseline=PRECHECK,
                         window=12 * 60 - reserve, return_deadline=return_deadline)


def baseline(request, version):
    v1 = request("GET", promotion["ENDPOINT"])
    promotion["package_lifecycle"](v1, GENERATION)
    raw = json.dumps(v1["spec"], sort_keys=True, separators=(",", ":")).encode()
    require(hashlib.sha256(raw).hexdigest() == SPEC_HASH, "Effective signed job spec changed")
    job = request("GET", JOB)
    require(not job.get("reconciling"), "Signed job is reconciling")
    # Also verifies UID, generation, image, mode, previous execution and empty permanent bindings.
    preview = promotion["writer_validation_request"](job, checked_writer_version(version), generation=GENERATION, image=IMAGE,
                                                      executions=EXECUTIONS, previous=LAST_SIGNED)
    override, = preview["overrides"]["containerOverrides"]
    override["env"].append({"name": "PBOS_RECOVERY_APPROVAL_JSON", "valueSource": {"secretKeyRef": {
        "secret": APPROVAL, "version": APPROVAL_VERSION}}})
    return {"etag": preview["etag"], "overrides": preview["overrides"]}


def package_task_spec():
    package = readiness["common"]["load_manifest"](HERE.parents[1] / "infra/mb03/job.recovery-package.review-only.yaml")
    return package["spec"]["template"]["spec"]["template"]["spec"]


def verified_readiness_receipts(request, receipt):
    job = request("GET", readiness["V2"])
    boot = {}
    if int(job["generation"]) == worker_boot.BASE_GENERATION + 1:
        boot["workerBootReceipt"] = worker_boot.verify_successor(job, readiness, request, receipt)
    else:
        require(job["uid"] == readiness["UID"] and int(job["generation"]) == int(job["observedGeneration"]) == 6
                and not job.get("reconciling") and job["terminalCondition"]["state"] == "CONDITION_SUCCEEDED"
                and int(job["template"]["taskCount"]) == 1 and readiness["history"](job) == (7, PACKAGE_EXECUTION),
                "Readiness package verification history changed")
        readiness["common"]["verify_task_bindings"](job["template"]["template"], package_task_spec())
    return {**historical_readiness_receipts(request, receipt), **boot}


def historical_readiness_receipts(request, receipt):
    common = readiness["common"]
    package_task = readiness["completed_task"](PACKAGE_EXECUTION, request)
    common["verify_task_bindings"](package_task, package_task_spec(), executed=True)
    writer = readiness["COMPLETED_WRITER"]
    _, writer_spec = readiness["manifest_for_review"](readiness["MANIFEST"], readiness["MANIFEST_SHA"])
    readiness["verify_task"](readiness["completed_task"](writer, request), writer_spec, "5")
    return {"priorWriterReceipt": receipt(writer, readiness["writer_receipt"](writer)),
            "packageReceipt": receipt(PACKAGE_EXECUTION, common["RECOVERY_RECEIPT"])}


def live_ticket(bound, start, now, api):
    since = datetime.fromtimestamp(start - 2, timezone.utc).isoformat()
    comments = api(ISSUE, "--method", "GET", "-f", "since=" + since, "-F", "per_page=100")
    require(len(comments) < 100, "Ambiguous handoff window")
    matches = []
    for c in comments:
        if c["user"]["id"] != OWNER_ID or not (c.get("body") or "").startswith(PREFIX):
            continue
        data = json.loads(c["body"][len(PREFIX):])
        if data["run"] != bound["run"]:
            continue
        require(set(data) == set(bound) | {"nonce", "issuedAt", "expiresAt", "grantExpiresAt"}
                and all(data[k] == v for k, v in bound.items())
                and c["created_at"] == c["updated_at"]
                and start - 2 <= timestamp(c["created_at"]) <= now + 2
                and re.fullmatch(r"[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}", data["nonce"]),
                "Mismatched or edited recovery confirmation")
        issued, expiry, grant_expiry = (timestamp(data[k]) for k in ("issuedAt", "expiresAt", "grantExpiresAt"))
        require(start - 2 <= issued <= now and 0 < expiry - issued <= 900
                and expiry - now >= 660 and grant_expiry > expiry,
                "Insufficient recovery approval or writer lifetime")
        matches.append(data)
    require(len(matches) <= 1, "Duplicate recovery confirmation")
    return matches[0] if matches else None


def submit(bound, start, request, api, now=time.time, pause=time.sleep, *, prepare=None, previous=LAST_SIGNED):
    while 0 <= now() - start < 15 * 60:
        ticket = live_ticket(bound, start, now(), api)
        if ticket:
            body = prepare(request, ticket) if prepare else baseline(request, bound["version"])
            require(now() - start < 15 * 60 and live_ticket(bound, start, now(), api) == ticket,
                    "Recovery confirmation changed")
            checked_at = now()
            require(checked_at - start < 15 * 60 and timestamp(ticket["expiresAt"]) - checked_at >= 660,
                    "Protected preflight consumed the dispatch margin")
            # This transport sends exactly one request. A lost response is reconciliation-only.
            op = request("POST", JOB + ":run", body)
            resource = op.get("metadata", {}).get("name") or op.get("response", {}).get("name")
            require("error" not in op and isinstance(resource, str) and re.fullmatch(
                readiness["common"]["LOCATION_PATTERN"] + "/jobs/" + promotion["JOB"] +
                "/executions/" + promotion["JOB"] + "-[a-z0-9]+", resource)
                and resource.split("/")[-1] not in (previous, promotion["PREVIOUS"]), "Reconcile the existing execution")
            return resource
        pause(4)
    raise ValueError("Confirmation window closed before submission")


def verify_executed_refs(task, version, *, approval_version=APPROVAL_VERSION, mode="--recover-plan-ready", images=(IMAGE, AMD64_IMAGE)):
    c, = task["containers"]
    require(int(task["maxRetries"]) == 0 and c["args"][-1] == mode
            and c["image"] in images,
            "Executed recovery task options differ")
    for key, secret, version in (("PBOS_GITHUB_APP_WRITER_GRANT_JSON", readiness["SECRET"], checked_writer_version(version)),
                                ("PBOS_RECOVERY_APPROVAL_JSON", APPROVAL, approval_version)):
        matches = [e for e in c["env"] if e.get("name") == key]
        require(len(matches) == 1 and any(matches[0] == {"name": key, "valueSource": {"secretKeyRef": {
            "secret": prefix + secret, "version": version}}} for prefix in
            ("", "projects/pbos-genesis-staging/secrets/", "projects/211508256780/secrets/")),
            "Executed secret reference differs")


def failure_detail(execution):
    # Treat container log content as untrusted. Emit only known diagnostics from
    # this task, even when a secondary cleanup error followed the primary error.
    if not re.fullmatch(r"pbos-mb03-playbook-codex-[a-z0-9]+", execution):
        return "Execution identity unavailable"
    project = "pbos-genesis-staging"
    link = f"https://console.cloud.google.com/run/jobs/executions/details/us-west1/{execution}/logs?project={project}"
    query = (f'logName="projects/{project}/logs/run.googleapis.com%2Fstderr" AND resource.type="cloud_run_job" '
             f'AND resource.labels.location="us-west1" AND resource.labels.job_name="pbos-mb03-playbook-codex" '
             f'AND labels."run.googleapis.com/execution_name"="{execution}" AND jsonPayload.status="BLOCKED" '
             'AND jsonPayload.gate="MB03_PROTECTED_PLAYBOOK_CODEX_EXECUTION"')
    try:
        raw = subprocess.check_output(["gcloud", "logging", "read", query, "--project=" + project,
            "--limit=1", "--freshness=1h", "--format=value(jsonPayload.reason)"],
            stderr=subprocess.DEVNULL, text=True, timeout=15).strip()
        field = r"(?:PERSISTENCE|IMAGE|SESSION_STATUS|EXPIRY_UNAVAILABLE|EXPIRED|EXPIRY_AFTER_DEADLINE)"
        cause = rf"(?:Sandbox provisioning rejected: {field}(?:,{field})*|Vercel Sandbox lifecycle or image did not match the reviewed policy\.)"
        cleanup = r"(?: Remote worker cleanup also failed; reconcile the existing attempt\.| Signed disposal evidence could not be verified or retained\.)?"
        release = r"(?: Fenced lease release also failed; reconcile the existing attempt\.)?"
        if re.fullmatch(cause + cleanup + release, raw):
            return f"{raw} {link}"
    except (subprocess.SubprocessError, OSError):
        pass
    return "Inspect controller stderr for the first failure: " + link


def observe(resource, request, version, pause=time.sleep, *, verify=None, generation=GENERATION, executions=EXECUTIONS):
    print("Cloud Run execution:", resource, flush=True)
    for _ in range(160):
        info = request("GET", "/v2/" + resource)
        require(info["name"].split("/locations/")[-1] == resource.split("/locations/")[-1]
                and int(info["taskCount"]) == 1, "Recovery execution identity or task count differs")
        if (any(int(info.get(k, 0)) for k in ("failedCount", "retriedCount", "cancelledCount"))
                or any(c.get("type") == "Completed" and c.get("state") == "CONDITION_FAILED"
                       for c in info.get("conditions", []))):
            raise HandoffError("Recovery execution unsuccessful; reconcile only. " + failure_detail(resource.rsplit("/", 1)[-1]))
        if info.get("completionTime"):
            require(int(info.get("succeededCount", 0)) == 1, "Recovery success unconfirmed")
            (verify or verify_executed_refs)(info["template"], version)
            current = request("GET", JOB)
            require(current["uid"] == promotion["UID"] and int(current["generation"]) == int(current["observedGeneration"]) == generation and
                    readiness["history"](current) == (executions + 1, resource.split("/")[-1]), "Execution history changed")
            print("Single task completed; draft, receipts and independent certification still require verification.")
            return
        pause(5)
    raise ValueError("Recovery result inconclusive; reconcile only")


if __name__ == "__main__":
    mode, = sys.argv[1:]
    version = checked_writer_version(os.environ.get("RECOVERY_WRITER_VERSION"))
    if mode == "preflight":
        baseline(request_cloud, version)
        perms = {"run.jobs.runWithOverrides", "run.executions.get"}
        result = request_cloud("POST", JOB + ":testIamPermissions", {"permissions": sorted(perms)})
        require(perms.issubset(result.get("permissions", [])), "Missing protected caller permissions")
        receipts = verified_readiness_receipts(request_cloud, readiness["scoped_receipt"])
        print(json.dumps({"status": "RECOVERY_HANDOFF_PREFLIGHT_PASSED", **receipts,
                          "signedGeneration": GENERATION, "executionsBefore": EXECUTIONS, "missionSubmitted": False}))
    elif mode == "handoff":
        bound = binding(os.environ["GITHUB_RUN_ID"], os.environ["GITHUB_SHA"], version)
        require(os.environ["GITHUB_RUN_ATTEMPT"] == "1", "Repeated protected run")
        observe(submit(bound, int(os.environ["RECOVERY_BASELINE_TIME"]), request_cloud, gh_json), request_cloud, version)
    else:
        sys.exit("Unsupported recovery action")
