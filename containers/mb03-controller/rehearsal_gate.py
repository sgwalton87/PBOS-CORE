"""Read-only Mission 001 rehearsal attestation check. The reviewed Core commit pins the packet."""
import hashlib
import json
import re
import subprocess
import time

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
    return {"jobUid": job["metadata"]["uid"], "jobGeneration": str(job["metadata"]["generation"]),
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
    require(isinstance(receipt["differences"], list) and all(
        d["kind"] in {"testAuthorization", "credential", "data", "destination"}
        and isinstance(d["field"], str) and d["field"] and d["test"] != d["mission"]
        for d in receipt["differences"]), "Unapproved rehearsal-to-mission difference")
    issued, expires = timestamp(receipt["verifiedAt"]), timestamp(receipt["expiresAt"])
    require(issued <= now < expires, "Rehearsal receipt expired or not yet valid")
    expected = receipt["plannedDeployment"]
    require(set(expected) == set(current), "Rehearsal deployment pins incomplete")
    for field in current:
        require(expected[field] == current[field], f"Rehearsal deployment changed: {field}")


def require_passing_rehearsal():
    try:
        packet = load_packet()
        number = packet["reviewComment"]
        require(type(number) is int and number > 0, "Missing independent rehearsal review ID")
        review = gh_json(f"repos/{REPO}/issues/comments/{number}")
        check(packet, review, deployment(), time.time())
    except HandoffError:
        raise
    except (KeyError, TypeError, ValueError, OSError, subprocess.SubprocessError) as exc:
        raise HandoffError("Rehearsal receipt, independent review or live deployment metadata unavailable or malformed") from exc
