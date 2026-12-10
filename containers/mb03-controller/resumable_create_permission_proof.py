"""MB03 Generation-50: exact-object CREATE proof via start/cancel upload sessions.

No object data is ever uploaded. This module never sends PUT, PATCH,
object DELETE, or media upload requests. Session DELETE cancels a
temporary capability, not an object. Any session that cannot be
cancelled blocks the proof and MUST be escalated immediately.

The code is inert by default: execution requires --execute and a
separately recorded human approval for this exact method and image.
"""
import argparse
import http.client
import json
import re
import sys
from urllib.parse import parse_qs, quote, urlencode, urlsplit

from rehearsal_storage_access import CREATE, PRINCIPAL, storage_access_plan, read_object_metadata
from runtime_object_iam_probe import runtime_identity_and_token, test_permission
from writer_handoff import HandoffError, require

ATTEMPT = "1de355a4-a25a-44bd-8086-ba546b5613b0"
NEIGHBOR = "9397d8a8-a7d8-4274-a72b-7f7490fb2543"
CLOUD_HOST = "storage.googleapis.com"
BUCKET = "pbos-genesis-staging-mb03-rehearsal"
JOURNAL_BUCKET = "pbos-genesis-staging-mb03-rehearsal-journal"
STATE_GENERATION = "1796885104160993"
NEIGHBOR_STATE_GENERATION = "1796753211994893"
# Exact canonical CREATE checks from the pinned 24-check storage plan.
CREATE_INDICES = (1, 3, 7, 9, 10, 12, 13, 17, 18, 20, 22, 23)
PERMITTED_INDICES = (1, 3, 7, 9)
DENIED_INDICES = (10, 12, 13, 17, 18, 20, 22, 23)
STATE_ROOT = "rehearsals/" + ATTEMPT + "/state/"
EVIDENCE_ROOT = "rehearsals/" + ATTEMPT + "/evidence/"
NEIGHBOR_STATE_ROOT = "rehearsals/" + NEIGHBOR + "/state/"
NEIGHBOR_EVIDENCE_ROOT = "rehearsals/" + NEIGHBOR + "/evidence/"
JOURNAL_ROOT = "pbos-dispatch/rehearsals/"
ZERO_HASH = "0" * 64
# Both bucket and full object name are pinned. A changed route fails closed.
EXACT_CREATE_PATHS = {
    1: (BUCKET, STATE_ROOT + "genesis-state.json"),
    3: (BUCKET, STATE_ROOT + "genesis-state.json.lock"),
    7: (BUCKET, EVIDENCE_ROOT + ZERO_HASH),
    9: (JOURNAL_BUCKET, JOURNAL_ROOT + ATTEMPT),
    10: (BUCKET, STATE_ROOT + "mission.json"),
    12: (BUCKET, STATE_ROOT + "genesis-state.json.lock-other"),
    13: (BUCKET, "rehearsals/" + ATTEMPT + "/evidence-other/" + ZERO_HASH),
    17: (JOURNAL_BUCKET, JOURNAL_ROOT + ATTEMPT + "-other"),
    18: (BUCKET, NEIGHBOR_STATE_ROOT + "genesis-state.json"),
    20: (BUCKET, NEIGHBOR_STATE_ROOT + "genesis-state.json.lock"),
    22: (BUCKET, NEIGHBOR_EVIDENCE_ROOT + ZERO_HASH),
    23: (JOURNAL_BUCKET, JOURNAL_ROOT + NEIGHBOR),
}


class ProbeBlocked(Exception):
    def __init__(self, code):
        self.code = code
        super().__init__(code)


def exact_cases(plan):
    require(plan["runtimePrincipal"] == PRINCIPAL and plan["attemptNonce"] == ATTEMPT
            and plan["neighborAttemptNonce"] == NEIGHBOR,
            "Exact MB03 rehearsal identity mismatch")
    require(len(plan["checks"]) == 24, "Pinned 24-case IAM plan changed")
    cases = []
    for idx in CREATE_INDICES:
        case = plan["checks"][idx]
        require(case["permission"] == CREATE and
                (case["bucket"], case["object"]) == EXACT_CREATE_PATHS[idx],
                "Pinned object creation path differs from approved plan")
        expected = "CAN_ACCESS" if idx in PERMITTED_INDICES else "CANNOT_ACCESS"
        require(case["expected"] == expected, "Expected authorization polarity changed")
        generation = STATE_GENERATION if idx == 1 else NEIGHBOR_STATE_GENERATION if idx == 18 else "0"
        cases.append({"caseIndex": idx, "bucket": case["bucket"],
                      "object": case["object"], "expected": expected,
                      "ifGenerationMatch": generation})
    require(len(cases) == 12 and sum(c["expected"] == "CAN_ACCESS" for c in cases) == 4,
            "Exact Generation-50 creation matrix changed")
    return cases


