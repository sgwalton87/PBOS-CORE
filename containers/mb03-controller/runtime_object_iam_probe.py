"""Read-only, fail-closed effective Cloud Storage IAM probe from the actual Cloud Run runtime identity.

Never requests an impersonation token, changes IAM, writes objects, creates a
reservation, or touches Genesis. Run only as a separately authorized, isolated
probe with the reviewed existing staging runtime service account.
"""
import argparse
import http.client
import json
import sys
from urllib.parse import quote, urlencode

from rehearsal_storage_access import (
    BUCKET_READ, CREATE, DELETE, PRINCIPAL, READ, storage_access_plan
)
from writer_handoff import HandoffError, require

METADATA_HOST = "metadata.google.internal"
STORAGE_HOST = "storage.googleapis.com"
PERMISSIONS = frozenset((CREATE, DELETE, READ, BUCKET_READ))
# Cloud Storage JSON objects.testIamPermissions returns HTTP 400 for
# storage.objects.create on an object name, even for a project-owner caller.
# This cannot serve as the exact-attempt effective write-proof gate.
UNSUPPORTED_CREATE_REASON = "OBJECT_CREATE_TEST_UNSUPPORTED_FOR_EXACT_PATH"


class ProofMethodUnsupported(HandoffError):
    """The requested provider method cannot prove a required Gate A capability."""


def assert_provider_method_can_prove_plan(plan):
    """Check *before* reading runtime tokens or making any provider requests."""
    checks = plan["checks"]
    if any(c["permission"] == CREATE and c["object"] is not None for c in checks):
        raise ProofMethodUnsupported(UNSUPPORTED_CREATE_REASON)


def metadata_value(path, connect=http.client.HTTPConnection):
    connection = connect(METADATA_HOST, timeout=10)
    try:
        connection.request("GET", "/computeMetadata/v1/" + path,
                           headers={"Metadata-Flavor": "Google"})
        response = connection.getresponse()
        value = response.read(8193)
        require(response.status == 200 and len(value) < 8193
                and response.getheader("Metadata-Flavor") == "Google",
                "Cloud Run identity metadata unavailable")
        return value.decode("utf-8")
    finally:
        connection.close()


def runtime_identity_and_token(read_metadata=metadata_value):
    identity = read_metadata("instance/service-accounts/default/email").strip()
    require(identity == PRINCIPAL, "Runtime principal does not match pinned staging worker")
    token_record = json.loads(read_metadata("instance/service-accounts/default/token"))
    token = token_record.get("access_token")
    require(token_record.get("token_type") == "Bearer" and isinstance(token, str)
            and bool(token), "Authorized runtime token unavailable")
    return identity, token


def test_permission(case, token, request=None):
    """Only GET provider-native IAM method; no object data or mutations."""
    bucket, object_name, permission = case["bucket"], case["object"], case["permission"]
    require(permission in PERMISSIONS and isinstance(bucket, str) and bucket,
            "Unexpected permission request")
    if object_name is not None and permission == CREATE:
        raise ProofMethodUnsupported(UNSUPPORTED_CREATE_REASON)
    if object_name is None:
        require(permission == BUCKET_READ, "Object-less check must be bucket metadata")
        path = "/storage/v1/b/" + quote(bucket, safe="") + "/iam/testPermissions"
    else:
        require(isinstance(object_name, str) and bool(object_name),
                "Expected an exact nonempty object name")
        path = ("/storage/v1/b/" + quote(bucket, safe="") + "/o/"
                + quote(object_name, safe="") + "/iam/testPermissions")
    path += "?" + urlencode({"permissions": permission})
    if request is None:
        def request(path, token):
            connection = http.client.HTTPSConnection(STORAGE_HOST, timeout=15)
            try:
                connection.request("GET", path, headers={"Authorization": "Bearer " + token,
                                                      "Accept": "application/json"})
                response = connection.getresponse()
                raw = response.read(65537)
                return response.status, raw
            finally:
                connection.close()
    status, raw = request(path, token)
    require(status == 200 and len(raw) <= 65536, "Provider-native permission request inconclusive")
    result = json.loads(raw)
    require(isinstance(result, dict) and result.get("kind") == "storage#testIamPermissionsResponse"
            and isinstance(result.get("permissions"), list)
            and all(isinstance(x, str) for x in result["permissions"]),
            "Invalid provider IAM receipt")
    observed = permission in result["permissions"]
    expected = case["expected"] == "CAN_ACCESS"
    return {"bucket": bucket, "object": object_name, "permission": permission,
            "expected": case["expected"], "observed": "CAN_ACCESS" if observed else "CANNOT_ACCESS",
            "matches": observed == expected}


def execute_probe(plan, *, identity_and_token=runtime_identity_and_token, check=test_permission):
    # No token, network call, or apparent success for a method that cannot
    # certify the specific state/evidence/journal create rights.
    assert_provider_method_can_prove_plan(plan)
    identity, token = identity_and_token()
    require(identity == PRINCIPAL, "Incorrect audited runtime identity")
    checks = []
    for case in plan["checks"]:
        checks.append(check(case, token))
    matched = all(x["matches"] for x in checks) and len(checks) == len(plan["checks"])
    return {"status": "RUNTIME_OBJECT_IAM_PROBE_PASS" if matched else "RUNTIME_OBJECT_IAM_PROBE_BLOCKED",
            "runtimePrincipal": identity,
            "attemptNonce": plan["attemptNonce"],
            "source": "Cloud Storage JSON API objects/buckets.testIamPermissions",
            "method": "GET_ONLY",
            "matchesExpected": matched, "checks": checks,
            "rehearsalExecutionAuthorized": False, "missionExecutionAuthorized": False}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--attempt-nonce", required=True)
    parser.add_argument("--neighbor-attempt-nonce", required=True)
    args = parser.parse_args()
    try:
        plan = storage_access_plan(args.attempt_nonce, args.neighbor_attempt_nonce)
        result = execute_probe(plan)
        print(json.dumps(result, sort_keys=True))
        return 0 if result["matchesExpected"] else 1
    except ProofMethodUnsupported:
        print(json.dumps({
            "status": "RUNTIME_OBJECT_IAM_PROBE_BLOCKED",
            "stage": "PROVIDER_METHOD_PREFLIGHT",
            "reasonCode": UNSUPPORTED_CREATE_REASON,
            "requiredAction": "SEPARATELY_REVIEWED_EXACT_SCOPE_WRITE_PROOF",
            "effectiveObjectWriteVerified": False,
            "rehearsalExecutionAuthorized": False,
            "missionExecutionAuthorized": False,
        }, sort_keys=True), flush=True)
        return 1
    except (HandoffError, ValueError, TypeError, KeyError, OSError):
        # Keep a bounded public diagnostic; never print raw tokens, HTTP
        # responses, private fixture data, or exception text.
        print(json.dumps({
            "status": "RUNTIME_OBJECT_IAM_PROBE_BLOCKED",
            "stage": "RUNTIME_IDENTITY_OR_PROVIDER",
            "reasonCode": "RUNTIME_OR_PROVIDER_INCONCLUSIVE",
            "effectiveObjectWriteVerified": False,
            "rehearsalExecutionAuthorized": False,
            "missionExecutionAuthorized": False,
        }, sort_keys=True), flush=True)
        return 1


if __name__ == "__main__":
    sys.exit(main())
