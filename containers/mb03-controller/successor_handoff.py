"""One image-only rollout or one separate, owner-confirmed terminal successor. No retry."""
import copy
import hashlib
from pathlib import Path
from urllib.parse import quote, urlsplit

import writer_custodian as writer
import json
import os
import re
import sys
import time

import recovery_handoff as h
import continuation_review as continuation
import terminal_successor as terminal
from writer_handoff import HandoffError, require, approved_step, recovery_controller_args, timestamp

PACKET = json.loads((h.HERE.parents[1] / "infra/mb03/mission-001-continuation-review.json").read_text())
DECISION = "a237997d338592f635826878c3b9b7763adbaf90ca68429175e3a89f92e56ec4"
REGION = "us-west1"
NAME = "Mission 001 reviewed continuation"
PRECHECK = "Verify successor controller and prior receipts"
WAIT = "Await successor signature and owner nonce"
WRITER, APPROVAL = "13", "5"
DEPLOYED_IMAGE_SOURCE = "87fffbf53221cf4d6dc567d9a3f3803150a68137"
DEPLOYED_DIGEST = "sha256:5e45b6e393dba7ecb666fc7a7d9236b933731d3f13e9c0777fd085b14621e94f"
PRE_ROLLOUT_GENERATION, DEPLOYED_GENERATION, EXECUTIONS = 39, 40, 33
PREDECESSOR_PATH = h.promotion["ENDPOINT"].rsplit("/jobs/", 1)[0] + "/executions/" + continuation.EXECUTION


