"""Read-only Mission 001 rehearsal attestation check. The reviewed Core commit pins the packet."""
import base64
import hashlib
import json
import re
import runpy
import subprocess
import time
from pathlib import Path

from writer_handoff import HandoffError, REPO, gh_json, require, timestamp

PACKET = "infra/mb03/mission-001-rehearsal-receipt.json"
PROJECT = "pbos-genesis-staging"
REGION = "us-west1"
JOB = "pbos-mb03-playbook-codex"
BROKER = "pbos-mb03-model-broker"
ISSUE = f"https://api.github.com/repos/{REPO}/issues/95"
REVIEWER = 359396399
HASH = r"[0-9a-f]{64}"
CHECKS = {"workerEdit", "brokerStream", "exactDiff", "draftPublication", "exactHeadCI",
          "workerShutdown", "credentialRetirement", "independentExecutionReceipt"}


# Only these named fields may vary between the signed plan and disposable execution.
SUBSTITUTIONS = {"authorization": "testAuthorization", "credentialReferences": "credential",
                 "inputData": "data", "repositoryId": "destination",
                 "stateDestination": "destination", "evidenceDestination": "destination"}
PATH_PINS = {"controllerImage", "workerImage", "codexBinary", "controllerIdentity", "brokerRevision",
             "brokerImage", "brokerIdentity", "upstreamVersion", "model", "modelOrigin", "sandboxProject",
             "sandboxTeam", "bootstrapCommand", "workerCommand", "workerIdentity", "isolationPolicy",
             "controllerEntrypoint", "publisherPath", "verifierPath"}


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def describe(kind, name):
    try:
        return json.loads(subprocess.check_output(["gcloud", "run", kind, "describe", name,
            "--project", PROJECT, "--region", REGION, "--format=json"], timeout=20, stderr=subprocess.DEVNULL))
    except (OSError, ValueError, subprocess.SubprocessError):
        raise HandoffError(f"Cannot read staging {kind} {name}") from None


def deployment(read=describe):
    job = read("jobs", JOB)
    service = read("services", BROKER)
    for resource in (job, service):
        require(str(resource["status"]["observedGeneration"]) == str(resource["metadata"]["generation"])
                and [c["status"] for c in resource["status"]["conditions"] if c["type"] == "Ready"] == ["True"],
                "Staging resource is unready or reconciling")
    traffic = service["status"]["traffic"]
    require(len(traffic) == 1 and traffic[0].get("percent") == 100 and traffic[0].get("revisionName"),
            "Broker does not serve a single verified revision")
    name = traffic[0]["revisionName"]
    revision = read("revisions", name)
    require(revision["metadata"]["name"] == name and
            [c["status"] for c in revision["status"]["conditions"] if c["type"] == "Ready"] == ["True"],
            "Serving broker revision unready")
    # The complete specs bind commands, runtime identities, network settings, model,
    # worker binary/image and numbered secret references. Never read secret payloads.
    task = job["spec"]["template"]["spec"]["template"]["spec"]
    container, = task["containers"]
    env = {e["name"]: e.get("value") for e in container["env"]}
    broker = revision["spec"]
    broker_container, = broker["containers"]
    upstream, = [e["value"] for e in broker_container["env"] if e["name"] == "PBOS_MODEL_UPSTREAM_KEY_FILE"]
    mounts = {v["name"]: v["mountPath"] for v in broker_container["volumeMounts"]}
    upstream_version, = [item["key"] for volume in broker["volumes"] if volume.get("secret", {}).get("secretName")
                         == "mb03-model-upstream-api-key" for item in volume["secret"]["items"]
                         if mounts[volume["name"]] + "/" + item["path"] == upstream]
    model, = [e["value"] for e in broker_container["env"] if e["name"] == "PBOS_WORKER_MODEL"]
    require(model == env["PBOS_WORKER_MODEL"], "Deployed worker and broker select different models")
    return {"controllerImage": container["image"], "workerImage": env["PBOS_PLAYBOOK_IMAGE"],
            "codexBinary": env["PBOS_CODEX_BINARY_SHA256"], "controllerIdentity": task["serviceAccountName"],
            "brokerIdentity": broker["serviceAccountName"], "upstreamVersion": upstream_version, "model": model,
            "modelOrigin": env["PBOS_MODEL_ORIGIN"], "sandboxProject": env["PBOS_VERCEL_SANDBOX_PROJECT_ID"],
            "sandboxTeam": env["PBOS_VERCEL_SANDBOX_TEAM_ID"], "jobUid": job["metadata"]["uid"], "jobGeneration": str(job["metadata"]["generation"]),
            "jobSpecSha256": digest(job["spec"]), "brokerUid": service["metadata"]["uid"],
            "brokerRevision": name, "brokerImage": revision["status"]["imageDigest"],
            "brokerSpecSha256": digest(revision["spec"]), "brokerTrafficSha256": digest(traffic)}


