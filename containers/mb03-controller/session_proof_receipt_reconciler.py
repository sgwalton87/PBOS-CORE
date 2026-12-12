"""Reconcile a secret-free MB03 Gen50 receipt bundle from stdin, offline.

The JSON root has exactly schemaVersion (integer 1), receipt (the unmodified
evaluate() result), before and after (each an array of 12 observations).
Each observation has exactly caseIndex, bucket, name, and metadata. Metadata
is null only for confirmed exact-object absence (as in read_object_metadata).
For a present object it contains exactly generation (decimal string),
eventBasedHold and temporaryHold (explicit booleans; normalize omitted
provider hold flags to false). The outer bucket and name bind either result.
Array order is immaterial for snapshots; receipt arrays retain source order.

Use separate owner-authorized metadata readbacks bracketing the same run.
This format has no free-text notes, credentials, URLs, raw provider payloads,
or approval fields. It cannot authenticate provenance, freshness, deployment,
or execution order. It checks the two pinned generations and requires absence
at all zero-precondition targets, including the package. The current state
must be unheld, and the neighbor's hold flags must match across snapshots.
Retention and other Gate A checks remain outside this reconciliation.

The legacy CREATE counters in the input receipt count matches to expected
session responses and cancellation outcomes. They establish neither effective
create permissions nor when the provider enforces them.
"""
import json
import sys

import resumable_create_permission_proof as proof
from rehearsal_storage_access import storage_access_plan
from writer_handoff import HandoffError

MAX_BYTES = 32768


class Blocked(ValueError):
    """A fixed, secret-free diagnostic."""


