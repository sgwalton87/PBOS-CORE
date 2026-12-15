"""Apply the reviewed readiness manifest once, then verify its single Cloud Run receipt."""
import hashlib
import http.client
import json
import re
import subprocess
import sys
import time
from pathlib import Path
from operator import itemgetter


PROJECT = "pbos-genesis-staging"
REGION = "us-west1"
JOB = "pbos-mb03-playbook-readiness"
UID = "950acb8f-48ec-428d-ae67-087ed5b61a9d"
PREVIOUS = JOB + "-7n7kz"
BASE_GENERATION = 5
BASE_EXECUTIONS = 6
READER = "mb03-staging-reader-installation-token"
READER_ENV = "PBOS_GITHUB_APP_INSTALLATION_TOKEN"
RECEIPT_VIEW = "mb03-writer-readiness-stdout"
MANIFEST_SHA = "5e816c2d9e840f1ee88ab34427dd4f1c361f8b12bc78f9a5a5d129b72e27aa57"
SOURCE = "b2c2259d67f30ca068f32cd1889542991f294e42"
LOCATION = f"projects/{PROJECT}/locations/{REGION}"
LOCATION_PATTERN = rf"projects/(?:{PROJECT}|211508256780)/locations/{REGION}"
REVIEWED_INDEX = Path(__file__).resolve().parents[2] / "infra/mb03/recovery-package-controller.index.json"
V1 = f"/apis/run.googleapis.com/v1/namespaces/{PROJECT}/jobs/{JOB}"
V2 = f"/v2/{LOCATION}/jobs/{JOB}"


def require(ok, message):
    if not ok:
        raise ValueError(message)


def load_manifest(path):
    content = Path(path).read_bytes()
    require(hashlib.sha256(content).hexdigest() == MANIFEST_SHA, "Manifest digest mismatch")
    parsed = subprocess.check_output(
        ["ruby", "-ryaml", "-rjson", "-e", "puts JSON.generate(YAML.safe_load(STDIN.read))"], input=content)
    manifest = json.loads(parsed)
    spec = manifest["spec"]["template"]["spec"]["template"]["spec"]
    execution_image(spec["containers"][0]["image"])  # Check the evidence before any cloud write.
    return manifest


def execution_image(image, index_path=None):
    """Verify the original registry index bytes against the manifest's approved digest."""
    return execution_image_from_index(image, (index_path or REVIEWED_INDEX).read_bytes())


def execution_image_from_index(image, raw):
    repository, _, pin = image.rpartition("@")
    require(repository and pin == "sha256:" + hashlib.sha256(raw).hexdigest(),
            "Reviewed image index digest mismatch")
    index = json.loads(raw)
    require(index["schemaVersion"] == 2 and index["mediaType"] == "application/vnd.oci.image.index.v1+json",
            "Expected OCI image index")
    children = [entry for entry in index["manifests"]
                if entry.get("platform", {}).get("os") == "linux"
                and entry["platform"].get("architecture") == "amd64"]
    require(len(children) == 1 and children[0].get("mediaType") == "application/vnd.oci.image.manifest.v1+json"
            and re.fullmatch(r"sha256:[0-9a-f]{64}", children[0]["digest"]),
            "Expected a single Linux AMD64 image manifest")
    return repository + "@" + children[0]["digest"]


def cloud_request(method, path, body=None):
    token = subprocess.check_output(["gcloud", "auth", "print-access-token"], text=True).strip()
    host = REGION + "-run.googleapis.com"
    conn = http.client.HTTPSConnection(host, timeout=60)
    try:
        # One HTTP request. Never replay a PUT or POST on a timeout or lost response.
        conn.request(method, path, None if body is None else json.dumps(body),
                     {"Authorization": "Bearer " + token, "Content-Type": "application/json"})
        response = conn.getresponse()
        require(200 <= response.status < 300, f"Cloud Run {method} {path} HTTP {response.status}")
        return json.load(response)
    finally:
        conn.close()


def reader_override(secret=READER):
    return {"name": READER_ENV, "valueSource": {"secretKeyRef": {"secret": secret, "version": "2"}}}


