"""Publish a reviewable manifest, update readiness only, or verify one real non-mission task."""
import hashlib
import json
import re
import runpy
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
common = runpy.run_path(str(HERE / "verify-existing-readiness.py"))
require = common["require"]
JOB, UID, V1, V2 = (common[k] for k in ("JOB", "UID", "V1", "V2"))
IMAGE = "us-west1-docker.pkg.dev/pbos-genesis-staging/pbos-executor/mb03-playbook-controller@sha256:"
MANIFEST_SHA = "4193f009fe11cd68e1f6742ac510546a50e28872bdb1d7737ecec6d831125de8"
REGISTRY_INDEX_SHA = "52c21720ebd9486332ca7fa8e473b7ebb8d396a7e30fbb68ece39f6c09626e0e"
MANIFEST = HERE.parents[1] / "infra/mb03/job.writer-readiness.review-only.yaml"
PREVIOUS = JOB + "-cmgds"
FAILED_START = JOB + "-x47gl"
COMPLETED_WRITER = JOB + "-7n7kz"
RECEIPT_VIEW = "mb03-writer-readiness-stdout"
SIGNED = "pbos-mb03-playbook-codex"
SIGNED_PATH = V2.rsplit("/", 1)[0] + "/" + SIGNED
WRITER = "PBOS_GITHUB_APP_WRITER_GRANT_JSON"
SECRET = "mb03-staging-writer-grant"


def manifest_for_review(path, approved_hash):
    raw = Path(path).read_bytes()
    require(hashlib.sha256(raw).hexdigest() == approved_hash == MANIFEST_SHA, "Protected manifest digest mismatch")
    manifest = json.loads(subprocess.check_output(
        ["ruby", "-ryaml", "-rjson", "-e", "puts JSON.generate(YAML.safe_load(STDIN.read))"], input=raw))
    spec = manifest["spec"]["template"]["spec"]["template"]["spec"]
    index = MANIFEST.with_name("writer-readiness-controller.index.json").read_bytes()
    require(hashlib.sha256(index).hexdigest() == REGISTRY_INDEX_SHA, "Published index digest mismatch")
    child, = [m for m in json.loads(index)["manifests"] if m.get("platform") == {"os": "linux", "architecture": "amd64"}]
    require(child["mediaType"] == "application/vnd.oci.image.manifest.v1+json"
            and re.fullmatch("sha256:[0-9a-f]{64}", child["digest"])
            and spec["containers"][0]["image"] == IMAGE.split("@")[0] + "@" + child["digest"], "Published AMD64 image mismatch")
    return manifest, spec


def history(job):
    return int(job["executionCount"]), job["latestCreatedExecution"]["name"].split("/")[-1]


def signed_unchanged(request, generation=35):
    job = request("GET", SIGNED_PATH)
    require(int(job["generation"]) == int(job["observedGeneration"]) == generation
            and history(job) == (29, SIGNED + "-zt4pd"), "Signed controller changed; reconcile")


def verify_task(task, spec, version=None):
    container, = task["containers"]
    wanted, = spec["containers"]
    require(task["serviceAccount"] == spec["serviceAccountName"] and int(task["maxRetries"]) == 0
            and task["timeout"] == "60s" and not task.get("volumes") and not container.get("volumeMounts")
            and all(container[k] == wanted[k] for k in ("command", "args", "image")), "Unexpected readiness task")
    env = list(container["env"])
    if version is not None:
        match, = [e for e in env if e["name"] == WRITER]
        env.remove(match)
        secret = match["valueSource"]["secretKeyRef"]["secret"]
        require(secret in (SECRET, "projects/pbos-genesis-staging/secrets/" + SECRET,
                           "projects/211508256780/secrets/" + SECRET) and match == writer_env(version, secret),
                "Wrong execution secret reference")
    require(sorted(env, key=lambda e: e["name"]) == sorted(wanted["env"], key=lambda e: e["name"]),
            "Unexpected readiness environment")


def writer_env(version, secret=SECRET):
    require(re.fullmatch(r"[1-9][0-9]{0,17}", version) and int(version) > 3, "Expected fresh numbered grant")
    return {"name": WRITER, "valueSource": {"secretKeyRef": {"secret": secret, "version": version}}}


def ready(job, spec):
    require(job["uid"] == UID and int(job["generation"]) == int(job["observedGeneration"]) == 5
            and not job.get("reconciling") and job["terminalCondition"]["state"] == "CONDITION_SUCCEEDED"
            and int(job["template"]["taskCount"]) == 1 and job.get("etag"), "Readiness generation is not ready")
    verify_task(job["template"]["template"], spec)


def update(manifest, spec, request, pause=time.sleep):
    signed_unchanged(request)
    old = request("GET", V1)
    meta, status = old["metadata"], old["status"]
    require(meta["uid"] == UID and meta.get("resourceVersion") and int(meta["generation"]) ==
            int(status["observedGeneration"]) == 4 and history(status) == (4, PREVIOUS), "Previous readiness state moved")
    needed = {"run.jobs.runWithOverrides", "run.executions.get"}
    access = request("POST", V2 + ":testIamPermissions", {"permissions": sorted(needed)})
    require(needed.issubset(access.get("permissions", [])), "Protected caller lacks permission for the readiness task or its read-back")
    manifest["metadata"].update(namespace=meta["namespace"], resourceVersion=meta["resourceVersion"])
    request("PUT", V1, manifest)
    for _ in range(60):
        job = request("GET", V2)
        require(job["uid"] == UID and int(job["generation"]) in (4, 5) and history(job) == (4, PREVIOUS),
                "Unexpected readiness update or execution")
        if int(job.get("observedGeneration", 0)) == 5 and not job.get("reconciling"):
            ready(job, spec)
            signed_unchanged(request)
            return {"status": "WRITER_PROBE_DEPLOYED", "generation": 5, "readinessExecutions": 4}
        pause(2)
    raise ValueError("Update not observed; reconcile generation")


