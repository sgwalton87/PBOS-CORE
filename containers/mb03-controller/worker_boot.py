"""One image-only staging readiness update and one boot override. No signed job API."""
import copy
import hashlib
import json
import re
from pathlib import Path

IMAGE = ("us-west1-docker.pkg.dev/pbos-genesis-staging/pbos-executor/mb03-playbook-controller"
         "@sha256:47c824a221dc66d8489e61a0ee1c9a4eaf8bb2231da0ff4eac15b1dcb1413a65")
INDEX = Path(__file__).resolve().parents[2] / "infra/mb03/worker-boot-controller.index.json"
PREVIOUS = "pbos-mb03-playbook-readiness-5jh5m"
BEFORE_SPEC = "57fdf85b6a4618f7aa1d74f10ad5fd14c19ae7a5113b9f983e47ec27131bf3d8"
AFTER_SPEC = "d6d4e30d881fa1fd2a886f1a424f4ab3f420682f1a8d4f798336f84b57927253"
AFTER_TEMPLATE = "fd1f3373775ef23c520d5ea8b7db395aaada447befe13f4a7fd4e1e3df1e7804"
ARGS = ["./node_modules/.bin/tsx", "pbos/tools/mb03-protected-playbook-codex.ts", "--verify-worker-image-boot"]
WORKER = ("vcr.vercel.com/pbos-genesis/the-playbook/pbos-mb03-playbook-worker"
          "@sha256:16f0f932bf78ae440ba00f5e1541bfa056740fe6b7013886e1bc1131f5572e95")


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def check_template(job, r):
    r["require"](job["uid"] == r["UID"] and int(job["generation"]) == int(job["observedGeneration"]) == 7
                 and not job.get("reconciling") and job["terminalCondition"]["state"] == "CONDITION_SUCCEEDED"
                 and digest(job["template"]) == AFTER_TEMPLATE, "Boot readiness job differs from approved successor")


def verify_successor(job, r, request, receipt):
    check_template(job, r)
    count, execution = r["history"](job)
    require = r["require"]
    require(count == 8 and execution not in (PREVIOUS, r["COMPLETED_WRITER"]), "Unexpected boot execution history")
    task = r["completed_task"](execution, request)
    expected = copy.deepcopy(job["template"]["template"])
    container, = expected["containers"]
    child = r["common"]["execution_image"](IMAGE, INDEX)
    actual, = task["containers"]
    require(actual["image"] in (IMAGE, child), "Boot task did not use the reviewed image")
    container.update(image=actual["image"], args=ARGS)
    require(task == expected, "Unexpected boot execution overrides or task configuration")
    fields = {"status": "WORKER_IMAGE_BOOT_VERIFIED", "execution": execution, "missionExecuted": False,
              "secretVersion": 1, "projectId": "prj_1zGe3VEqWFxaBgxRfKYPI9hafyg9",
              "teamId": "team_uEIqx3HHy04a9D2ePf3NwRdl", "image": WORKER,
              "command": "/bin/true", "exitCode": 0, "teardown": "stopped"}
    return receipt(execution, fields)


def run_once(h, request, receipt, pause):
    r = h.readiness
    require = r["require"]

    def lifecycle(live, generation):
        meta, status = live["metadata"], live["status"]
        last = status["latestCreatedExecution"]
        require(meta["name"] == r["JOB"] and meta["uid"] == r["UID"] and meta["namespace"] == "211508256780"
                and meta.get("resourceVersion") and int(meta["generation"]) == int(status["observedGeneration"]) == generation
                and int(status["executionCount"]) == 7 and last["name"] == PREVIOUS
                and last["completionStatus"] == "EXECUTION_SUCCEEDED"
                and any(c["type"] == "Ready" and c["status"] == "True" for c in status["conditions"]),
                "Readiness baseline moved; reconcile only")

    live = request("GET", r["V1"])
    lifecycle(live, 6)
    spec = copy.deepcopy(live["spec"])
    require(digest(spec) == BEFORE_SPEC, "Existing readiness spec changed")
    h.promotion["container"](spec)["image"] = IMAGE
    require(digest(spec) == AFTER_SPEC, "Unexpected image-only readiness spec")
    r["common"]["execution_image"](IMAGE, INDEX)
    # Read the two historical receipts through the existing protected view before consuming a run.
    h.verified_readiness_receipts(request, receipt)
    needed = {"run.jobs.update", "run.jobs.runWithOverrides", "run.executions.get"}
    permissions = request("POST", r["V2"] + ":testIamPermissions", {"permissions": sorted(needed)})
    require(needed.issubset(permissions.get("permissions", [])), "Boot caller permissions unavailable")
    manifest = {"apiVersion": "run.googleapis.com/v1", "kind": "Job", "metadata": {"name": r["JOB"]}, "spec": spec}
    h.promotion["apply_reviewed"]("--apply", request, pause, live, manifest, spec, lifecycle, 6, endpoint=r["V1"])
    job = request("GET", r["V2"])
    check_template(job, r)
    require(r["history"](job) == (7, PREVIOUS) and job.get("etag"), "History moved before boot")
    # One POST, no retry even if the response is lost. No secret or environment override.
    override = {"args": ARGS}
    name = job["template"]["template"]["containers"][0].get("name")
    if name:
        override["name"] = name
    result = request("POST", r["V2"] + ":run", {"etag": job["etag"], "overrides": {"containerOverrides": [override]}})
    resource = result.get("metadata", {}).get("name") or result.get("response", {}).get("name")
    require("error" not in result and isinstance(resource, str) and re.fullmatch(
        r["common"]["LOCATION_PATTERN"] + "/jobs/" + r["JOB"] + "/executions/" + r["JOB"] + "-[a-z0-9]+", resource),
        "Missing boot execution identity; reconcile only")
    execution = resource.split("/")[-1]
    print("Boot execution:", execution, flush=True)
    for _ in range(60):
        live = request("GET", r["V2"])
        check_template(live, r)
        history = r["history"](live)
        if history == (8, execution):
            return verify_successor(live, r, request, receipt)
        require(history == (7, PREVIOUS), "Another readiness execution intervened")
        pause(2)
    raise ValueError("Boot execution was submitted; reconcile only")


if __name__ == "__main__":
    import time
    import recovery_handoff as handoff

    print(json.dumps(run_once(handoff, handoff.request_cloud, handoff.readiness["scoped_receipt"], time.sleep)))
