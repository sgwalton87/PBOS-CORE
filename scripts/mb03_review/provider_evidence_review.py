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

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "containers/mb03-controller"))

from rehearsal_gate import (PROJECT, REGION, REHEARSAL_JOB, REVIEWER, digest, evidence_time,
                            parse_evidence_json, read_evidence_export, valid_generation)
from rehearsal_storage_access import PRINCIPAL, storage_access_plan
from resumable_create_permission_proof import ATTEMPT, NEIGHBOR, STATE_GENERATION, NEIGHBOR_STATE_GENERATION
from writer_handoff import HandoffError, require

# Populated only by a separately reviewed change after out-of-band source authentication.
# Never accept pins from an evidence packet, CLI argument or environment variable.
PINS = {}
MAX_AGE = 900
SCOPE = dict(schema="mb03.media.v1", project=PROJECT, region=REGION, job=REHEARSAL_JOB,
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


def review(packet, source, now):
    validate(packet, now)
    require(hashlib.sha256(source).hexdigest() == packet["source"], "SOURCE_MISMATCH")
    key = digest(packet)
    pins = PINS.get(key, {})
    result = dict(packetSha256=key, authorizedToExecute=False, protectedAdmission="BLOCKED",
                  independentAcceptance="PENDING", policy="UNVERIFIED", generation="UNVERIFIED",
                  effectiveObjectWriteVerified=False, status="UNTRUSTED_SOURCE")
    for name in ("policy", "authorization", "generation"):
        if pins.get(name) != packet["source"]:
            result["status"] = "MISSING_TRUSTED_" + name.upper()
            return result
        if name == "authorization":
            result["effectiveObjectWriteVerified"] = True
        else:
            result[name] = "VERIFIED"
    result["status"] = "AWAITING_INDEPENDENT_REVIEW"
    decision = pins.get("acceptance")
    if decision is not None:
        fields(decision, "reviewer issue comment packet verdict time", "REVIEW_FIELDS")
        require(decision["reviewer"] == REVIEWER and decision["issue"] == 95
                and type(decision["comment"]) is int and decision["comment"] > 0
                and decision["packet"] == key and decision["verdict"] == "ACCEPT_STORAGE_EVIDENCE"
                and max(evidence_time(r["time"]) for r in packet["decisions"] + packet["media"])
                <= evidence_time(decision["time"]) <= now, "REVIEW_MISMATCH")
        result.update(independentAcceptance="ACCEPTED", status="STORAGE_REVIEW_ONLY")
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("packet", type=Path)
    parser.add_argument("source", type=Path)
    args = parser.parse_args()
    try:
        packet = parse_evidence_json(read_evidence_export(args.packet, 1024 * 1024))
        source = read_evidence_export(args.source, 8 * 1024 * 1024)
        result = review(packet, source, Decimal(time.time_ns()) / 10**9)
    except (OSError, ValueError, TypeError, OverflowError, RecursionError) as exc:
        result = dict(status=str(exc) if isinstance(exc, HandoffError) else "INVALID_EXPORT",
                      effectiveObjectWriteVerified=False, authorizedToExecute=False, protectedAdmission="BLOCKED")
    print(json.dumps(result, sort_keys=True))
    return 0 if result["status"] == "STORAGE_REVIEW_ONLY" else 1


if __name__ == "__main__":
    raise SystemExit(main())