def verify_task_bindings(task, spec, *, executed=False):
    container, = task["containers"]
    expected, = spec["containers"]
    image = expected["image"]
    require(container["image"] == image or (executed and container["image"] == execution_image(image)),
            "Readiness read-back mismatch: image")
    require(int(task["maxRetries"]) == 0 and task["serviceAccount"] == spec["serviceAccountName"]
            and all(container[k] == expected[k] for k in ("command", "args")),
            "Readiness read-back mismatch: task")
    # Cloud Run rewrites v1 valueFrom to v2 valueSource. Compare every entry,
    # including the execution-only reader override, without printing literal values.
    want = []
    for entry in expected["env"]:
        if "valueFrom" in entry:
            ref = entry["valueFrom"]["secretKeyRef"]
            want.append({"name": entry["name"], "valueSource": {"secretKeyRef": {
                "secret": ref["name"], "version": ref["key"]}}})
        else:
            want.append(entry)
    if executed:
        matches = [e for e in container["env"] if e["name"] == READER_ENV]
        require(len(matches) == 1, "Readiness read-back mismatch: reader")
        secret = matches[0].get("valueSource", {}).get("secretKeyRef", {}).get("secret")
        require(secret in (READER, f"projects/{PROJECT}/secrets/{READER}",
                           f"projects/211508256780/secrets/{READER}"), "Readiness read-back mismatch: reader")
        want.append(reader_override(secret))
    by_name = itemgetter("name")
    require(sorted(container["env"], key=by_name) == sorted(want, key=by_name),
            "Readiness read-back mismatch: environment")
    def mounts(items):
        return sorted((v["name"], v["mountPath"]) for v in items)

    require(mounts(container["volumeMounts"]) == mounts(expected["volumeMounts"]),
            "Readiness read-back mismatch: mount paths")
    volumes = {v["name"]: v for v in task["volumes"]}
    require(len(volumes) == len(task["volumes"]) == len(spec["volumes"]),
            "Readiness read-back mismatch: volume count")
    for volume in spec["volumes"]:
        live = volumes[volume["name"]]
        if "csi" in volume:
            attributes = volume["csi"]["volumeAttributes"]
            gcs = live.get("gcs", {})
            require(gcs.get("bucket") == attributes["bucketName"] and gcs.get("readOnly") is True
                    and gcs.get("mountOptions") == attributes["mountOptions"].split(","),
                    "Readiness read-back mismatch: storage binding")
        else:
            secret = live.get("secret", {})
            items = [(i.get("version"), i.get("path")) for i in secret.get("items", [])]
            require(secret.get("secret") == volume["secret"]["secretName"]
                    and items == [(i["key"], i["path"]) for i in volume["secret"]["items"]],
                    "Readiness read-back mismatch: secret volume")


def update_and_start(manifest, request, pause=time.sleep):
    job = request("GET", V1)
    meta, status = job["metadata"], job["status"]
    require(meta["uid"] == UID and meta.get("resourceVersion")
            and int(meta["generation"]) == BASE_GENERATION and int(status["observedGeneration"]) == BASE_GENERATION
            and int(status["executionCount"]) == BASE_EXECUTIONS and status["latestCreatedExecution"]["name"] == PREVIOUS,
            "Readiness job has moved; reconcile existing execution")
    needed = {"run.jobs.runWithOverrides", "run.executions.get"}
    allowed = request("POST", V2 + ":testIamPermissions", {"permissions": sorted(needed)})
    require(needed.issubset(allowed.get("permissions", [])), "Readiness execution permissions unavailable")
    # Only transport metadata is added to the digest-verified document. Match the last live read.
    manifest["metadata"].update(namespace=meta["namespace"], resourceVersion=meta["resourceVersion"])
    request("PUT", V1, manifest)
    for _ in range(60):
        updated = request("GET", V2)
        require(updated["uid"] == UID and int(updated["generation"]) in (BASE_GENERATION, BASE_GENERATION + 1), "Unexpected readiness generation")
        if int(updated.get("observedGeneration", 0)) == BASE_GENERATION + 1 and int(updated["generation"]) == BASE_GENERATION + 1 and not updated.get("reconciling"):
            break
        pause(2)
    else:
        raise RuntimeError("Readiness update not observed; reconcile before continuing")
    template = updated["template"]
    task = template["template"]
    spec = manifest["spec"]["template"]["spec"]["template"]["spec"]
    verify_task_bindings(task, spec)
    require(updated["terminalCondition"]["state"] == "CONDITION_SUCCEEDED"
            and updated["latestCreatedExecution"]["name"].split("/")[-1] == PREVIOUS
            and int(updated["executionCount"]) == BASE_EXECUTIONS and int(template["taskCount"]) == 1
            and updated.get("etag"), "Readiness read-back mismatch; execution blocked")
    override = {"env": [reader_override()]}
    if task["containers"][0].get("name"):
        override["name"] = task["containers"][0]["name"]
    return request("POST", V2 + ":run", {"etag": updated["etag"],
                                        "overrides": {"containerOverrides": [override]}})


def verify_execution(operation, manifest, request, pause=time.sleep):
    name = operation["name"]
    require(re.fullmatch(LOCATION_PATTERN + r"/operations/[A-Za-z0-9_-]+", name), "Unexpected operation name")
    print("Cloud Run operation:", name, flush=True)
    for _ in range(150):
        if operation.get("done"):
            break
        pause(5)
        operation = request("GET", "/v2/" + name)
    require(operation.get("done") and "error" not in operation, "Execution failed or incomplete; reconcile only")
    execution = operation["response"]
    full_name = execution["name"]
    require(re.fullmatch(LOCATION_PATTERN + re.escape("/jobs/" + JOB + "/executions/" + JOB) + r"-[a-z0-9]+", full_name)
            and int(execution.get("succeededCount", 0)) == 1, "Missing successful readiness execution")
    execution_id = full_name.split("/")[-1]
    require(execution_id != PREVIOUS and int(execution["taskCount"]) == 1, "Unexpected readiness execution")
    verify_task_bindings(execution["template"], manifest["spec"]["template"]["spec"]["template"]["spec"], executed=True)
    return execution_id