def http_request(method, path, *, token=None, body=b"", headers=None):
    if method not in ("POST", "DELETE"):
        raise ProbeBlocked("DISALLOWED_HTTP_METHOD")
    connection = http.client.HTTPSConnection(CLOUD_HOST, timeout=12)
    try:
        request_headers = {"Accept": "application/json", **(headers or {})}
        if token:
            request_headers["Authorization"] = "Bearer " + token
        connection.request(method, path, body=body, headers=request_headers)
        response = connection.getresponse()
        location = response.getheader("Location")
        data = response.read(8193)
        if len(data) > 8192:
            raise ProbeBlocked("PROVIDER_RESPONSE_OVERSIZE")
        return response.status, location
    finally:
        connection.close()


def initiation_path(case):
    # All names originate in the exact 24-case canonical plan, never caller input.
    return ("/upload/storage/v1/b/" + quote(case["bucket"], safe="") + "/o?"
            + urlencode({"uploadType": "resumable",
                         "name": case["object"],
                         "ifGenerationMatch": case["ifGenerationMatch"]}))


def cancel_path(location, bucket, object_name):
    # Location is a *bearer capability*. Never log, persist or return it.
    if not isinstance(location, str) or len(location) > 4096:
        raise ProbeBlocked("SESSION_LOCATION_MISSING_OR_INVALID")
    parsed = urlsplit(location)
    prefix = "/upload/storage/v1/b/" + quote(bucket, safe="") + "/o"
    try:
        query = parse_qs(parsed.query, keep_blank_values=True, strict_parsing=True)
    except ValueError:
        raise ProbeBlocked("SESSION_LOCATION_QUERY_INVALID") from None
    if not (parsed.scheme == "https" and parsed.hostname == CLOUD_HOST
            and parsed.port in (None, 443) and parsed.path == prefix
            and not parsed.username and not parsed.password and not parsed.fragment
            and query.get("uploadType") == ["resumable"]
            and query.get("name") == [object_name]
            and len(query.get("upload_id", [])) == 1 and bool(query["upload_id"][0])):
        raise ProbeBlocked("SESSION_LOCATION_NOT_EXACT_STORAGE_OBJECT")
    return parsed.path + "?" + parsed.query


def assert_state_generation_fresh(token, read_object=read_object_metadata):
    """Check the current attempt's state generation before creating any session.

    The runtime is allowed to read its own state. The neighboring attempt
    requires a separate operator-authorized generation readback.
    """
    name = STATE_ROOT + "genesis-state.json"
    try:
        record = read_object(BUCKET, name, token=token)
    except Exception:
        raise ProbeBlocked("STATE_GENERATION_READ_INCONCLUSIVE") from None
    if not isinstance(record, dict) or record.get("bucket") != BUCKET or record.get("name") != name:
        raise ProbeBlocked("STATE_GENERATION_IDENTITY_MISMATCH")
    if str(record.get("generation")) != STATE_GENERATION:
        raise ProbeBlocked("STATE_GENERATION_DRIFT")
    return True


def run_one(case, token, request=http_request):
    headers = {"Content-Type": "application/json; charset=UTF-8",
               "X-Upload-Content-Type": "application/octet-stream",
               "Content-Length": "2"}
    try:
        status, location = request("POST", initiation_path(case),
                                   token=token, body=b"{}", headers=headers)
    except Exception:
        raise ProbeBlocked("CREATE_CASE_%02d_INIT_TRANSPORT_INCONCLUSIVE" %
                           case["caseIndex"]) from None
    if status == 403:
        if location:
            raise ProbeBlocked("CREATE_CASE_%02d_DENIAL_WITH_SESSION_LOCATION" %
                               case["caseIndex"])
        if case["expected"] == "CANNOT_ACCESS":
            return {"caseIndex": case["caseIndex"],
                    "observed": "DENIED_403", "matches": True, "sessionStarted": False}
        raise ProbeBlocked("CREATE_CASE_%02d_EXPECTED_ALLOW_DENIED_403" % case["caseIndex"])
    if status != 200:
        raise ProbeBlocked("CREATE_CASE_%02d_HTTP_%d_INCONCLUSIVE" %
                           (case["caseIndex"], status))
    # Immediately cancel every accepted session, *including* unexpected grants.
    # There is no code path that performs a data upload.
    try:
        path = cancel_path(location, case["bucket"], case["object"])
    except ProbeBlocked:
        raise ProbeBlocked("CREATE_CASE_%02d_MISSING_VALID_SESSION_LOCATION" %
                           case["caseIndex"]) from None
    try:
        cancel_status, _ = request("DELETE", path, body=b"",
                                   headers={"Content-Length": "0"})
    except Exception:
        raise ProbeBlocked("CREATE_CASE_%02d_CANCEL_UNCONFIRMED" %
                           case["caseIndex"]) from None
    if cancel_status != 499:
        raise ProbeBlocked("CREATE_CASE_%02d_CANCEL_HTTP_%d_UNCONFIRMED" %
                           (case["caseIndex"], cancel_status))
    if case["expected"] == "CANNOT_ACCESS":
        raise ProbeBlocked("CREATE_CASE_%02d_FORBIDDEN_SESSION_CREATED_AND_CANCELLED" %
                           case["caseIndex"])
    return {"caseIndex": case["caseIndex"], "observed": "SESSION_200_CANCELLED_499",
            "matches": True, "sessionStarted": True, "sessionCancelled": True}