def load_packet():
    result = subprocess.run(["git", "show", "HEAD:" + PACKET], capture_output=True, timeout=10)
    require(result.returncode == 0, "Missing independently verified Mission 001 rehearsal receipt at the reviewed commit")
    return json.loads(result.stdout)


def check(packet, review, current, now):
    receipt = packet["receipt"]
    require(receipt["schema"] == "pbos.mb03.disposable-rehearsal.v1" and
            receipt["missionId"] == "MB03-MISSION-001", "Rehearsal receipt scope mismatch")
    require(receipt["status"] == "PASS", "Rehearsal receipt does not record PASS")
    require(review["id"] == packet["reviewComment"] and review["issue_url"] == ISSUE and
            review["user"]["id"] == REVIEWER and review["body"].strip() ==
            "Independently verified MB-03 rehearsal PASS " + digest(receipt),
            "Independent review of this exact rehearsal receipt is missing or changed")
    execution = receipt["execution"]
    require(isinstance(execution, str) and re.fullmatch(
        r"projects/(pbos-genesis-staging|211508256780)/locations/us-west1/jobs/([a-z][a-z0-9-]*)/executions/\2-[a-z0-9]+",
        execution) and f"/jobs/{JOB}/" not in execution, "Disposable Cloud Run execution mismatch")
    require(set(receipt["checks"]) == CHECKS, "Missing required rehearsal evidence")
    for name, evidence in receipt["checks"].items():
        require(evidence["execution"] == execution and re.fullmatch(HASH, evidence["evidenceSha256"]),
                f"Missing or unrelated rehearsal evidence for {name}")
    require(re.fullmatch(HASH, receipt["lostAcknowledgmentEvidenceSha256"]),
            "Missing separate publication reconciliation evidence")
    require(receipt["draftCount"] == 1 and receipt["changedFileCount"] == 1 and
            re.fullmatch(r"[a-f0-9]{40}", receipt["draftHead"]) and receipt["checkoutSha"] == receipt["draftHead"],
            "Exact draft, changed file, or checked-out commit mismatch")
    planned, observed = receipt["missionContract"], receipt["observedContract"]
    require(set(planned) == set(observed) == PATH_PINS | set(SUBSTITUTIONS),
            "Rehearsal comparison has missing or unknown fields")
    for field in PATH_PINS:
        require(isinstance(planned[field], str) and planned[field] and observed[field] == planned[field],
                f"Rehearsal path mismatch: {field}")
        if field in current:
            require(planned[field] == current[field], f"Rehearsal deployment changed: {field}")
    require(observed["upstreamVersion"] == "3", "Unreviewed upstream secret version")
    differences = []
    for field, kind in sorted(SUBSTITUTIONS.items()):
        require(isinstance(planned[field], str) and planned[field] and isinstance(observed[field], str)
                and observed[field] and planned[field] != observed[field], f"Disposable scope not isolated: {field}")
        differences.append({"field": field, "kind": kind, "mission": planned[field], "test": observed[field]})
    require(receipt["differences"] == differences, "Unapproved or incomplete rehearsal-to-mission differences")
    issued, expires = timestamp(receipt["verifiedAt"]), timestamp(receipt["expiresAt"])
    require(issued <= now < expires, "Rehearsal receipt expired or not yet valid")
    expected = receipt["plannedDeployment"]
    require(set(expected) == set(current), "Rehearsal deployment pins incomplete")
    for field in current:
        require(expected[field] == current[field], f"Rehearsal deployment changed: {field}")


