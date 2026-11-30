"""One-time staging rollout of the published recovery controller. Never starts a job."""
import copy
import hashlib
import http.client
import json
import runpy
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
BASE = HERE.parents[1] / "infra/mb03/job.signed-mission.review-only.yaml"
BASE_SHA = "68247231cff68c5315aeef2e950615fd9bbab25f69b1c8fb8e67a2f6e013e285"
MANIFEST_SHA = "6163589497a9b95e1a9320de8dac354bf1bd412d309e23102eb255edd2e60c0a"
LIVE_SPEC_SHA = "9fe3ec46c4c3269ace42d9a4bc64fbb3295c70f68bc3b4a5d99ae09f9c94d087"
IMAGE = "us-west1-docker.pkg.dev/pbos-genesis-staging/pbos-executor/mb03-playbook-controller@sha256:f6615396a91ec24df159f19d0c5a6d9c450bb52e0d28467b991d09d24564b296"
JOB = "pbos-mb03-playbook-codex"
UID = "573e3868-7259-4621-bae3-329ebbb44079"
PREVIOUS = JOB + "-zt4pd"
ENDPOINT = "/apis/run.googleapis.com/v1/namespaces/pbos-genesis-staging/jobs/" + JOB


def require(ok, message):
    if not ok:
        raise ValueError(message)


def container(spec):
    only, = spec["template"]["spec"]["template"]["spec"]["containers"]
    return only


def apply_changes(spec):
    c = container(spec)
    c["image"] = IMAGE
    c["args"].append("--recover-plan-ready")
    c["env"].append({"name": "PBOS_GITHUB_APP_WRITER_GRANT_JSON", "valueFrom": {
        "secretKeyRef": {"name": "mb03-staging-writer-grant", "key": "1"}}})


def reviewed_manifest():
    data = BASE.read_bytes()
    require(hashlib.sha256(data).hexdigest() == BASE_SHA, "Reviewed source template changed")
    job = json.loads(subprocess.check_output(
        ["ruby", "-EUTF-8", "-ryaml", "-rjson", "-e", "puts JSON.generate(YAML.safe_load(STDIN.read))"], input=data))
    apply_changes(job["spec"])
    encoded = (json.dumps(job, indent=2) + "\n").encode()
    require(hashlib.sha256(encoded).hexdigest() == MANIFEST_SHA, "Reviewed manifest changed")
    return job


def lifecycle(job, generation):
    meta, status = job["metadata"], job["status"]
    require(meta["name"] == JOB and meta["uid"] == UID and meta.get("resourceVersion")
            and int(meta["generation"]) == int(status["observedGeneration"]) == generation,
            "Unexpected job identity or generation")
    last = status["latestCreatedExecution"]
    require(int(status["executionCount"]) == 29 and last["name"] == PREVIOUS
            and last["completionStatus"] == "EXECUTION_SUCCEEDED", "Execution history changed")
    require(any(c["type"] == "Ready" and c["status"] == "True" for c in status["conditions"]),
            "Job is not ready")


def effective_spec(spec):
    # gcloud's client annotations may disappear when the reviewed manifest is applied via REST.
    result = copy.deepcopy(spec)
    annotations = result["template"]["metadata"]["annotations"]
    for key in ("run.googleapis.com/client-name", "run.googleapis.com/client-version"):
        annotations.pop(key, None)
    return result


def promote(mode, request, pause=time.sleep):
    require(mode in ("--preview", "--apply"), "Unknown rollout mode")
    manifest = reviewed_manifest()
    live = request("GET", ENDPOINT)
    lifecycle(live, 33)
    encoded = json.dumps(live["spec"], sort_keys=True, separators=(",", ":")).encode()
    require(hashlib.sha256(encoded).hexdigest() == LIVE_SPEC_SHA, "Existing job spec drift")
    meta = live["metadata"]
    require(set(meta.get("labels", {})) <= {"cloud.googleapis.com/location", "run.googleapis.com/lastUpdatedTime"}
            and set(meta.get("annotations", {})) <= {"run.googleapis.com/client-name", "run.googleapis.com/client-version",
            "run.googleapis.com/creator", "run.googleapis.com/lastModifier", "run.googleapis.com/operation-id"},
            "Additional job metadata would be lost")
    manifest["metadata"].update(namespace=meta["namespace"], resourceVersion=meta["resourceVersion"])
    expected = effective_spec(live["spec"])
    apply_changes(expected)
    preview = request("PUT", ENDPOINT + "?dryRun=all", manifest)
    require(effective_spec(preview["spec"]) == expected, "Server preview changed other task settings")
    if mode == "--preview":
        current = request("GET", ENDPOINT)
        lifecycle(current, 33)
        require(current["metadata"]["resourceVersion"] == meta["resourceVersion"], "Job changed during preview")
        return "SERVER_PREVIEW_VERIFIED"
    # Compare-and-swap using the original resourceVersion. Never retry the write.
    try:
        request("PUT", ENDPOINT, manifest)
    except (OSError, http.client.HTTPException):
        # A lost response can follow a committed write. Reconcile with GET only.
        pass
    for _ in range(30):
        current = request("GET", ENDPOINT)
        require(int(current["metadata"]["generation"]) in (33, 34), "Concurrent rollout detected")
        conditions = current["status"].get("conditions", [])
        ready = next((c.get("status") for c in conditions if c["type"] == "Ready"), None)
        if int(current["status"].get("observedGeneration", 0)) == 34 and ready in ("True", "False"):
            lifecycle(current, 34)
            require(effective_spec(current["spec"]) == expected, "Deployed task differs from reviewed rollout")
            return "RECOVERY_CONTROLLER_DEPLOYED"
        pause(2)
    raise ValueError("Update not confirmed; inspect existing job before further action")


if __name__ == "__main__":
    mode, = sys.argv[1:]
    # Reuse the existing non-retrying, authenticated staging HTTP transport.
    request = runpy.run_path(str(HERE / "verify-existing-readiness.py"))["cloud_request"]
    print(json.dumps({"result": promote(mode, request), "manifestSha256": MANIFEST_SHA, "job": JOB}))