def checksum(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def checked_image(digest):
    require(isinstance(digest, str) and re.fullmatch(r"sha256:[0-9a-f]{64}", digest), "Exact controller digest required")
    return h.CONTROLLER.split("@")[0] + "@" + digest


def binding(run, sha, version, image):
    require(version == WRITER and image == DEPLOYED_DIGEST
            and PACKET["executionAuthorized"] is False and PACKET["status"] == "READY_FOR_POLICY_REVIEW"
            and PACKET["decisionSha256"] == checksum(PACKET["decision"]) == DECISION,
            "Unreviewed successor binding")
    return {**h.binding(run, sha, version), "approvalVersion": APPROVAL, "scopeDigest": DECISION,
            "controllerDigest": image, "generation": DEPLOYED_GENERATION}


def approved(bound, reserve=0, *, return_deadline=False):
    return approved_step(bound, job_name=NAME, step=WAIT, baseline=PRECHECK,
                         window=12 * 60 - reserve, return_deadline=return_deadline)


def check_configuration(job, generation, image):
    meta, status = job["metadata"], job["status"]
    require(meta.get("labels", {}).get("cloud.googleapis.com/location") == REGION,
            "Signed controller region differs")
    require(meta["name"] == terminal.JOB and meta["uid"] == h.promotion["UID"] and meta["namespace"] == "211508256780"
            and meta.get("resourceVersion") and int(meta["generation"]) == int(status["observedGeneration"]) == generation
            and [c["status"] for c in status["conditions"] if c["type"] == "Ready"] == ["True"],
            "Signed controller identity, generation or readiness changed")
    spec = copy.deepcopy(job["spec"])
    container = h.promotion["container"](spec)
    require(container["image"] == image, "Controller image differs")
    container["image"] = h.IMAGE
    require(checksum(spec) == h.SPEC_HASH, "Signed controller spec changed beyond image")


def check_job(job, generation, image):
    check_configuration(job, generation, image)
    status = job["status"]
    last = status["latestCreatedExecution"]
    require(status["executionCount"] == EXECUTIONS and last["name"] == continuation.EXECUTION
            and last["completionStatus"] == "EXECUTION_FAILED", "Signed controller execution history changed")


# System event emitted at the end of the reviewed generation-40 replacement.
ROLLOUT_LOG = f"projects/{terminal.PROJECT}/logs/cloudaudit.googleapis.com%2Fsystem_event"
ROLLOUT_EVENT = "1mdo0ea8rfi"
ROLLOUT_TIME = "2026-12-02T18:42:53.432847Z"


def inspect_deployed_rollout(cloud=terminal.cloud):
    query = f'logName="{ROLLOUT_LOG}" AND insertId="{ROLLOUT_EVENT}" AND timestamp="{ROLLOUT_TIME}"'
    events = json.loads(cloud("logging", "read", query, "--format=json", "--limit=2"))
    require(len(events) == 1, "Expected exactly one staging replacement audit record")
    record, = events
    audit, resource = record["protoPayload"], record["resource"]
    require(record["logName"] == ROLLOUT_LOG and record["insertId"] == ROLLOUT_EVENT and record["timestamp"] == ROLLOUT_TIME
            and resource["type"] == "cloud_run_job" and resource["labels"] == {
                "job_name": terminal.JOB, "location": REGION, "project_id": terminal.PROJECT}
            and audit["serviceName"] == "run.googleapis.com" and audit["methodName"] == "/Jobs.ReplaceJob"
            and audit["resourceName"] == f"namespaces/{terminal.PROJECT}/jobs/{terminal.JOB}"
            and audit.get("status", {}).get("code", 0) == 0, "Unexpected staging rollout audit identity or outcome")
    image = checked_image(DEPLOYED_DIGEST)
    check_job(audit["response"], DEPLOYED_GENERATION, image)
    current = json.loads(cloud("run", "jobs", "describe", terminal.JOB, f"--region={REGION}", "--format=json"))
    check_configuration(current, DEPLOYED_GENERATION, image)
    status = current["status"]
    count, latest = status["executionCount"], status["latestCreatedExecution"]
    require(type(count) is int and count >= EXECUTIONS and isinstance(latest["name"], str)
            and latest["name"].startswith(terminal.JOB + "-"), "Invalid current execution history")
    if count == EXECUTIONS:
        check_job(current, DEPLOYED_GENERATION, image)
    else:
        require(latest["name"] != continuation.EXECUTION, "Execution count advanced without a new execution identity")
    return {"status": "ROLLOUT_CONFIGURATION_VERIFIED", "job": terminal.JOB, "jobUid": current["metadata"]["uid"],
            "region": REGION, "generation": DEPLOYED_GENERATION, "digest": DEPLOYED_DIGEST,
            "auditEvent": ROLLOUT_EVENT, "completedAt": ROLLOUT_TIME, "countAtRollout": EXECUTIONS,
            "currentCount": count, "latestExecution": latest["name"], "missionAuthorized": False}


def preview_rehearsal_image_transition(job, execution, candidate_core, candidate_digest):
    """Bind an image-only proposal to local provider snapshots for independent review."""
    before = checked_image(DEPLOYED_DIGEST)
    after = checked_image(candidate_digest)
    require(isinstance(candidate_core, str) and re.fullmatch(r"[0-9a-f]{40}", candidate_core)
            and candidate_core != DEPLOYED_IMAGE_SOURCE and after not in (before, h.IMAGE, continuation.IMAGE),
            "New candidate Core commit and controller image are required")
    check_configuration(job, DEPLOYED_GENERATION, before)
    meta, status = job["metadata"], job["status"]
    latest, count = status["latestCreatedExecution"], status["executionCount"]
    name, outcome = latest["name"], latest["completionStatus"]
    require(type(count) is int and count >= EXECUTIONS
            and re.fullmatch(re.escape(terminal.JOB) + r"-[a-z0-9]+", name)
            and outcome in ("EXECUTION_SUCCEEDED", "EXECUTION_FAILED", "EXECUTION_CANCELLED"),
            "Latest signed controller execution is missing or still active")
    execution_meta, execution_status = execution["metadata"], execution["status"]
    labels = execution_meta["labels"]
    expected_generation = PRE_ROLLOUT_GENERATION if count == EXECUTIONS else DEPLOYED_GENERATION
    require(execution["kind"] == "Execution" and execution_meta["name"] == name
            and execution_meta["namespace"] == meta["namespace"]
            and re.fullmatch(r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}", execution_meta["uid"])
            and labels["run.googleapis.com/job"] == terminal.JOB and labels["run.googleapis.com/jobUid"] == meta["uid"]
            and labels["cloud.googleapis.com/location"] == REGION
            and labels["run.googleapis.com/jobGeneration"] == str(expected_generation),
            "Execution export does not match the signed controller's latest execution")
    expected_status = "True" if outcome == "EXECUTION_SUCCEEDED" else "False"
    completed_at = execution_status.get("completionTime")
    require(isinstance(completed_at, str) and bool(completed_at) and int(execution_status.get("runningCount", 0)) == 0
            and [c["status"] for c in execution_status["conditions"] if c["type"] == "Completed"] == [expected_status],
            "Latest signed controller execution has no matching terminal status")
    timestamp(completed_at)
    if count == EXECUTIONS:
        check_job(job, DEPLOYED_GENERATION, before)
        continuation.check_closed_execution(execution)
    else:
        require(name != continuation.EXECUTION, "Execution count advanced without a new execution identity")

    desired_spec = copy.deepcopy(job["spec"])
    h.promotion["container"](desired_spec)["image"] = after
    plan = {
        "schema": "pbos.mb03.rehearsal-image-transition.v1",
        "project": terminal.PROJECT, "region": REGION, "job": terminal.JOB, "jobUid": meta["uid"],
        "generation": DEPLOYED_GENERATION, "resourceVersion": meta["resourceVersion"],
        "executionCount": count, "latestExecution": name, "latestExecutionUid": execution_meta["uid"],
        "latestExecutionStatus": outcome, "latestExecutionCompletedAt": completed_at,
        "latestExecutionSha256": checksum(execution),
        "currentImage": before, "candidateImage": after, "candidateCore": candidate_core,
        "currentSpecSha256": checksum(job["spec"]), "candidateSpecSha256": checksum(desired_spec),
    }
    return {"status": "IMAGE_TRANSITION_PREVIEW", "plan": plan, "planSha256": checksum(plan), "missionAuthorized": False}


def rollout(request, image, mode):
    desired = checked_image(image)
    require(desired not in (h.IMAGE, continuation.IMAGE) and mode in ("--preview", "--apply"), "Successor rollout scope")
    live = request("GET", h.promotion["ENDPOINT"])
    check_job(live, PRE_ROLLOUT_GENERATION, continuation.IMAGE)
    continuation.check_closed_execution(request("GET", PREDECESSOR_PATH))
    spec = copy.deepcopy(live["spec"])
    h.promotion["container"](spec)["image"] = desired
    manifest = {"apiVersion": "run.googleapis.com/v1", "kind": "Job", "metadata": {"name": terminal.JOB}, "spec": spec}
    return h.promotion["apply_reviewed"](mode, request, time.sleep, live, manifest, h.promotion["effective_spec"](spec),
        lambda job, gen: check_job(job, gen, desired if gen == DEPLOYED_GENERATION else continuation.IMAGE),
        PRE_ROLLOUT_GENERATION)


def baseline(request, bound, nonce=None):
    image = checked_image(bound["controllerDigest"])
    check_job(request("GET", h.promotion["ENDPOINT"]), DEPLOYED_GENERATION, image)
    continuation.check_closed_execution(request("GET", PREDECESSOR_PATH))
    job = request("GET", h.JOB)
    require(not job.get("reconciling"), "Signed controller is reconciling")
    preview = h.promotion["writer_validation_request"](job, bound["version"], generation=DEPLOYED_GENERATION, image=image,
                                                      executions=EXECUTIONS, previous=continuation.EXECUTION)
    override, = preview["overrides"]["containerOverrides"]
    task = job["template"]["template"]
    require(int(job["template"]["taskCount"]) == 1 and int(task["maxRetries"]) == 0, "Unsafe task count or retries")
    override["args"] = recovery_controller_args(task["containers"][0]["args"], "--terminal-successor")
    override["env"].append({"name": "PBOS_RECOVERY_APPROVAL_JSON", "valueSource": {"secretKeyRef": {
        "secret": h.APPROVAL, "version": bound["approvalVersion"]}}})
    if nonce is not None:
        override["env"].append({"name": "PBOS_SUCCESSOR_OWNER_NONCE", "value": nonce})
    return {"etag": preview["etag"], "overrides": preview["overrides"]}


def require_unused_slot():
    parent = urlsplit(terminal.JOURNAL)
    name = parent.path[1:] + ".successor-2"
    path = "/storage/v1/b/" + parent.netloc + "/o/" + quote(name, safe="") + "?fields=generation"
    status, _ = writer.request("storage.googleapis.com", path, "GET", writer.preflight_access_token())
    require(status == 404, "Successor reservation present or unreadable; reconcile only")


def inspect_before_signing(image, read=terminal.gh):
    # The custodian can read both projects. The staging runner keeps its limited GitHub installation.
    observed = continuation.inspect(read=read, deployed_job_check=lambda job: check_job(job, DEPLOYED_GENERATION, checked_image(image)))
    require(observed == PACKET, "Terminal successor packet changed")


def main():
    if sys.argv[1:2] == ["--preview-rehearsal-image-transition"]:
        args = sys.argv[2:]
        if len(args) != 4:
            sys.exit("Usage: --preview-rehearsal-image-transition <job.json> <execution.json> <core-sha> <image-digest>")
        job_path, execution_path, candidate_core, candidate_digest = args
        try:
            job, execution = (json.loads(Path(path).read_text(encoding="utf-8")) for path in (job_path, execution_path))
            print(json.dumps(preview_rehearsal_image_transition(job, execution, candidate_core, candidate_digest), sort_keys=True))
        except HandoffError as error:
            sys.exit(str(error))
        except (KeyError, OSError, TypeError, ValueError, AttributeError):
            sys.exit("Image transition preview requires valid local job and execution exports")
        return
    mode, = sys.argv[1:]
    if mode == "--inspect-deployed-rollout":
        print(json.dumps(inspect_deployed_rollout()))
        return
    image = os.environ["SUCCESSOR_IMAGE"]
    if mode == "--deployed-image-source":
        require(image == DEPLOYED_DIGEST, "Expected generation-40 controller digest")
        print(DEPLOYED_IMAGE_SOURCE)
        return
    if mode in ("--preview", "--apply"):
        print(rollout(h.request_cloud, image, mode))
        return
    bound = binding(os.environ["GITHUB_RUN_ID"], os.environ["GITHUB_SHA"], os.environ["RECOVERY_WRITER_VERSION"], image)
    require(os.environ["GITHUB_RUN_ATTEMPT"] == "1", "Repeated protected run")
    if mode == "preflight":
        baseline(h.request_cloud, bound)
        perms = {"run.jobs.runWithOverrides", "run.executions.get"}
        require(perms.issubset(h.request_cloud("POST", h.JOB + ":testIamPermissions",
                {"permissions": sorted(perms)}).get("permissions", [])), "Missing protected caller permission")
        print(json.dumps(h.verified_readiness_receipts(h.request_cloud, h.readiness["scoped_receipt"])))
        return
    require(mode == "handoff", "Unsupported successor operation")
    submitted = {}
    def prepare(request, ticket):
        submitted.update(nonce=ticket["nonce"])
        return baseline(request, bound, ticket["nonce"])
    resource = h.submit(bound, int(os.environ["RECOVERY_BASELINE_TIME"]), h.request_cloud, h.gh_json,
                        prepare=prepare, previous=continuation.EXECUTION)
    def verify(task, version):
        h.verify_executed_refs(task, version, approval_version=APPROVAL, mode="--terminal-successor",
                               images=(checked_image(image), checked_image(os.environ["SUCCESSOR_AMD64"])))
        require([e for e in task["containers"][0]["env"] if e["name"] == "PBOS_SUCCESSOR_OWNER_NONCE"] ==
                [{"name": "PBOS_SUCCESSOR_OWNER_NONCE", "value": submitted["nonce"]}], "Executed owner nonce differs")
    h.observe(resource, h.request_cloud, WRITER, verify=verify, generation=DEPLOYED_GENERATION, executions=EXECUTIONS)


if __name__ == "__main__":
    main()