FIXTURE_REPO = "sgwalton87/mb03-staging-rehearsal"
FIXTURE_ID = 1481857849
FIXTURE_BASE = "9546f69fc79905f636958fd6f6d96b0a1925bd1a"
CI_FILE = ".github/workflows/verify-disposable-edit.yml"
CI_BLOB = "b2db3c1392c64390930542ee684094765ab73984"


def describe_execution(name):
    try:
        return json.loads(subprocess.check_output(["gcloud", "run", "jobs", "executions", "describe", name,
            "--project", PROJECT, "--region", REGION, "--format=json"], timeout=20, stderr=subprocess.DEVNULL))
    except (OSError, ValueError, subprocess.SubprocessError):
        raise HandoffError(f"Cannot read disposable Cloud Run execution {name}") from None


def verify_execution(receipt, read=describe_execution):
    # check() has already bound this full resource to the independently reviewed packet.
    resource = receipt["execution"].split("/")
    job_name, name = resource[-3], resource[-1]
    obj = read(name)
    meta, spec, status = obj["metadata"], obj["spec"], obj["status"]
    labels = meta["labels"]
    require(obj["kind"] == "Execution" and meta["namespace"] == "211508256780" and meta["name"] == name
            and labels["cloud.googleapis.com/location"] == REGION and labels["run.googleapis.com/job"] == job_name
            and meta["uid"] == receipt["executionUid"] and labels["run.googleapis.com/jobUid"] == receipt["executionJobUid"]
            and receipt["executionJobUid"] != receipt["plannedDeployment"]["jobUid"]
            and labels["run.googleapis.com/jobGeneration"] == receipt["executionJobGeneration"],
            "Disposable execution resource, UID or generation mismatch")
    require(int(spec["taskCount"]) == 1 and int(spec["parallelism"]) == 1
            and int(status.get("succeededCount", 0)) == 1 and int(spec["template"]["spec"]["maxRetries"]) == 0
            and not any(int(status.get(k, 0)) for k in ("failedCount", "cancelledCount", "retriedCount"))
            and [c["status"] for c in status["conditions"] if c["type"] == "Completed"] == ["True"]
            and timestamp(status["startTime"]) <= timestamp(status["completionTime"]) <= timestamp(receipt["verifiedAt"]),
            "Disposable execution did not complete once before attestation")
    contract = receipt["observedContract"]
    task = spec["template"]["spec"]
    container, = task["containers"]
    require(task["serviceAccountName"] == contract["controllerIdentity"], "Executed controller identity changed")
    require(digest({"command": container["command"], "args": container["args"]}) == contract["controllerEntrypoint"],
            "Executed controller command or arguments changed")
    expected = contract["controllerImage"]
    require(re.fullmatch(r"us-west1-docker\.pkg\.dev/pbos-genesis-staging/pbos-executor/mb03-playbook-controller@sha256:[0-9a-f]{64}", expected),
            "Unpinned staging rehearsal controller image")
    if container["image"] != expected:
        index = receipt.get("controllerIndexBase64")
        require(isinstance(index, str) and 0 < len(index) <= 1024 * 1024,
                "Missing reviewed registry index for executed controller image")
        try:
            resolver = runpy.run_path(str(Path(__file__).with_name("verify-existing-readiness.py")))["execution_image_from_index"]
            child = resolver(expected, base64.b64decode(index, validate=True))
        except (ValueError, KeyError, TypeError) as exc:
            raise HandoffError("Executed controller image index is invalid or differs from its pin") from exc
        require(container["image"] == child, "Executed controller image differs from verified Linux image")
    nonce = receipt.get("attemptNonce")
    require(isinstance(nonce, str) and re.fullmatch(r"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}", nonce)
            and [v.get("value") for v in container["env"] if v["name"] == "PBOS_SUCCESSOR_OWNER_NONCE"] == [nonce],
            "Executed rehearsal nonce differs from the attested attempt")
    for env, field in (("PBOS_PLAYBOOK_IMAGE", "workerImage"), ("PBOS_CODEX_BINARY_SHA256", "codexBinary"),
                       ("PBOS_WORKER_MODEL", "model"), ("PBOS_MODEL_ORIGIN", "modelOrigin"),
                       ("PBOS_VERCEL_SANDBOX_TEAM_ID", "sandboxTeam"), ("PBOS_VERCEL_SANDBOX_PROJECT_ID", "sandboxProject")):
        require([v.get("value") for v in container["env"] if v["name"] == env] == [contract[field]],
                f"Executed rehearsal configuration differs: {field}")