# The published controller emits these fields after inspecting the original package,
# pinned state/lock, prior execution, and GitHub tree. It never signs or acquires a lease.
RECOVERY_RECEIPT = {
    "status": "RECOVERY_PACKAGE_OBSERVED",
    "runId": "f634c6a2-57ca-41f2-8f02-1975ac8f7ef2",
    "previousExecution": LOCATION + "/jobs/pbos-mb03-playbook-codex/executions/pbos-mb03-playbook-codex-2bffn",
    "stateGeneration": "1795592163288446",
    "lockGeneration": "1795592163888106",
    "stateSha256": "af20df38688ae221e41e7c1d3c4124933dd41dc84238cdfcb2a3a722fa8789b0",
    "publicationBase": "c556c418ec453a866cbec266922f394edeab6fb6",
    "scopeDigest": "d4335325a0aad6bad5e6327e03a6f5ebed26562a41b4950c4b4b55e1873401e1",
    "missionExecutionAuthorized": False,
    "leaseAcquired": False,
    "currentApprovalVerified": False,
}
JOURNAL_RECEIPT = {
    "status": "MISSION_001_JOURNAL_READ_VERIFIED", "missionId": "MB03-MISSION-001",
    "missionExecutionAuthorized": False, "reservationHttp": 404, "siblingHttp": 403,
}


def read_receipt(execution, expected=JOURNAL_RECEIPT, *, view=None):
    require(re.fullmatch(re.escape(JOB) + r"-[a-z0-9]+", execution), "Invalid readiness execution ID")
    query = (f'resource.type="cloud_run_job" AND resource.labels.job_name="{JOB}" '
             f'AND resource.labels.location="{REGION}" AND labels."run.googleapis.com/execution_name"="{execution}" '
             'AND log_id("run.googleapis.com/stdout")')
    command = ["gcloud", "logging", "read", query, "--project=" + PROJECT,
               "--freshness=30d", "--limit=100", "--format=json"]
    if view is not None:
        command.extend(["--bucket=_Default", "--location=global", "--view=" + view])
    for _ in range(12):
        entries = json.loads(subprocess.check_output(command))
        for entry in entries:
            record = entry.get("jsonPayload")
            if record is None:
                try:
                    record = json.loads(entry.get("textPayload", ""))
                except ValueError:
                    continue
            if isinstance(record, dict) and record.get("status") == expected["status"]:
                require(all(type(record.get(k)) is type(v) and record[k] == v for k, v in expected.items()),
                        "Execution-specific receipt unavailable: receipt fields differ")
                verified = {k: record[k] for k in expected}
                if expected["status"] == "WORKER_IMAGE_BOOT_VERIFIED":
                    for key, pattern in (("sandboxName", r"pbos-readiness-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}"),
                                         ("sessionId", r"[A-Za-z0-9][A-Za-z0-9_-]{0,127}")):
                        require(isinstance(record.get(key), str) and re.fullmatch(pattern, record[key]),
                                "Missing or malformed boot resource identity")
                        verified[key] = record[key]
                return verified
        time.sleep(5)
    raise RuntimeError("Expected execution-specific readiness receipt unavailable")


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "--read-receipt":
        print(json.dumps(read_receipt(sys.argv[2])))
    elif len(sys.argv) == 3 and sys.argv[1] == "--read-recovery-receipt":
        print(json.dumps(read_receipt(sys.argv[2], RECOVERY_RECEIPT, view=RECEIPT_VIEW)))
    elif len(sys.argv) == 4 and sys.argv[1] == "--inspect-recovery-operation":
        manifest = load_manifest(sys.argv[2])
        execution = verify_execution({"name": sys.argv[3]}, manifest, cloud_request)
        print(json.dumps(read_receipt(execution, RECOVERY_RECEIPT, view=RECEIPT_VIEW)))
    elif len(sys.argv) == 2:
        manifest = load_manifest(sys.argv[1])
        operation = update_and_start(manifest, cloud_request)
        execution = verify_execution(operation, manifest, cloud_request)
        print("Readiness execution:", execution, flush=True)
        print(json.dumps(read_receipt(execution, RECOVERY_RECEIPT, view=RECEIPT_VIEW)))
    else:
        sys.exit("Expected pinned manifest path, --inspect-recovery-operation MANIFEST OPERATION, --read-receipt EXECUTION, or --read-recovery-receipt EXECUTION")
