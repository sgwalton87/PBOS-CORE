"""Plan rehearsal storage IAM and inspect exact objects without writing to storage."""
import argparse
import copy
from datetime import datetime, timezone
from functools import partial
import http.client
import json
import os
from pathlib import Path
import re
import ssl
import subprocess
import sys
from urllib.parse import quote

from rehearsal_gate import (ATTEMPT_ID, JOB, PROJECT, REHEARSAL_JOB, STAGING_PROJECT_NUMBER,
                            controller_storage_routes, digest, evidence_time, parse_evidence_json, read_review_export,
                            valid_generation)
from writer_custodian import preflight_access_token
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


def state_object_name(routes):
    return routes["statePrefix"] + "/genesis-state.json"


def package_object_name(routes):
    return routes["statePrefix"] + "/mission.json"


def journal_object_name(attempt):
    return "pbos-dispatch/rehearsals/" + attempt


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
    state = state_object_name(routes)
    lock = state + ".lock"
    package = package_object_name(routes)
    evidence_prefix = routes["evidencePrefix"] + "/"
    evidence = evidence_prefix + "0" * 64
    reservation = journal_object_name(attempt)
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
        other_state = state_object_name(other)
        other_lock = other_state + ".lock"
        forbidden.extend([(data, other_state, CREATE), (data, other_state, DELETE),
                          (data, other_lock, CREATE), (data, other_lock, DELETE),
                          (data, other["evidencePrefix"] + "/" + "0" * 64, CREATE),
                          (journal, journal_object_name(sibling), CREATE)])
    checks = [{"bucket": bucket, "object": key, "permission": permission, "expected": expected}
              for entries, expected in ((permitted, "CAN_ACCESS"), (forbidden, "CANNOT_ACCESS"))
              for bucket, key, permission in entries]
    return {"status": "REHEARSAL_STORAGE_ACCESS_PLAN", "project": PROJECT, "attemptNonce": attempt,
            "neighborAttemptNonce": sibling, "runtimePrincipal": PRINCIPAL,
            "proposedRolePermissions": {STATE_WRITER: [CREATE, DELETE], OBJECT_CREATOR: [CREATE]},
            "proposedBucketBindings": bindings, "checks": checks,
            "rehearsalExecutionAuthorized": False, "missionExecutionAuthorized": False}


def prepare_bucket_policy(bucket, snapshot, additions):
    """Retain the provider etag and every existing binding in a review-only policy."""
    require(isinstance(snapshot, dict) and snapshot.get("kind") == "storage#policy"
            and snapshot.get("resourceId") == f"projects/_/buckets/{bucket}",
            f"Expected the Cloud Storage IAM snapshot for {bucket}")
    etag, version, bindings = snapshot.get("etag"), snapshot.get("version"), snapshot.get("bindings")
    require(isinstance(etag, str) and bool(etag) and not any(char.isspace() for char in etag)
            and type(version) is int and version in (1, 3) and isinstance(bindings, list),
            f"Expected a complete IAM policy with an etag for {bucket}")
    for binding in bindings:
        require(isinstance(binding, dict) and isinstance(binding.get("role"), str)
                and "_withcond_" not in binding["role"] and isinstance(binding.get("members"), list)
                and all(isinstance(member, str) and member for member in binding["members"]),
                f"Incomplete IAM binding for {bucket}. Export the version-3 policy")
        if "condition" in binding:
            condition = binding["condition"]
            require(version == 3 and isinstance(condition, dict) and isinstance(condition.get("title"), str)
                    and isinstance(condition.get("expression"), str) and condition["expression"],
                    f"Incomplete conditional IAM binding for {bucket}. Export the version-3 policy")

    changes = []
    for addition in additions:
        role, title = addition["role"], addition["condition"]["title"]
        unscoped_members = {*addition["members"], "allUsers", "allAuthenticatedUsers"}
        require(not any(binding["role"] == role and "condition" not in binding
                        and unscoped_members.intersection(binding["members"]) for binding in bindings),
                f"The proposed rehearsal role already has an unconditional grant on {bucket}")
        existing = [binding for binding in bindings if binding.get("condition", {}).get("title") == title]
        require(not existing or (len(existing) == 1 and existing[0]["role"] == role
                and set(existing[0]["members"]) == set(addition["members"])
                and existing[0]["condition"]["expression"] == addition["condition"]["expression"]),
                f"The reviewed rehearsal condition conflicts with an existing binding on {bucket}")
        if not existing:
            changes.append(addition)
    policy = copy.deepcopy(snapshot)
    if changes:
        policy["version"] = 3
        policy["bindings"].extend(copy.deepcopy(changes))
    return {"bucket": bucket, "baselinePolicySha256": digest(snapshot), "proposedPolicySha256": digest(policy),
            "addedBindings": changes, "policy": policy}


