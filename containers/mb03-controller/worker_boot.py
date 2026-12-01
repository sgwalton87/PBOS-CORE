"""One image-only staging readiness update and one boot override. No signed job API."""
import copy
import hashlib
import json
import re
from pathlib import Path

IMAGE = ("us-west1-docker.pkg.dev/pbos-genesis-staging/pbos-executor/mb03-playbook-controller"
         "@sha256:808d3fc324baa471b7bbf6b990766f0bf7732f9ae99212f571544aa2ddf6a45f")
INDEX = Path(__file__).resolve().parents[2] / "infra/mb03/worker-boot-controller.index.json"
FAILED_BOOT = "pbos-mb03-playbook-readiness-nfkwl"
BASE_GENERATION = 8
BASE_COUNT = 9
BEFORE_SPEC = "9783ea38b63d65c99a30bbc76eae243bdef3037b020c7bda8fc50498fa0ef546"
AFTER_SPEC = "13720790fb13f8f438cd86a3d00cb089bd73251bc5b3acdbbf9705fe5865b816"
AFTER_TEMPLATE = "f702d08a930e8a712c44b2b1c1a0ccb3dc1e93bb7b9b49d6f1d8d94f23cbb077"
ARGS = ["./node_modules/.bin/tsx", "pbos/tools/mb03-protected-playbook-codex.ts", "--verify-worker-image-boot"]
WORKER = ("vcr.vercel.com/pbos-genesis/the-playbook/pbos-mb03-playbook-worker"
          "@sha256:16f0f932bf78ae440ba00f5e1541bfa056740fe6b7013886e1bc1131f5572e95")


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def check_template(job, r):
    r["require"](job["uid"] == r["UID"] and int(job["generation"]) == int(job["observedGeneration"]) == BASE_GENERATION + 1
                 and not job.get("reconciling") and job["terminalCondition"]["state"] == "CONDITION_SUCCEEDED"
                 and digest(job["template"]) == AFTER_TEMPLATE, "Boot readiness job differs from approved successor")


def verify_successor(job, r, request, receipt):
    check_template(job, r)
    count, execution = r["history"](job)
    require = r["require"]
    require(count == BASE_COUNT + 1 and execution not in (FAILED_BOOT, r["COMPLETED_WRITER"], r["JOB"] + "-5jh5m"), "Unexpected boot execution history")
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
                and int(status["executionCount"]) == BASE_COUNT and last["name"] == FAILED_BOOT
                and last["completionStatus"] == "EXECUTION_FAILED"
                and any(c["type"] == "Ready" and c["status"] == "True" for c in status["conditions"]),
                "Readiness baseline moved; reconcile only")

    live = request("GET", r["V1"])
    lifecycle(live, BASE_GENERATION)
    spec = copy.deepcopy(live["spec"])
    require(digest(spec) == BEFORE_SPEC, "Existing readiness spec changed")
    h.promotion["container"](spec)["image"] = IMAGE
    require(digest(spec) == AFTER_SPEC, "Unexpected image-only readiness spec")
    r["common"]["execution_image"](IMAGE, INDEX)
    # Read the two historical receipts through the existing protected view before consuming a run.
    h.historical_readiness_receipts(request, receipt)
    needed = {"run.jobs.update", "run.jobs.runWithOverrides", "run.executions.get"}
    permissions = request("POST", r["V2"] + ":testIamPermissions", {"permissions": sorted(needed)})
    require(needed.issubset(permissions.get("permissions", [])), "Boot caller permissions unavailable")
    manifest = {"apiVersion": "run.googleapis.com/v1", "kind": "Job", "metadata": {"name": r["JOB"]}, "spec": spec}
    h.promotion["apply_reviewed"]("--apply", request, pause, live, manifest, spec, lifecycle, BASE_GENERATION, endpoint=r["V1"])
    job = request("GET", r["V2"])
    check_template(job, r)
    require(r["history"](job) == (BASE_COUNT, FAILED_BOOT) and job.get("etag"), "History moved before boot")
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
        if history == (BASE_COUNT + 1, execution):
            return verify_successor(live, r, request, receipt)
        require(history == (BASE_COUNT, FAILED_BOOT), "Another readiness execution intervened")
        pause(2)
    raise ValueError("Boot execution was submitted; reconcile only")


if __name__ == "__main__":
    import time
    import recovery_handoff as handoff

    print(json.dumps(run_once(handoff, handoff.request_cloud, handoff.readiness["scoped_receipt"], time.sleep)))
