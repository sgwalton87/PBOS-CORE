"""One-time staging rollout of the published recovery controller. Never starts a job."""
import copy
import hashlib
import http.client
import json
import re
import runpy
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
BASE = HERE.parents[1] / "infra/mb03/job.signed-mission.review-only.yaml"
BASE_SHA = "68247231cff68c5315aeef2e950615fd9bbab25f69b1c8fb8e67a2f6e013e285"
MANIFEST_SHA = "816503c657ac78460ea753a96b976eb6fbe03020b4d1148fc962852932fbb5f6"
LIVE_SPEC_SHA = "c4783f9e5034b3cc1ac45490a5456ff5c099a22537892f946ceb89a764ee42b8"
IMAGE = "us-west1-docker.pkg.dev/pbos-genesis-staging/pbos-executor/mb03-playbook-controller@sha256:f6615396a91ec24df159f19d0c5a6d9c450bb52e0d28467b991d09d24564b296"
PACKAGE_BASELINE_SHA = "36fe2fd7a95a1c0fbae9d13b05ddecee83efdabaa12cacffa68b595feeb981a4"
PACKAGE_MANIFEST_SHA = "49e2e6f75ac2b362577339aa012b96f7be589c03f3a4a45c1811d8e802d5f390"
PACKAGE_IMAGE = "us-west1-docker.pkg.dev/pbos-genesis-staging/pbos-executor/mb03-playbook-controller@sha256:c743c6acaf42d0db6562900b6290b261794dae2a364c1895f929f03a15801971"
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


def render_recovery_container(spec):
    c = container(spec)
    c["image"] = IMAGE
    c["args"].append("--recover-plan-ready")


def reviewed_manifest():
    data = BASE.read_bytes()
    require(hashlib.sha256(data).hexdigest() == BASE_SHA, "Reviewed source template changed")
    job = json.loads(subprocess.check_output(
        ["ruby", "-EUTF-8", "-ryaml", "-rjson", "-e", "puts JSON.generate(YAML.safe_load(STDIN.read))"], input=data))
    render_recovery_container(job["spec"])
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
    ready, = [c for c in status["conditions"] if c["type"] == "Ready"]
    if generation == 34:
        require(ready.get("status") == "False" and ready.get("reason") == "SecretsAccessCheckFailed"
                and ready.get("message", "").endswith(
                    "Secret projects/211508256780/secrets/mb03-staging-writer-grant/versions/1 was not found"),
                "Unexpected baseline readiness condition")
    else:
        require(ready["status"] == "True", "Job is not ready: " + str(ready.get("reason", "unknown")))


def effective_spec(spec):
    # gcloud's client annotations may disappear when the reviewed manifest is applied via REST.
    result = copy.deepcopy(spec)
    annotations = result["template"].setdefault("metadata", {}).setdefault("annotations", {})
    for key in ("run.googleapis.com/client-name", "run.googleapis.com/client-version"):
        annotations.pop(key, None)
    return result


def promote(mode, request, pause=time.sleep):
    require(mode in ("--preview", "--apply"), "Unknown rollout mode")
    manifest = reviewed_manifest()
    live = request("GET", ENDPOINT)
    lifecycle(live, 34)
    encoded = json.dumps(live["spec"], sort_keys=True, separators=(",", ":")).encode()
    require(hashlib.sha256(encoded).hexdigest() == LIVE_SPEC_SHA, "Existing job spec drift")
    expected = effective_spec(live["spec"])
    env = container(expected)["env"]
    writer = {"name": "PBOS_GITHUB_APP_WRITER_GRANT_JSON", "valueFrom": {
        "secretKeyRef": {"name": "mb03-staging-writer-grant", "key": "1"}}}
    require([entry for entry in env if entry["name"] == writer["name"]] == [writer],
            "Expected exactly the disabled version 1 writer binding")
    env.remove(writer)
    return apply_reviewed(mode, request, pause, live, manifest, expected, lifecycle, 34)


def package_lifecycle(job, generation):
    meta, status = job["metadata"], job["status"]
    require(meta["name"] == JOB and meta["uid"] == UID and meta["namespace"] == "211508256780"
            and meta.get("resourceVersion") and int(meta["generation"]) == generation
            and int(status["observedGeneration"]) == generation, "Signed job identity or generation changed")
    last = status["latestCreatedExecution"]
    require(int(status["executionCount"]) == 31 and last["name"] == JOB + "-22slb"
            and last["completionStatus"] == "EXECUTION_FAILED", "Signed execution history changed")
    ready, = [condition for condition in status["conditions"] if condition["type"] == "Ready"]
    require(ready.get("status") == "True", "Signed job is not ready")


def package_manifest(live):
    package_lifecycle(live, 37)
    spec = copy.deepcopy(live["spec"])
    baseline = json.dumps(spec, sort_keys=True, separators=(",", ":")).encode()
    require(hashlib.sha256(baseline).hexdigest() == PACKAGE_BASELINE_SHA, "Signed job spec drift")
    container(spec)["image"] = PACKAGE_IMAGE
    manifest = {"apiVersion": "run.googleapis.com/v1", "kind": "Job", "metadata": {"name": JOB}, "spec": spec}
    encoded = (json.dumps(manifest, sort_keys=True, separators=(",", ":")) + "\n").encode()
    require(hashlib.sha256(encoded).hexdigest() == PACKAGE_MANIFEST_SHA, "Image-only manifest digest mismatch")
    return manifest