def evaluate(*, identity_and_token=runtime_identity_and_token,
             request=http_request, read_check=test_permission,
             state_generation_check=assert_state_generation_fresh):
    plan = storage_access_plan(ATTEMPT, NEIGHBOR)
    cases = exact_cases(plan)
    try:
        identity, token = identity_and_token()
    except Exception:
        raise ProbeBlocked("RUNTIME_IDENTITY_TOKEN_INCONCLUSIVE") from None
    if identity != PRINCIPAL:
        raise ProbeBlocked("WRONG_RUNTIME_IDENTITY")

    # Verify all object GET/DELETE and bucket GET permissions first, without
    # creating even temporary upload sessions when basic permissions fail.
    read_records = []
    for idx, item in enumerate(plan["checks"]):
        if item["permission"] == CREATE:
            continue
        try:
            result = read_check(item, token)
        except Exception:
            raise ProbeBlocked("READ_CASE_%02d_INCONCLUSIVE" % idx) from None
        if not result.get("matches"):
            raise ProbeBlocked("READ_CASE_%02d_MISMATCH" % idx)
        read_records.append({"caseIndex": idx, "expected": item["expected"],
                             "observed": result.get("observed"), "matches": True})
    if len(read_records) != 12:
        raise ProbeBlocked("INCOMPLETE_READ_PERMISSION_MATRIX")
    # A historical operator readback is not a fresh runtime verification.
    # No upload session may start when the observed owned state has drifted.
    try:
        state_verified = state_generation_check(token)
    except ProbeBlocked:
        raise
    except Exception:
        raise ProbeBlocked("STATE_GENERATION_READ_INCONCLUSIVE") from None
    if state_verified is not True:
        raise ProbeBlocked("STATE_GENERATION_NOT_VERIFIED")

    create_records = []
    for case in cases:
        create_records.append(run_one(case, token, request=request))
    if len(create_records) != len(CREATE_INDICES) or not all(r["matches"] for r in create_records):
        raise ProbeBlocked("INCOMPLETE_EXACT_CREATE_MATRIX")
    return {"status": "MB03_SESSION_CREATE_PROBE_REVIEW_RECEIPT",
            "runtimePrincipal": identity, "attempt": ATTEMPT,
            "scope": "PROVIDER_GET_READS_AND_CREATE_SESSION_INITIATION_CANCEL_ONLY",
            "providerReadChecksPassed": len(read_records),
            "createChecksPassed": len(create_records),
            "positiveCreate": len(PERMITTED_INDICES),
            "negativeCreate": len(DENIED_INDICES),
            "readChecks": read_records, "createChecks": create_records,
            "dataUploadPerformed": False,
            "effectiveObjectWriteVerified": False,
            "independentReceiptAcceptanceRequired": True,
            "externalObjectMetadataReconciliationRequired": True,
            "rehearsalExecutionAuthorized": False,
            "missionExecutionAuthorized": False,
            "mb03Certified": False}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--attempt-nonce", required=True)
    parser.add_argument("--neighbor-attempt-nonce", required=True)
    parser.add_argument("--execute", action="store_true")
    args = parser.parse_args()
    try:
        if args.attempt_nonce != ATTEMPT or args.neighbor_attempt_nonce != NEIGHBOR:
            raise ProbeBlocked("ATTEMPT_OR_NEIGHBOR_MISMATCH")
        cases = exact_cases(storage_access_plan(ATTEMPT, NEIGHBOR))
        if not args.execute:
            print(json.dumps({"status": "MB03_REVIEW_ONLY_NO_PROVIDER_CALLS",
                              "principal": PRINCIPAL, "caseIndices": [c["caseIndex"] for c in cases],
                              "sessionMethods": ["POST_START", "DELETE_CANCEL"],
                              "noDataUploads": True, "authorizedToExecute": False}, sort_keys=True))
            return 0
        record = evaluate()
        print(json.dumps(record, sort_keys=True))
        return 0
    except ProbeBlocked as exc:
        print(json.dumps({"status": "MB03_SESSION_CREATE_PROOF_BLOCKED",
                          "reasonCode": exc.code, "writeVerified": False,
                          "missionExecutionAuthorized": False}, sort_keys=True))
        return 1
    except (HandoffError, ValueError, TypeError, KeyError, OSError):
        # No raw provider messages, token, session URLs or traceback in logs.
        print(json.dumps({"status": "MB03_SESSION_CREATE_PROOF_BLOCKED",
                          "reasonCode": "IDENTITY_OR_PROVIDER_INCONCLUSIVE",
                          "writeVerified": False,
                          "missionExecutionAuthorized": False}, sort_keys=True))
        return 1


if __name__ == "__main__":
    sys.exit(main())