def prepare_bucket_policies(plan, data_policy, journal_policy):
    data, journal = plan["proposedBucketBindings"][0]["bucket"], plan["proposedBucketBindings"][-1]["bucket"]
    policies = [prepare_bucket_policy(bucket, snapshot,
        [entry["binding"] for entry in plan["proposedBucketBindings"] if entry["bucket"] == bucket])
        for bucket, snapshot in ((data, data_policy), (journal, journal_policy))]
    # An addition-only policy must not preserve the runtime's managed writes to a different attempt.
    neighbor = plan.get("neighborAttemptNonce")
    neighbor_entries = storage_access_plan(neighbor)["proposedBucketBindings"] if neighbor else []
    runtime_members = {f"serviceAccount:{PRINCIPAL}", "allAuthenticatedUsers", "allUsers"}
    for proposal in policies:
        neighbor_expressions = {entry["binding"]["condition"]["expression"] for entry in neighbor_entries
                                if entry["bucket"] == proposal["bucket"]}
        for binding in proposal["policy"]["bindings"]:
            if binding["role"] not in plan["proposedRolePermissions"] or not runtime_members.intersection(binding["members"]):
                continue
            condition = binding.get("condition", {})
            managed = re.fullmatch(rf"mb03-rehearsal-(?:state|evidence|journal)-({ATTEMPT_ID})", condition.get("title", ""))
            require(not (managed and managed[1] != plan["attemptNonce"])
                    and condition.get("expression") not in neighbor_expressions,
                    f"Write grant for another rehearsal attempt on {proposal['bucket']}: "
                    f"{condition.get('title')}. Reconcile it before preparing a new policy")
    return {**plan, "status": "REHEARSAL_STORAGE_POLICIES_PREPARED", "proposedPolicies": policies}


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


def staging_bucket_metadata(bucket, read):
    metadata = read("storage", "buckets", "describe", f"gs://{bucket}", "--raw")
    require(metadata.get("name") == bucket and str(metadata.get("projectNumber")) == STAGING_PROJECT_NUMBER
            and metadata.get("iamConfiguration", {}).get("uniformBucketLevelAccess", {}).get("enabled") is True,
            "Expected a staging bucket with uniform bucket-level access")
    return metadata


def inspect_storage_access(plan, read=read_gcloud):
    for bucket in sorted({entry["bucket"] for entry in plan["checks"]}):
        staging_bucket_metadata(bucket, read)
    evaluated_at = datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")
    checks = [check_storage_permission(case, evaluated_at, read) for case in plan["checks"]]
    # Policy Troubleshooter runs against bucket resources with a supplied object
    # condition context. Its result is a policy diagnostic, not a provider-native
    # effective-permission receipt for the runtime principal on the object path.
    # A positive or negative match must not silently certify object-write access.
    return {**plan, "status": "REHEARSAL_STORAGE_IAM_INSPECTED", "evaluatedAt": evaluated_at,
            "checks": checks, "matchesExpected": all(case["matches"] for case in checks),
            "inspectionScope": "BUCKET_CONTEXT_POLICY_TROUBLESHOOTER",
            "effectiveObjectWriteVerified": False,
            "effectiveObjectWriteProofRequired": "PROVIDER_NATIVE_RUNTIME_PRINCIPAL_RECEIPT",
            "executionGate": "BLOCKED_PENDING_EFFECTIVE_OBJECT_WRITE_PROOF"}