def promote_package(mode, request, pause=time.sleep):
    require(mode in ("--preview", "--apply"), "Unknown rollout mode")
    live = request("GET", ENDPOINT)
    manifest = package_manifest(live)
    return apply_reviewed(mode, request, pause, live, manifest, effective_spec(manifest["spec"]), package_lifecycle, 37)


def require_replaceable_metadata(meta):
    require(set(meta.get("labels", {})) <= {"cloud.googleapis.com/location", "run.googleapis.com/lastUpdatedTime"}
            and set(meta.get("annotations", {})) <= {"run.googleapis.com/client-name", "run.googleapis.com/client-version",
            "run.googleapis.com/creator", "run.googleapis.com/lastModifier", "run.googleapis.com/operation-id"},
            "Additional job metadata would be lost")


def apply_reviewed(mode, request, pause, live, manifest, expected, check_lifecycle, generation, *, endpoint=ENDPOINT):
    meta = live["metadata"]
    require_replaceable_metadata(meta)
    manifest["metadata"].update(namespace=meta["namespace"], resourceVersion=meta["resourceVersion"])
    preview = request("PUT", endpoint + "?dryRun=all", manifest)
    require(effective_spec(preview["spec"]) == expected, "Server preview changed other task settings")
    if mode == "--preview":
        current = request("GET", endpoint)
        check_lifecycle(current, generation)
        require(current["metadata"]["resourceVersion"] == meta["resourceVersion"], "Job changed during preview")
        return "SERVER_PREVIEW_VERIFIED"
    # Compare-and-swap using the original resourceVersion. Never retry the write.
    try:
        request("PUT", endpoint, manifest)
    except (OSError, http.client.HTTPException, json.JSONDecodeError, UnicodeDecodeError):
        # A lost response can follow a committed write. Reconcile with GET only.
        pass
    for _ in range(30):
        current = request("GET", endpoint)
        require(int(current["metadata"]["generation"]) in (generation, generation + 1), "Concurrent rollout detected")
        conditions = current["status"].get("conditions", [])
        ready = next((c.get("status") for c in conditions if c["type"] == "Ready"), None)
        if int(current["status"].get("observedGeneration", 0)) == generation + 1 and ready in ("True", "False"):
            check_lifecycle(current, generation + 1)
            require(effective_spec(current["spec"]) == expected, "Deployed task differs from reviewed rollout")
            return "RECOVERY_CONTROLLER_DEPLOYED"
        pause(2)
    raise ValueError("Update not confirmed; inspect existing job before further action")


def writer_validation_request(job, version, *, generation=35, image=IMAGE, executions=29, previous=PREVIOUS):
    """Build a validation-only Cloud Run v2 request. No credential or signature is read."""
    require(re.fullmatch(r"[1-9][0-9]{0,18}", version) and version != "1",
            "Select an exact numbered writer version after revoked version 1")
    require(job["uid"] == UID and int(job["generation"]) == int(job["observedGeneration"]) == generation
            and job["terminalCondition"]["state"] == "CONDITION_SUCCEEDED" and job["etag"]
            and int(job["executionCount"]) == executions and job["latestCreatedExecution"]["name"].split("/")[-1] == previous,
            "Recovery controller identity, readiness, or execution history changed")
    task = job["template"]["template"]
    c, = task["containers"]
    require(c["image"] == image and c["args"][-1] == "--recover-plan-ready"
            and not any(v["name"] in ("PBOS_GITHUB_APP_WRITER_GRANT_JSON", "PBOS_RECOVERY_APPROVAL_JSON")
                        for v in c["env"]), "Unexpected permanent recovery bindings")
    env = {"name": "PBOS_GITHUB_APP_WRITER_GRANT_JSON",
           "valueSource": {"secretKeyRef": {"secret": "mb03-staging-writer-grant", "version": version}}}
    override = {"env": [env]}
    if c.get("name"):
        override["name"] = c["name"]
    return {"validateOnly": True, "etag": job["etag"], "overrides": {"containerOverrides": [override]}}


if __name__ == "__main__":
    # Reuse the existing non-retrying, authenticated staging HTTP transport.
    request = runpy.run_path(str(HERE / "verify-existing-readiness.py"))["cloud_request"]
    if sys.argv[1:2] == ["--render-writer-validation"]:
        version, = sys.argv[2:]
        job = request("GET", f"/v2/projects/pbos-genesis-staging/locations/us-west1/jobs/{JOB}")
        print(json.dumps(writer_validation_request(job, version)))
    elif sys.argv[1:2] == ["--verified-package"]:
        mode, = sys.argv[2:]
        print(json.dumps({"result": promote_package(mode, request), "manifestSha256": PACKAGE_MANIFEST_SHA,
                          "job": JOB}))
    else:
        mode, = sys.argv[1:]
        print(json.dumps({"result": promote(mode, request), "manifestSha256": MANIFEST_SHA, "job": JOB}))