def check_baseline(spec, version, request):
    require(re.fullmatch(r"[1-9][0-9]{0,17}", version) and int(version) > 4, "Expected next unused writer version")
    signed_unchanged(request)
    job = request("GET", V2)
    ready(job, spec)
    require(history(job) == (5, FAILED_START), "Readiness history moved; reconcile only")
    failed = request("GET", V2 + "/executions/" + FAILED_START)
    expected_name = V2[4:] + "/executions/" + FAILED_START
    require(failed.get("name") in (expected_name, expected_name.replace("/pbos-genesis-staging/", "/211508256780/", 1))
            and int(failed["taskCount"]) == 1 and not failed.get("startTime")
            and all(int(failed.get(k, 0)) == 0 for k in ("runningCount", "cancelledCount", "retriedCount", "succeededCount", "failedCount"))
            and any(c.get("type") == "Completed" and c.get("state") == "CONDITION_FAILED"
                    and ("secrets/" + SECRET + "/versions/4] is in DISABLED state") in c.get("message", "")
                    for c in failed.get("conditions", [])), "Previous writer startup failure differs; reconcile only")
    verify_task(failed["template"], spec, "4")
    return job


def scoped_receipt(execution, expected):
    return common["read_receipt"](execution, expected, view=RECEIPT_VIEW)


def preflight(spec, version, request, receipt):
    check_baseline(spec, version, request)
    # Prove this caller can read a known receipt through the same view before the handoff.
    receipt(PREVIOUS, common["RECOVERY_RECEIPT"])
    return {"status": "WRITER_BASELINE_VERIFIED", "readinessExecutions": 5}


def inspect_completed(spec, request, receipt, *, signed_generation=35):
    return inspect_execution(spec, "5", COMPLETED_WRITER, request, receipt, signed_generation=signed_generation)


def probe(spec, version, request, receipt, confirm_grant, pause=time.sleep):
    job = check_baseline(spec, version, request)
    confirm_grant()
    override = {"env": [writer_env(version)]}
    name = job["template"]["template"]["containers"][0].get("name")
    if name:
        override["name"] = name
    op = request("POST", V2 + ":run", {"etag": job["etag"], "overrides": {"containerOverrides": [override]}})
    # Get the durable Execution by its provider-assigned name. Never depend on retaining the operation.
    resource = op.get("metadata", {}).get("name") or op.get("response", {}).get("name")
    require("error" not in op and isinstance(resource, str) and re.fullmatch(common["LOCATION_PATTERN"] +
            "/jobs/" + JOB + "/executions/" + JOB + "-[a-z0-9]+", resource), "Missing execution identity; reconcile only")
    return inspect_execution(spec, version, resource.split("/")[-1], request, receipt, pause)


def completed_task(execution, request, pause=time.sleep):
    require(re.fullmatch(re.escape(JOB) + "-[a-z0-9]+", execution), "Unexpected readiness execution ID")
    resource = V2[4:] + "/executions/" + execution
    print("Readiness execution:", execution, flush=True)
    for _ in range(100):
        result = request("GET", "/v2/" + resource)
        require(result["name"] in (resource, resource.replace("/pbos-genesis-staging/", "/211508256780/", 1)) and int(result["taskCount"]) == 1 and
                not any(int(result.get(k, 0)) for k in ("failedCount", "cancelledCount", "retriedCount")),
                "Readiness execution failed or retried")
        if any(c.get("type") == "Completed" and c.get("state") == "CONDITION_FAILED"
               for c in result.get("conditions", [])):
            raise ValueError("Cloud Run reported terminal readiness failure; reconcile this execution only")
        if result.get("completionTime"):
            break
        pause(3)
    require(result.get("completionTime") and int(result.get("succeededCount", 0)) == 1, "Missing successful task")
    return result["template"]


def writer_receipt(execution):
    return {"status": "RECOVERY_WRITER_GRANT_VERIFIED", "execution": execution, "missionId": "MB03-MISSION-001",
            "sourceSha": common["SOURCE"], "repository": "sgwalton87/playbook-platform", "missionExecutionAuthorized": False}


def inspect_execution(spec, version, execution, request, receipt, pause=time.sleep, *, signed_generation=35):
    require(execution != PREVIOUS and (version == "4" or execution != FAILED_START), "Old execution returned")
    verify_task(completed_task(execution, request, pause), spec, version)
    current = request("GET", V2)
    ready(current, spec)
    require(history(current) == (5 if version == "4" else 6, execution), "Readiness execution history mismatch")
    signed_unchanged(request, signed_generation)
    return receipt(execution, writer_receipt(execution))


if __name__ == "__main__":
    action, *args = sys.argv[1:]
    action_args = {"update": 1, "preflight": 2, "check": 2, "inspect": 3, "inspect-completed": 1}
    require(action in action_args and len(args) == action_args[action], "Invalid writer readiness invocation")
    manifest, spec = manifest_for_review(MANIFEST, args[0])
    request = common["cloud_request"]
    if action == "update":
        result = update(manifest, spec, request)
    elif action == "inspect":
        result = inspect_execution(spec, args[1], args[2], request, common["read_receipt"])
    elif action == "inspect-completed":
        result = inspect_completed(spec, request, scoped_receipt)
    elif action == "preflight":
        result = preflight(spec, args[1], request, scoped_receipt)
    else:
        from writer_handoff import wait_for_grant
        confirm = wait_for_grant(args[1])
        result = probe(spec, args[1], request, scoped_receipt, confirm)
    print(json.dumps(result))
