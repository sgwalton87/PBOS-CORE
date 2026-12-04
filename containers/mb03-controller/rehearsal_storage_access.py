"""Plan and inspect object-scoped rehearsal IAM without exercising a write."""
import argparse
from datetime import datetime, timezone
import json
import re
import subprocess

from rehearsal_gate import (ATTEMPT_ID, JOB, PROJECT, REHEARSAL_JOB, STAGING_PROJECT_NUMBER,
                            controller_storage_routes, evidence_time, parse_evidence_json)
from writer_handoff import HandoffError, require

PRINCIPAL = f"{JOB}@{PROJECT}.iam.gserviceaccount.com"
STORAGE_SERVICE = "storage.googleapis.com"
OBJECT_TYPE = f"{STORAGE_SERVICE}/Object"
CREATE = "storage.objects.create"
DELETE = "storage.objects.delete"
READ = "storage.objects.get"
BUCKET_READ = "storage.buckets.get"
STATE_WRITER = f"projects/{PROJECT}/roles/pbosMb03RehearsalStateWriter"
OBJECT_CREATOR = f"projects/{PROJECT}/roles/pbosMb03RehearsalObjectCreator"


def object_resource(bucket, key):
    return f"projects/_/buckets/{bucket}/objects/{key}"


def conditional_binding(bucket, role, title, object_condition):
    return {"bucket": bucket, "binding": {"role": role, "members": [f"serviceAccount:{PRINCIPAL}"],
            "condition": {"title": title, "expression": f"resource.type == '{OBJECT_TYPE}' && ({object_condition})"}}}


def storage_access_plan(attempt, sibling=None):
    require(isinstance(attempt, str) and re.fullmatch(ATTEMPT_ID, attempt), "Expected a rehearsal attempt UUID")
    if sibling is not None:
        require(isinstance(sibling, str) and re.fullmatch(ATTEMPT_ID, sibling) and sibling != attempt,
                "Expected a distinct sibling rehearsal attempt UUID")
    routes = controller_storage_routes(REHEARSAL_JOB, attempt)
    data, journal = routes["bucket"], routes["journalBucket"]
    mission = controller_storage_routes(JOB)
    require(len({data, journal, mission["bucket"], mission["journalBucket"]}) == 4,
            "Expected separate mission, rehearsal, and journal buckets")
    state = routes["statePrefix"] + "/genesis-state.json"
    lock = state + ".lock"
    package = routes["statePrefix"] + "/mission.json"
    evidence_prefix = routes["evidencePrefix"] + "/"
    evidence = evidence_prefix + "0" * 64
    reservation = "pbos-dispatch/rehearsals/" + attempt
    bindings = [
        conditional_binding(data, STATE_WRITER, f"mb03-rehearsal-state-{attempt}",
                            f"resource.name == '{object_resource(data, state)}' || resource.name == '{object_resource(data, lock)}'"),
        conditional_binding(data, OBJECT_CREATOR, f"mb03-rehearsal-evidence-{attempt}",
                            f"resource.name.startsWith('{object_resource(data, evidence_prefix)}')"),
        conditional_binding(journal, OBJECT_CREATOR, f"mb03-rehearsal-journal-{attempt}",
                            f"resource.name == '{object_resource(journal, reservation)}'"),
    ]
    permitted = [(data, state, READ), (data, state, CREATE), (data, state, DELETE),
                 (data, lock, CREATE), (data, lock, DELETE), (data, package, READ),
                 (data, evidence, READ), (data, evidence, CREATE),
                 (journal, None, BUCKET_READ), (journal, reservation, CREATE)]
    forbidden = [(data, package, CREATE), (data, package, DELETE), (data, lock + "-other", CREATE),
                 (data, routes["evidencePrefix"] + "-other/" + "0" * 64, CREATE), (data, evidence, DELETE),
                 (journal, reservation, READ), (journal, reservation, DELETE), (journal, reservation + "-other", CREATE)]
    if sibling is not None:
        other = controller_storage_routes(REHEARSAL_JOB, sibling)
        require((other["bucket"], other["journalBucket"]) == (data, journal), "Rehearsal bucket routing changed")
        other_state = other["statePrefix"] + "/genesis-state.json"
        forbidden.extend([(data, other_state, CREATE), (data, other_state, DELETE),
                          (data, other["evidencePrefix"] + "/" + "0" * 64, CREATE),
                          (journal, "pbos-dispatch/rehearsals/" + sibling, CREATE)])
    checks = [{"bucket": bucket, "object": key, "permission": permission, "expected": expected}
              for entries, expected in ((permitted, "CAN_ACCESS"), (forbidden, "CANNOT_ACCESS"))
              for bucket, key, permission in entries]
    return {"status": "REHEARSAL_STORAGE_ACCESS_PLAN", "project": PROJECT, "attemptNonce": attempt,
            "neighborAttemptNonce": sibling, "runtimePrincipal": PRINCIPAL,
            "proposedRolePermissions": {STATE_WRITER: [CREATE, DELETE], OBJECT_CREATOR: [CREATE]},
            "proposedBucketBindings": bindings, "checks": checks,
            "rehearsalExecutionAuthorized": False, "missionExecutionAuthorized": False}


