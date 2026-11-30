"""One separately authorized Cloud Run dry run. Emit allowlisted JSON lines only."""
import hashlib
import json
import re
import runpy
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
rollout = runpy.run_path(str(HERE / "promote-recovery-image.py"))
JOB = rollout["JOB"]
LOCATION = "locations/us-west1"
PARENTS = [f"projects/{p}/{LOCATION}" for p in ("pbos-genesis-staging", "211508256780")]
JOBS = [f"{parent}/jobs/{JOB}" for parent in PARENTS]
JOB_PATH = "/v2/" + JOBS[0]
EXECUTION = "type.googleapis.com/google.cloud.run.v2.Execution"
SECRET = "mb03-staging-writer-grant"
WRITER = "PBOS_GITHUB_APP_WRITER_GRANT_JSON"


def execution_checks(resource, version, container_name):
    """Report only comparisons, never provider-controlled strings or env values."""
    if resource is None:
        return {}
    if not isinstance(resource, dict):
        return {"executionType": False}
    checks = {"executionType": resource.get("@type") == EXECUTION}
    if "job" in resource:
        checks["job"] = resource["job"] in [JOB, *JOBS]
    if "name" in resource:
        checks["executionParent"] = isinstance(resource["name"], str) and any(
            re.fullmatch(re.escape(job) + r"/executions/[a-z0-9-]+", resource["name"]) for job in JOBS)
    if "template" in resource and (not isinstance(resource["template"], dict) or "containers" in resource["template"]):
        task = resource["template"]
        cs = task.get("containers") if isinstance(task, dict) else None
        checks["singleContainer"] = isinstance(cs, list) and len(cs) == 1 and isinstance(cs[0], dict)
        if checks["singleContainer"]:
            c = cs[0]
            if "image" in c:
                checks["image"] = c["image"] == rollout["IMAGE"]
            if container_name:
                checks["containerName"] = c.get("name") == container_name
            env = c.get("env")
            entries = [v for v in env if isinstance(v, dict) and v.get("name") == WRITER] if isinstance(env, list) else []
            if entries or ("env" in c and not isinstance(env, list)):
                checks["writerReference"] = any(entries == [{"name": WRITER, "valueSource": {
                    "secretKeyRef": {"secret": secret, "version": version}}}] for secret in
                    (SECRET, "projects/pbos-genesis-staging/secrets/" + SECRET, "projects/211508256780/secrets/" + SECRET))
    return checks


def matches(checks):
    return (bool(checks.get("job") or checks.get("executionParent")) and checks.get("image") is True
            and checks.get("writerReference") is True and all(checks.values()))


def validate(version, request, emit, pause=time.sleep):
    job = request("GET", JOB_PATH)
    body = rollout["writer_validation_request"](job, version)
    name = body["overrides"]["containerOverrides"][0].get("name")
    request_digest = hashlib.sha256(json.dumps(body, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
    operation_name = None
    outcome = "INCONCLUSIVE"
    try:
        operation = request("POST", JOB_PATH + ":run", body)
        for index in range(7):
            candidate = operation.get("name")
            if not isinstance(candidate, str) or not any(re.fullmatch(
                    re.escape(parent) + r"/operations/[a-zA-Z0-9_-]+", candidate) for parent in PARENTS):
                raise ValueError("Unrecognized operation identity")
            if operation_name is not None and candidate != operation_name:
                raise ValueError("Operation identity changed")
            operation_name = candidate
            metadata = execution_checks(operation.get("metadata"), version, name)
            response = execution_checks(operation.get("response"), version, name)
            done = operation.get("done", False)
            emit({"phase": "initial" if index == 0 else "poll", "operation": operation_name,
                  "job": JOB, "requestSha256": request_digest, "version": version, "done": done is True, "hasError": "error" in operation,
                  "metadataChecks": metadata, "responseChecks": response})
            if "error" in operation or not isinstance(done, bool) or (response and not done):
                outcome = "PROVIDER_ERROR_OR_INVALID_OPERATION"
                break
            if False in metadata.values() or False in response.values():
                outcome = "PROVIDER_FIELDS_MISMATCH"
                break
            if done:
                outcome = "TERMINAL_REFERENCE_VERIFIED" if matches(response) else "INCONCLUSIVE"
                break
            if index < 6:
                pause(2)
                operation = request("GET", "/v2/" + operation_name)
    finally:
        current = request("GET", JOB_PATH)
        rollout["writer_validation_request"](current, version)
        if current["etag"] != job["etag"]:
            raise ValueError("Job etag changed during validation")
        emit({"phase": "jobReadback", "generation": 35, "executionCount": 29, "etagUnchanged": True})
    return outcome


if __name__ == "__main__":
    request = runpy.run_path(str(HERE / "verify-existing-readiness.py"))["cloud_request"]
    try:
        version, = sys.argv[1:]
        status = validate(version, request, lambda record: print(json.dumps(record), flush=True))
    except Exception as error:
        # HTTP messages may contain a path. Emit only a numeric status if available.
        code = re.search(r" HTTP ([1-5][0-9]{2})$", str(error))
        print(json.dumps({"status": "INCONCLUSIVE", "httpStatus": int(code[1]) if code else None}), flush=True)
        sys.exit(1)
    print(json.dumps({"status": status}), flush=True)
    sys.exit(0 if status == "TERMINAL_REFERENCE_VERIFIED" else 1)
