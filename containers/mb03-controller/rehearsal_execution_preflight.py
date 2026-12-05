"""Verify the staged executable rehearsal job and its numbered credential metadata."""
import argparse
import json
import re
from pathlib import Path

from rehearsal_execution_manifest import PROVIDER_FILE, PROVIDER_MOUNT
from rehearsal_gate import (HASH, REHEARSAL_CONTROLLER_MODE, REHEARSAL_JOB, REHEARSAL_WRITER_BOT_ID, cloud_run_env_secret_version,
                            cloud_run_secret_aliases, describe, digest, exact_count, execution_credential_versions,
                            literal_env, read_credential_version_metadata, read_review_export, require_broker_admin_reference,
                            require_rehearsal_execution_mode, require_separate_rehearsal_secrets, staging_secret_version)
from rehearsal_manifest import ARGS, COMMAND, SERVICE_ACCOUNT, indexed, job_template, readiness_job_template
from rehearsal_readiness import (observed_ready_job, readiness_job_binding, require_matching_job_spec,
                                 require_reviewable_job_metadata, verify_readiness_manifest_policy)
from writer_handoff import HandoffError, require

ACK_DRILL_ENV = "PBOS_REHEARSAL_DRAFT_ACK_DRILL"


def reviewed_execution_manifest(document, reviewed_sha):
    require(isinstance(document, dict), "Expected an executable rehearsal Job or renderer output")
    manifest, verification = document, None
    if document.keys() & {"manifest", "verification"}:
        require(set(document) == {"manifest", "verification"} and isinstance(document["manifest"], dict)
                and isinstance(document["verification"], dict), "Malformed executable rehearsal renderer output")
        manifest, verification = document["manifest"], document["verification"]
    require(isinstance(reviewed_sha, str) and re.fullmatch(HASH, reviewed_sha) and digest(manifest) == reviewed_sha,
            "Executable rehearsal manifest does not match the independently reviewed digest")
    template = readiness_job_template(manifest)
    task = template["template"]["spec"]
    container, = task["containers"]
    require(container["command"] == COMMAND and container["args"] == [*ARGS, REHEARSAL_CONTROLLER_MODE]
            and task["serviceAccountName"] == SERVICE_ACCOUNT
            and literal_env(container, "PBOS_EXPECTED_RUNTIME_SERVICE_ACCOUNT") == SERVICE_ACCOUNT
            and exact_count(template.get("taskCount"), 1) and exact_count(template.get("parallelism"), 1)
            and exact_count(task.get("maxRetries"), 0) and "envFrom" not in container,
            "Reviewed manifest does not describe the one-task executable rehearsal")
    env = indexed(container["env"], "name", "rehearsal environment variable")
    nonce = literal_env(container, "PBOS_REHEARSAL_STORAGE_ID")
    require_rehearsal_execution_mode(container, nonce)
    require(literal_env(container, "PBOS_REHEARSAL_WRITER_BOT_ID") == str(REHEARSAL_WRITER_BOT_ID),
            "Executable rehearsal does not use the reviewed fixture writer bot")
    ack_drill = ACK_DRILL_ENV in env
    if ack_drill:
        require(literal_env(container, ACK_DRILL_ENV) == "withhold-one-create-response",
                "Invalid executable rehearsal acknowledgment drill mode")
    versions = execution_credential_versions(manifest, container)
    require(len({resource.split("/")[-3] for resource in versions.values()}) == len(versions),
            "Rehearsal credentials must have separate Secret Manager names")
    require(literal_env(container, "PBOS_PROVIDER_SIGNING_KEY_FILE") == PROVIDER_FILE,
            "Executable rehearsal provider signing key path differs")
    literals = ("PBOS_REHEARSAL_EXECUTION_APPROVED", "PBOS_REHEARSAL_WRITER_BOT_ID",
                "PBOS_PROVIDER_SIGNING_KEY_FILE", "PBOS_PROVIDER_ID", "PBOS_PROVIDER_AUTHORITY_ID")
    if ack_drill:
        literals += (ACK_DRILL_ENV,)
    execution_env = {name: {"name": name, "value": literal_env(container, name)} for name in literals}
    aliases = cloud_run_secret_aliases(manifest)
    checkpoint = cloud_run_env_secret_version(container, "PBOS_CHECKPOINT_KEY_BASE64", aliases)
    require_separate_rehearsal_secrets((checkpoint,), "checkpoint credentials")
    broker_admin = "PBOS_MODEL_ADMIN_CREDENTIAL"
    admin_version = cloud_run_env_secret_version(container, broker_admin, aliases).rsplit("/", 1)[-1]
    require_broker_admin_reference(container, admin_version, aliases)
    execution_env.update({name: env[name] for name in (*versions, "PBOS_CHECKPOINT_KEY_BASE64", broker_admin)})
    verify_readiness_manifest_policy(manifest, task, container, execution_env=execution_env,
                                     execution_secret_mounts={PROVIDER_MOUNT: "private.pem"})
    summary = {"manifestSha256": reviewed_sha, "attemptNonce": nonce, "ackDrill": ack_drill,
               "writerBotId": REHEARSAL_WRITER_BOT_ID, "credentialVersions": versions,
               "rehearsalExecutionAuthorized": False, "missionExecutionAuthorized": False}
    if verification is not None:
        require(verification.get("status") == "REHEARSAL_EXECUTION_MANIFEST_PREPARED"
                and all(type(verification.get(key)) is type(expected) and verification[key] == expected
                        for key, expected in summary.items()),
                "Executable rehearsal renderer verification differs from its manifest")
    return manifest, summary