def read_object_metadata(bucket, key, *, token):
    require(isinstance(token, str) and re.fullmatch(r"[!-~]+", token), "Local staging authentication unavailable")
    path = f"/storage/v1/b/{bucket}/o/{quote(key, safe='')}"
    path += "?fields=bucket,name,generation,eventBasedHold,temporaryHold,retentionExpirationTime,retention"
    connection = http.client.HTTPSConnection(STORAGE_SERVICE, timeout=20)
    try:
        connection.request("GET", path, headers={"Authorization": "Bearer " + token})
        response = connection.getresponse()
        require(response.status in (200, 404), f"Cloud Storage metadata read failed for {key} (HTTP {response.status})")
        data = response.read(65537)
        require(len(data) <= 65536, "Cloud Storage metadata response is too large")
        record = parse_evidence_json(data)
        require(isinstance(record, dict), f"Expected Cloud Storage metadata object for {key}")
        if response.status == 200:
            return record
        error = record.get("error", {})
        require(error.get("code") == 404 and error.get("message") == f"No such object: {bucket}/{key}",
                f"Cloud Storage did not confirm absence of {key}")
        return None
    except HandoffError:
        raise
    except (http.client.HTTPException, OSError, AttributeError, ValueError):
        raise HandoffError(f"Cloud Storage metadata read was inconclusive for {key}") from None
    finally:
        connection.close()


def checked_object_metadata(bucket, key, read_object):
    record = read_object(bucket, key)
    if record is not None:
        require(isinstance(record, dict) and record.get("bucket") == bucket and record.get("name") == key
                and valid_generation(record.get("generation")), "Cloud Storage object identity or generation did not match")
    return record


def metadata_flag(record, field):
    value = record.get(field, False)
    require(type(value) is bool, f"Invalid Cloud Storage metadata flag {field}")
    return value