def read_gcloud(*args):
    try:
        output = subprocess.check_output(["gcloud", *args, "--project", PROJECT, "--format=json"],
                                         timeout=25, stderr=subprocess.DEVNULL)
        return parse_evidence_json(output)
    except (OSError, ValueError, subprocess.SubprocessError):
        raise HandoffError("Could not read staging IAM or bucket metadata with gcloud") from None


def check_storage_permission(case, evaluated_at, read):
    bucket, key, permission = case["bucket"], case["object"], case["permission"]
    resource = f"//{STORAGE_SERVICE}/projects/_/buckets/{bucket}"
    context = {}
    flags = []
    if key is not None:
        context = {"name": object_resource(bucket, key), "service": STORAGE_SERVICE, "type": OBJECT_TYPE}
        flags = [f"--resource-{attribute}={value}" for attribute, value in context.items()]
    result = read("policy-intelligence", "troubleshoot-policy", "iam", resource,
                  f"--principal-email={PRINCIPAL}", f"--permission={permission}", f"--request-time={evaluated_at}", *flags)
    request = result["accessTuple"]
    evaluated_context = request.get("conditionContext", {})
    require(request.get("principal") == PRINCIPAL and request.get("fullResourceName") == resource
            and request.get("permission") == permission
            and evidence_time(evaluated_context.get("request", {}).get("receiveTime")) == evidence_time(evaluated_at)
            and all(evaluated_context.get("resource", {}).get(key) == value for key, value in context.items()),
            "IAM Troubleshooter response does not match the requested rehearsal resource")
    observed = result.get("overallAccessState", "UNAVAILABLE")
    if observed not in ("CAN_ACCESS", "CANNOT_ACCESS", "UNKNOWN_INFO", "UNKNOWN_CONDITIONAL"):
        observed = "UNAVAILABLE"
    matched = not result.get("errors") and not result.get("error") and observed == case["expected"]
    return {**case, "observed": observed, "matches": matched}


def inspect_storage_access(plan, read=read_gcloud):
    for bucket in sorted({entry["bucket"] for entry in plan["checks"]}):
        metadata = read("storage", "buckets", "describe", f"gs://{bucket}", "--raw")
        require(metadata.get("name") == bucket and str(metadata.get("projectNumber")) == STAGING_PROJECT_NUMBER
                and metadata.get("iamConfiguration", {}).get("uniformBucketLevelAccess", {}).get("enabled") is True,
                "Expected a staging bucket with uniform bucket-level access")
    evaluated_at = datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")
    checks = [check_storage_permission(case, evaluated_at, read) for case in plan["checks"]]
    return {**plan, "status": "REHEARSAL_STORAGE_IAM_INSPECTED", "evaluatedAt": evaluated_at,
            "checks": checks, "matchesExpected": all(case["matches"] for case in checks)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--attempt-nonce", required=True)
    parser.add_argument("--neighbor-attempt-nonce")
    parser.add_argument("--inspect", action="store_true", help="Read bucket metadata and IAM Troubleshooter with gcloud")
    args = parser.parse_args()
    try:
        result = storage_access_plan(args.attempt_nonce, args.neighbor_attempt_nonce)
        if args.inspect:
            result = inspect_storage_access(result)
        print(json.dumps(result, sort_keys=True))
        return int(args.inspect and not result["matchesExpected"])
    except HandoffError as error:
        parser.exit(1, f"Storage access inspection held: {error}\n")
    except (AttributeError, KeyError, TypeError, ValueError, OSError, subprocess.SubprocessError):
        parser.exit(1, "Storage access inspection held: malformed routing or provider evidence\n")


if __name__ == "__main__":
    raise SystemExit(main())
