"""Offline review of Mission 001 evidence. No network, credentials or execution path."""
import argparse
from decimal import Decimal
from functools import lru_cache
import hashlib
import json
from pathlib import Path
import re
import time
import sys
import subprocess

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "containers/mb03-controller"))

from rehearsal_gate import (PROJECT, REGION, REHEARSAL_JOB, REVIEWER, digest, evidence_time,
                            parse_evidence_json, read_evidence_export, valid_generation)
from rehearsal_storage_access import PRINCIPAL, storage_access_plan
from resumable_create_permission_proof import ATTEMPT, NEIGHBOR, STATE_GENERATION, NEIGHBOR_STATE_GENERATION
from writer_handoff import HandoffError, require

# Populated only by a separately reviewed change after out-of-band source authentication.
# Never accept pins from an evidence packet, CLI argument or environment variable.
TRUSTED_KEYS = {}
MAX_AGE = 900
SCOPE = dict(schema="mb03.media.v2", project=PROJECT, region=REGION, job=REHEARSAL_JOB,
             principal=PRINCIPAL, controllerGeneration="50", rehearsalGeneration="26",
             attempt=ATTEMPT, neighbor=NEIGHBOR)
MEDIA = [
    ("absent", "0", 200, "created"),
    ("live", "0", 412, "unchanged"),
    ("live", "current", 200, "replaced"),
    ("live", "stale", 412, "unchanged"),
    ("denied", "0", 403, "permission-denied-unchanged"),
]


def sha(value):
    return isinstance(value, str) and re.fullmatch("[0-9a-f]{64}", value) and value != "0" * 64


def fields(value, names, reason):
    require(type(value) is dict and set(value) == set(names.split()), reason)


@lru_cache(maxsize=1)
def plan():
    return storage_access_plan(ATTEMPT, NEIGHBOR)["checks"]


def matrix(content):
    require(sha(content), "REAL_EVIDENCE_DIGEST_REQUIRED")
    checks = [row.copy() for row in plan()]
    require(len(checks) == 24, "PLAN_DRIFT")
    for row in checks:
        if row["object"] and row["object"].endswith("0" * 64):
            row["object"] = row["object"][:-64] + content
    return checks


def validate(packet, now):
    fields(packet, "scope context policy source evidence state neighborState observed expires decisions media",
           "PACKET_FIELDS")
    require(packet["scope"] == SCOPE, "RUNTIME_OR_ATTEMPT_MISMATCH")
    for key in ("context", "policy", "source"):
        require(sha(packet[key]), key.upper() + "_DIGEST_REQUIRED")
    start, end = evidence_time(packet["observed"]), evidence_time(packet["expires"])
    require(start <= now < end <= start + MAX_AGE, "STALE_OR_FUTURE")
    require((packet["state"], packet["neighborState"]) ==
            (STATE_GENERATION, NEIGHBOR_STATE_GENERATION), "GENERATION_DRIFT")
    expected = matrix(packet["evidence"])
    seen = set()

    def correlate(row):
        ref = row["reference"]
        require(isinstance(ref, str) and re.fullmatch("[A-Za-z0-9_.-]{1,128}", ref)
                and ref not in seen, "PROVIDER_REFERENCE")
        seen.add(ref)
        require(start <= evidence_time(row["time"]) <= now, "OBSERVATION_WINDOW")

    rows = packet["decisions"]
    require(type(rows) is list and len(rows) == len(expected), "INCOMPLETE_MATRIX")
    for i, (row, check) in enumerate(zip(rows, expected)):
        fields(row, "bucket object permission decision reason reference time", f"CASE_{i}_FIELDS")
        require(all(row[k] == check[k] for k in ("bucket", "object", "permission")), f"CASE_{i}_TARGET")
        require(row["decision"] == check["expected"] and
                row["reason"] == ("GRANTED" if check["expected"] == "CAN_ACCESS" else "PERMISSION_DENIED"),
                f"CASE_{i}_AUTHORIZATION")
        correlate(row)

    rows = packet["media"]
    require(type(rows) is list and len(rows) == len(MEDIA), "INCOMPLETE_MEDIA")
    for i, (row, outcome) in enumerate(zip(rows, MEDIA)):
        fields(row, "protocol fixture match ifGenerationMatch status result before after reference time", f"MEDIA_{i}_FIELDS")
        require(row["protocol"] == "objects.insert/media" and type(row["status"]) is int and
                tuple(row[k] for k in ("fixture", "match", "status", "result")) == outcome,
                f"MEDIA_{i}_OUTCOME")
        before, after = row["before"], row["after"]
        for generation in (before, after):
            require(generation is None or (type(generation) is str and valid_generation(generation)),
                    f"MEDIA_{i}_GENERATION")
        require((before is None) == (i in (0, 4)) and
                (after is not None and after != before if i in (0, 2) else after == before),
                f"MEDIA_{i}_EFFECT")
        match = row["ifGenerationMatch"]
        if i == 3:
            require(type(match) is str and valid_generation(match) and match != before, "STALE_MATCH_REQUIRED")
        else:
            require(match == (before if i == 2 else "0"), f"MEDIA_{i}_MATCH")
        correlate(row)