def inspect_object_state(plan, expected_generation, *, read=read_gcloud, read_object, before_signing=False):
    """Check observed storage state separately from the runtime service account's IAM."""
    require(valid_generation(expected_generation), "Expected the reviewed state generation")
    expected_generation = str(expected_generation)
    attempt = plan["attemptNonce"]
    routes = controller_storage_routes(REHEARSAL_JOB, attempt)
    data, journal = routes["bucket"], routes["journalBucket"]
    metadata = {bucket: staging_bucket_metadata(bucket, read) for bucket in (data, journal)}
    for bucket, record in metadata.items():
        require(not metadata_flag(record.get("billing", {}), "requesterPays"),
                f"Requester Pays on {bucket} requires separate verification of runtime billing access")
    data_meta = metadata[data]
    versioning = metadata_flag(data_meta.get("versioning", {}), "enabled")
    retention_period = data_meta.get("retentionPolicy", {}).get("retentionPeriod", "0")
    require(re.fullmatch(r"[0-9]+", str(retention_period)), "Invalid rehearsal data bucket retention period")
    blockers = []
    if metadata_flag(data_meta, "defaultEventBasedHold"):
        blockers.append("The data bucket applies a default event-based hold to new locks")
    # The runtime fences the live generation via ifGenerationMatch. With Object
    # Versioning, replacing or deleting an unheld live object makes it noncurrent.
    if int(retention_period) and not versioning:
        blockers.append("The data bucket retention period prevents immediate lock removal without versioning")

    key = state_object_name(routes)
    state = checked_object_metadata(data, key, read_object)
    lock = checked_object_metadata(data, key + ".lock", read_object)
    reservation = checked_object_metadata(journal, journal_object_name(attempt), read_object)
    generation = str(state["generation"]) if state is not None else None
    if generation != expected_generation:
        blockers.append("The live rehearsal state is missing or its generation differs from review")
    if lock is not None:
        blockers.append("The rehearsal state lock already exists")
    if reservation is not None:
        blockers.append("The rehearsal journal reservation already exists")
    package_evidence = {}
    if before_signing:
        for bucket, record in metadata.items():
            if record["iamConfiguration"].get("publicAccessPrevention") != "enforced":
                blockers.append(f"Public access prevention is not enforced on {bucket}")
        protection = metadata[journal].get("retentionPolicy", {})
        period = protection.get("retentionPeriod") if isinstance(protection, dict) else None
        if not valid_generation(period) or int(period) < 31_536_000 or protection.get("isLocked") is not True:
            blockers.append("The dispatch journal requires locked retention of at least 365 days")
        lifecycle = metadata[journal].get("lifecycle", {})
        if not isinstance(lifecycle, dict) or lifecycle.get("rule", []) != []:
            blockers.append("The dispatch journal lifecycle must have no rules")
        package = checked_object_metadata(data, package_object_name(routes), read_object)
        package_evidence = {"packagePresent": package is not None,
                            "packageGeneration": str(package["generation"]) if package is not None else None}
        if package is not None:
            blockers.append("The rehearsal package already exists. Reconcile its generation before signing")
    checked_at = datetime.now(timezone.utc).isoformat(timespec="microseconds").replace("+00:00", "Z")
    if state is not None:
        if metadata_flag(state, "eventBasedHold") or metadata_flag(state, "temporaryHold"):
            blockers.append("The live rehearsal state has an active object hold")
        deadlines = [state["retentionExpirationTime"]] if "retentionExpirationTime" in state else []
        if "retention" in state:
            deadlines.append(state["retention"]["retainUntilTime"])
        if not versioning and any(evidence_time(deadline) > evidence_time(checked_at) for deadline in deadlines):
            blockers.append("The live rehearsal state is still within its retention period")
    return {"status": "REHEARSAL_STORAGE_OBJECTS_INSPECTED", "observedAt": checked_at, "attemptNonce": attempt,
            "dataBucket": data, "journalBucket": journal, "stateGeneration": generation,
            "expectedStateGeneration": expected_generation, "lockPresent": lock is not None,
            "journalReservationPresent": reservation is not None, "dataVersioningEnabled": versioning,
            **package_evidence, "objectsMatchReview": not blockers, "blockers": blockers,
            "rehearsalExecutionAuthorized": False, "missionExecutionAuthorized": False}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--attempt-nonce", required=True)
    parser.add_argument("--neighbor-attempt-nonce")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--inspect", action="store_true", help="Read bucket metadata and IAM Troubleshooter with gcloud")
    mode.add_argument("--inspect-objects", metavar="STATE_GENERATION",
                      help="Check the reviewed live state generation, lock and reservation with the local staging account")
    mode.add_argument("--inspect-before-signing", metavar="STATE_GENERATION",
                      help="Check the seed, lock, reservation and empty rehearsal package destination")
    mode.add_argument("--data-policy", type=Path, help="Version-3 API policy snapshot for the rehearsal data bucket")
    parser.add_argument("--journal-policy", type=Path, help="Version-3 API policy snapshot for the rehearsal journal bucket")
    args = parser.parse_args()
    if bool(args.data_policy) != bool(args.journal_policy):
        parser.error("Supply both local policy snapshots together")
    try:
        result = storage_access_plan(args.attempt_nonce, args.neighbor_attempt_nonce)
        passed = True
        if args.inspect:
            result = inspect_storage_access(result)
            passed = result["matchesExpected"]
        elif args.inspect_objects is not None or args.inspect_before_signing is not None:
            before_signing = args.inspect_before_signing is not None
            generation = args.inspect_before_signing if before_signing else args.inspect_objects
            require(valid_generation(generation), "Expected the reviewed state generation")
            # Some macOS Python installations have no default CA file. Use the
            # system bundle in that case, preserving explicit custodian trust settings.
            if (sys.platform == "darwin" and not ssl.get_default_verify_paths().cafile
                    and "SSL_CERT_FILE" not in os.environ and "SSL_CERT_DIR" not in os.environ
                    and Path("/etc/ssl/cert.pem").is_file()):
                os.environ["SSL_CERT_FILE"] = "/etc/ssl/cert.pem"
            read_object = partial(read_object_metadata, token=preflight_access_token())
            result = inspect_object_state(result, generation, read_object=read_object, before_signing=before_signing)
            passed = result["objectsMatchReview"]
        elif args.data_policy:
            result = prepare_bucket_policies(result, read_review_export(args.data_policy), read_review_export(args.journal_policy))
        print(json.dumps(result, sort_keys=True))
        return int(not passed)
    except HandoffError as error:
        parser.exit(1, f"Storage access inspection held: {error}\n")
    except (AttributeError, KeyError, TypeError, ValueError, OSError, subprocess.SubprocessError):
        parser.exit(1, "Storage access inspection held: malformed routing or provider evidence\n")


if __name__ == "__main__":
    raise SystemExit(main())