def verify_job_and_credentials(manifest, summary, job, read_versions):
    job_template(job, REHEARSAL_JOB)
    meta, _, generation = observed_ready_job(job)
    require_reviewable_job_metadata(meta, manifest)
    require_matching_job_spec(job, manifest)
    expected = summary["credentialVersions"].values()
    exports = read_versions(expected)
    require(isinstance(exports, list) and len(exports) == len(expected),
            "Expected metadata for both exact rehearsal credential versions")
    seen = set()
    for record in exports:
        require(isinstance(record, dict) and set(record) == {"name", "state"},
                "Expected only name and state for rehearsal credential metadata")
        resource = staging_secret_version(record["name"])
        require(resource in expected and resource not in seen,
                "Secret Manager metadata is duplicated or differs from the exact rehearsal credential references")
        require(record["state"] == "ENABLED", "Both exact rehearsal credential versions must be ENABLED")
        seen.add(resource)
    return {"status": "REHEARSAL_EXECUTION_PREFLIGHT_VERIFIED", "jobUid": meta["uid"], "jobGeneration": generation, **summary}


def verify_execution_preflight(document, reviewed_sha, job, versions):
    manifest, summary = reviewed_execution_manifest(document, reviewed_sha)
    return verify_job_and_credentials(manifest, summary, job, lambda _: versions)


def collect_execution_preflight(document, reviewed_sha, *, read_job=describe, read_version=read_credential_version_metadata):
    manifest, summary = reviewed_execution_manifest(document, reviewed_sha)
    before = read_job("jobs", REHEARSAL_JOB)
    version = before["metadata"].get("resourceVersion")
    require(isinstance(version, str) and bool(version) and version.strip() == version,
            "Expected a current rehearsal Job resourceVersion for live metadata inspection")
    report = verify_job_and_credentials(manifest, summary, before, lambda refs: [read_version(ref) for ref in refs])
    after = read_job("jobs", REHEARSAL_JOB)
    require_reviewable_job_metadata(after["metadata"], manifest)
    require(after["apiVersion"] == before["apiVersion"]
            and after["metadata"].get("resourceVersion") == version
            and readiness_job_binding(after) == readiness_job_binding(before),
            "Rehearsal Job changed during credential metadata inspection")
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", type=Path, required=True, help="Executable Job JSON or complete execution renderer output")
    parser.add_argument("--reviewed-manifest-sha", required=True)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--live", action="store_true", help="Read the staging Job and exact Secret Manager version metadata")
    source.add_argument("--job-export", type=Path)
    parser.add_argument("--secret-version-exports", type=Path, help="JSON array with only name and state for both versions")
    args = parser.parse_args()
    if args.live == (args.secret_version_exports is not None):
        parser.error("Use --live or supply both --job-export and --secret-version-exports")
    try:
        document = read_review_export(args.manifest)
        if args.live:
            report = collect_execution_preflight(document, args.reviewed_manifest_sha)
        else:
            report = verify_execution_preflight(document, args.reviewed_manifest_sha, read_review_export(args.job_export),
                                                read_review_export(args.secret_version_exports))
        print(json.dumps(report, sort_keys=True))
    except HandoffError as error:
        parser.exit(1, f"Execution preflight held: {error}\n")
    except (AttributeError, KeyError, TypeError, ValueError, OSError):
        parser.exit(1, "Execution preflight held: missing or malformed rehearsal evidence\n")


if __name__ == "__main__":
    main()