def unique_fields(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise Blocked("DUPLICATE_JSON_FIELD")
        result[key] = value
    return result


def same_json(actual, expected):
    # JSON equality avoids Python treating True, 1 and 1.0 as equal.
    return json.dumps(actual, sort_keys=True) == json.dumps(expected, sort_keys=True)


def reconcile_receipt(receipt, plan, cases):
    reads = [
        {"caseIndex": index, "expected": case["expected"],
         "observed": case["expected"], "matches": True}
        for index, case in enumerate(plan["checks"])
        if index not in proof.CREATE_INDICES
    ]
    creates = []
    for case in cases:
        expect_session = case["expected"] == "CAN_ACCESS"
        row = {"caseIndex": case["caseIndex"], "matches": True,
               "observed": "SESSION_200_CANCELLED_499" if expect_session else "DENIED_403",
               "sessionStarted": expect_session}
        if expect_session:
            row["sessionCancelled"] = True
        creates.append(row)

    expected = {
        "status": "MB03_SESSION_CREATE_PROBE_REVIEW_RECEIPT",
        "runtimePrincipal": proof.PRINCIPAL,
        "attempt": proof.ATTEMPT,
        "scope": "PROVIDER_GET_READS_AND_CREATE_SESSION_INITIATION_CANCEL_ONLY",
        "providerReadChecksPassed": len(reads),
        "createChecksPassed": len(creates),
        "positiveCreate": len(proof.PERMITTED_INDICES),
        "negativeCreate": len(proof.DENIED_INDICES),
        "dataUploadPerformed": False,
        "effectiveObjectWriteVerified": False,
        "independentReceiptAcceptanceRequired": True,
        "externalObjectMetadataReconciliationRequired": True,
        "rehearsalExecutionAuthorized": False,
        "missionExecutionAuthorized": False,
        "mb03Certified": False,
    }
    if not isinstance(receipt, dict) or set(receipt) != expected.keys() | {"readChecks", "createChecks"}:
        raise Blocked("INVALID_RECEIPT_SCHEMA")
    if not same_json({key: receipt[key] for key in expected}, expected):
        raise Blocked("RECEIPT_HEADER_MISMATCH")
    for key, rows in (("readChecks", reads), ("createChecks", creates)):
        actual = receipt[key]
        if not isinstance(actual, list) or len(actual) != len(rows):
            raise Blocked("INCOMPLETE_PERMISSION_MATRIX")
        for evidence, canonical in zip(actual, rows):
            if not same_json(evidence, canonical):
                raise Blocked("PERMISSION_CASE_%02d_MISMATCH" % canonical["caseIndex"])


def reconcile_snapshot(rows, cases):
    if not isinstance(rows, list) or len(rows) != len(cases):
        raise Blocked("INCOMPLETE_METADATA_SNAPSHOT")
    by_index = {}
    for row in rows:
        if not isinstance(row, dict) or set(row) != {"caseIndex", "bucket", "name", "metadata"}:
            raise Blocked("INVALID_METADATA_ROW")
        index = row["caseIndex"]
        if type(index) is not int or index not in proof.CREATE_INDICES or index in by_index:
            raise Blocked("INVALID_OR_DUPLICATE_METADATA_INDEX")
        by_index[index] = row

    for case in cases:
        index = case["caseIndex"]
        row = by_index[index]
        if (row["bucket"], row["name"]) != (case["bucket"], case["object"]):
            raise Blocked("METADATA_CASE_%02d_IDENTITY_MISMATCH" % index)
        metadata = row["metadata"]
        generation = case["ifGenerationMatch"]
        if generation == "0":
            valid = metadata is None
        else:
            valid = (
                isinstance(metadata, dict)
                and set(metadata) == {"generation", "eventBasedHold", "temporaryHold"}
                and metadata["generation"] == generation
                and type(metadata["eventBasedHold"]) is bool
                and type(metadata["temporaryHold"]) is bool
            )
        if not valid:
            raise Blocked("METADATA_CASE_%02d_BASELINE_MISMATCH" % index)
        if index == 1 and (metadata["eventBasedHold"] or metadata["temporaryHold"]):
            raise Blocked("METADATA_CASE_01_ACTIVE_HOLD")
    return by_index


def reconcile(bundle):
    if (not isinstance(bundle, dict) or set(bundle) != {"schemaVersion", "receipt", "before", "after"}
            or type(bundle["schemaVersion"]) is not int or bundle["schemaVersion"] != 1):
        raise Blocked("INVALID_BUNDLE_SCHEMA")
    plan = storage_access_plan(proof.ATTEMPT, proof.NEIGHBOR)
    cases = proof.exact_cases(plan)
    reconcile_receipt(bundle["receipt"], plan, cases)
    before = reconcile_snapshot(bundle["before"], cases)
    after = reconcile_snapshot(bundle["after"], cases)
    for index in before:
        if before[index]["metadata"] != after[index]["metadata"]:
            raise Blocked("METADATA_CASE_%02d_CHANGED" % index)


def main():
    result = {
        "status": "MB03_SESSION_RECEIPT_OFFLINE_BLOCKED",
        "providerEnforcementTiming": "UNPROVED",
        "effectiveObjectWriteVerified": False,
        "independentLiveMethodAcceptanceVerified": False,
        "gateAVerified": False,
        "rehearsalExecutionAuthorized": False,
        "missionExecutionAuthorized": False,
        "mb03Certified": False,
    }
    exit_code = 1
    try:
        if len(sys.argv) != 1:
            raise Blocked("EXPECTED_JSON_ON_STDIN")
        data = sys.stdin.buffer.read(MAX_BYTES + 1)
        if len(data) > MAX_BYTES:
            raise Blocked("BUNDLE_TOO_LARGE")
        bundle = json.loads(data.decode("utf-8"), object_pairs_hook=unique_fields)
        reconcile(bundle)
        receipt = bundle["receipt"]
        result["expectedCreateSessionOutcomeMatches"] = {
            "total": receipt["createChecksPassed"],
            "sessionStartedAndCancelled": receipt["positiveCreate"],
            "sessionInitiationDenied": receipt["negativeCreate"],
        }
        result["status"] = "MB03_SESSION_RECEIPT_OFFLINE_RECONCILED_REVIEW_ONLY"
        exit_code = 0
    except Blocked as exc:
        result["reasonCode"] = str(exc)
    except (ValueError, TypeError, RecursionError, OSError, HandoffError):
        result["reasonCode"] = "INVALID_OR_INCONCLUSIVE_BUNDLE"
    print(json.dumps(result, sort_keys=True))
    return exit_code


if __name__ == "__main__":
    sys.exit(main())