def verify_github(receipt, api=gh_json):
    head = receipt["draftHead"]
    run_id = receipt["ciRunId"]
    require(type(run_id) is int and run_id > 0 and receipt["observedContract"]["repositoryId"] == str(FIXTURE_ID)
            and receipt["missionContract"]["repositoryId"] == "1273877600", "GitHub rehearsal target mismatch")
    root = f"repos/{FIXTURE_REPO}"
    require(api(root)["id"] == FIXTURE_ID, "Disposable GitHub repository identity changed")
    branch = "pbos/mission-MB03-MISSION-001"
    drafts = api(root + "/pulls?state=all&head=sgwalton87%3Apbos%2Fmission-MB03-MISSION-001&per_page=2")
    require(len(drafts) == 1, "Expected exactly one disposable proposal")
    pr, = drafts
    require(pr["number"] == receipt["draftNumber"] and pr["draft"] is True and pr["state"] == "open"
            and pr["head"]["repo"]["id"] == pr["base"]["repo"]["id"] == FIXTURE_ID
            and pr["base"]["ref"] == "main" and pr["base"]["sha"] == FIXTURE_BASE
            and pr["head"]["sha"] == head and pr["head"]["ref"] == branch,
            "Disposable draft lineage changed")
    author = pr.get("user") or {}
    expected_body = (f"Disposable rehearsal execution {receipt['execution']}\n"
                     f"Worker evidence SHA-256 {receipt['checks']['workerEdit']['evidenceSha256']}")
    require(type(receipt.get("writerBotId")) is int and receipt["writerBotId"] > 0 and
            author.get("id") == receipt["writerBotId"] and author.get("type") == "Bot" and pr.get("body") == expected_body,
            "Disposable draft writer, execution or worker evidence mismatch")
    endpoint = f"{root}/actions/runs/{run_id}"
    run = api(endpoint)
    require(run["id"] == run_id and run["repository"]["id"] == FIXTURE_ID and run["event"] == "workflow_dispatch"
            and run["workflow_id"] == 439358392 and run["path"] == CI_FILE and run["head_sha"] == head
            and run["head_branch"] == branch and run["status"] == "completed" and run["conclusion"] == "success"
            and type(receipt["ciRunAttempt"]) is int and receipt["ciRunAttempt"] == run["run_attempt"] > 0, "Disposable exact-head CI mismatch")
    require(api(f"{root}/contents/{CI_FILE}?ref={head}")["sha"] == CI_BLOB, "Disposable checkout workflow changed")
    jobs = api(f"{root}/actions/runs/{run_id}/attempts/{run['run_attempt']}/jobs")
    require(jobs["total_count"] == len(jobs["jobs"]) == 1 and jobs["jobs"][0]["name"] == "Verify exact disposable proposal"
            and jobs["jobs"][0]["conclusion"] == "success" and jobs["jobs"][0]["status"] == "completed"
            and jobs["jobs"][0]["run_id"] == run_id and jobs["jobs"][0]["run_attempt"] == run["run_attempt"]
            and jobs["jobs"][0]["head_sha"] == head, "Missing exact checkout verification job")
    latest = api(endpoint)
    require(all(latest.get(k) == run[k] for k in ("id", "head_sha", "run_attempt", "status", "conclusion")),
            "Disposable CI attempt changed during verification")


def require_passing_rehearsal():
    try:
        packet = load_packet()
        number = packet["reviewComment"]
        require(type(number) is int and number > 0, "Missing independent rehearsal review ID")
        review = gh_json(f"repos/{REPO}/issues/comments/{number}")
        check(packet, review, deployment(), time.time())
        verify_execution(packet["receipt"])
        verify_github(packet["receipt"])
        # Read current serving pins again after remote CI and draft queries.
        check(packet, review, deployment(), time.time())
    except HandoffError:
        raise
    except (KeyError, TypeError, ValueError, OSError, subprocess.SubprocessError) as exc:
        raise HandoffError("Rehearsal receipt, independent review or live deployment metadata unavailable or malformed") from exc