def check_artifact(packet, body, now):
    require(0 < len(body) <= 8 * 1024 * 1024 and hashlib.sha256(body).hexdigest() == packet["evidence"],
            "ARTIFACT_DIGEST_MISMATCH")
    artifact = parse_evidence_json(body.decode("utf-8"))
    fields(artifact, "schema bucket evidencePrefix job execution preparedAt retainUntil value", "ARTIFACT_FIELDS")
    target = packet["decisions"][7]
    execution = artifact["execution"]
    require(artifact["schema"] == "mb03.retained.v1" and artifact["job"] == REHEARSAL_JOB
            and isinstance(execution, str) and len(execution) <= 63
            and re.fullmatch(re.escape(REHEARSAL_JOB) + "-[a-z0-9-]+", execution)
            and artifact["bucket"] == target["bucket"] and isinstance(artifact["evidencePrefix"], str)
            and artifact["evidencePrefix"] + "/" + packet["evidence"] == target["object"], "ARTIFACT_BINDING")
    value = artifact["value"]
    if isinstance(value, dict) and value.get("schema") == "pbos.mb03.synthetic-evidence-probe.v1":
        require(value.get("execution") == execution, "PROBE_EXECUTION_MISMATCH")
    require(type(artifact["preparedAt"]) is int and 0 < artifact["preparedAt"] < 2**53, "PREPARATION_TIME")
    prepared = Decimal(artifact["preparedAt"]) / 1000
    require(prepared <= evidence_time(packet["observed"]) <= now < evidence_time(packet["expires"])
            <= prepared + MAX_AGE, "ARTIFACT_WINDOW")
    require(evidence_time(artifact["retainUntil"]) == prepared + MAX_AGE + 90 * 86400, "ARTIFACT_RETENTION")


def signing_message(role, payload):
    return "mb03.storage.v2/" + role + "/" + digest(payload)


def authenticate(role, payload, signature):
    key = TRUSTED_KEYS.get(role)
    require(sha(key) and isinstance(signature, str) and re.fullmatch("[a-f0-9]{128}", signature),
            "UNTRUSTED_" + role.upper())
    request = dict(key=key, signature=signature, message=signing_message(role, payload))
    result = subprocess.run(["node", str(Path(__file__).with_name("verify_signature.cjs"))],
                            input=json.dumps(request).encode(), capture_output=True, timeout=5)
    require(result.returncode == 0, "INVALID_" + role.upper() + "_SIGNATURE")


def review(packet, source, now, body, receipts=None):
    validate(packet, now)
    check_artifact(packet, body, now)
    require(source and hashlib.sha256(source).hexdigest() == packet["source"], "SOURCE_MISMATCH")
    key = digest(packet)
    result = dict(packetSha256=key, evidenceSha256=packet["evidence"], authorizedToExecute=False,
                  protectedAdmission="BLOCKED", independentAcceptance="PENDING", policy="UNVERIFIED",
                  generation="UNVERIFIED", effectiveObjectWriteVerified=False, status="MISSING_VALIDATOR_RECEIPT")
    if receipts is None:
        return result
    require(type(receipts) is dict and set(receipts) in ({"validator"}, {"validator", "reviewer"}),
            "RECEIPT_FIELDS")
    validator = receipts["validator"]
    fields(validator, "time packet verdict signature", "VALIDATOR_FIELDS")
    latest = max(evidence_time(r["time"]) for r in packet["decisions"] + packet["media"])
    require(validator["packet"] == key and validator["verdict"] == "AUTHENTICATED_ALL_24_AND_5"
            and latest <= evidence_time(validator["time"]) <= now, "VALIDATOR_MISMATCH")
    authenticate("validator", {k: v for k, v in validator.items() if k != "signature"}, validator["signature"])
    result.update(policy="VERIFIED", generation="VERIFIED", effectiveObjectWriteVerified=True,
                  status="AWAITING_INDEPENDENT_REVIEW")
    if "reviewer" in receipts:
        decision = receipts["reviewer"]
        fields(decision, "reviewer issue comment packet validator verdict time signature", "REVIEW_FIELDS")
        require(type(decision["reviewer"]) is int and decision["reviewer"] == REVIEWER
                and type(decision["issue"]) is int and decision["issue"] == 95
                and type(decision["comment"]) is int and decision["comment"] > 0
                and decision["packet"] == key and decision["validator"] == digest(validator)
                and decision["verdict"] == "ACCEPT_STORAGE_EVIDENCE"
                and evidence_time(validator["time"]) <= evidence_time(decision["time"]) <= now, "REVIEW_MISMATCH")
        require(TRUSTED_KEYS.get("reviewer") != TRUSTED_KEYS.get("validator"), "SIGNER_SEPARATION")
        authenticate("reviewer", {k: v for k, v in decision.items() if k != "signature"}, decision["signature"])
        result.update(independentAcceptance="ACCEPTED", status="STORAGE_REVIEW_ONLY")
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("packet", type=Path)
    parser.add_argument("source", type=Path)
    parser.add_argument("artifact", type=Path)
    parser.add_argument("--receipts", type=Path)
    args = parser.parse_args()
    try:
        packet = parse_evidence_json(read_evidence_export(args.packet, 1024 * 1024))
        source = read_evidence_export(args.source, 8 * 1024 * 1024)
        body = read_evidence_export(args.artifact, 8 * 1024 * 1024)
        receipts = parse_evidence_json(read_evidence_export(args.receipts, 16384)) if args.receipts else None
        if args.receipts:
            require(type(receipts) is dict, "RECEIPT_FIELDS")
        result = review(packet, source, Decimal(time.time_ns()) / 10**9, body, receipts)
        require(Decimal(time.time_ns()) / 10**9 < evidence_time(packet["expires"]), "EXPIRED_DURING_REVIEW")
    except (subprocess.SubprocessError, OSError, ValueError, TypeError, OverflowError, RecursionError) as exc:
        result = dict(status=str(exc) if isinstance(exc, HandoffError) else "INVALID_EXPORT",
                      effectiveObjectWriteVerified=False, authorizedToExecute=False, protectedAdmission="BLOCKED")
    print(json.dumps(result, sort_keys=True))
    return 0 if result["status"] == "STORAGE_REVIEW_ONLY" else 1


if __name__ == "__main__":
    raise SystemExit(main())
