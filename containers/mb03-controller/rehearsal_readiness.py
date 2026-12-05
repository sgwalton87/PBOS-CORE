"""Review a bindings-only rehearsal job update and verify its readiness execution."""
import argparse
import copy
import json
import re
import time
from pathlib import Path

from rehearsal_gate import (ATTEMPT_ID, HASH, PROJECT, REGION, REHEARSAL_JOB, STAGING_PROJECT_NUMBER, MissingRehearsalStdoutMarker,
                            cloud_run_secret_aliases, cloud_run_secret_version, completed_rehearsal_execution,
                            controller_runtime_policy_sha, describe, describe_execution, digest, drill_stdout,
                            evidence_time, exact_count, literal_env, read_evidence_export, read_review_export,
                            rehearsal_neon_binding, rehearsal_stdout_marker, require_disposable_execution,
                            require_separate_rehearsal_secrets, reviewed_playbook_source, storage_bindings, valid_generation)
from rehearsal_manifest import (ARGS, COMMAND, OPERATOR_MOUNT, REHEARSAL_PINS, REHEARSAL_ROLE, SERVICE_ACCOUNT,
                                SHARED_MOUNTS, SHARED_SECRET_MOUNTS, STATE_MOUNTS, STAGING_SECRETS, indexed, job_template,
                                read_readiness_job, readiness_env, readiness_job_template, secret_volume)
from successor_handoff import REHEARSAL_WORKER_IMAGE, h
from writer_handoff import HandoffError, require

SCHEMA = "pbos.mb03.rehearsal-bindings.v1"
STATUS = "REHEARSAL_BINDINGS_VERIFIED"
STORAGE_POLICY = Path(__file__).resolve().parents[2] / "pbos/genesis-state/mb03-storage-routes.json"
STDOUT_COLLECTION_SECONDS = 50
STDOUT_RETRY_DELAYS = (2, 4, 8)


def readiness_stdout(logs, expected, execution_name, started, completed):
    entry, payload = rehearsal_stdout_marker(logs, SCHEMA, STATUS, execution_name, started, completed)
    require(set(payload) == set(expected) and all(type(payload[k]) is type(v) and payload[k] == v for k, v in expected.items()),
            "Readiness marker differs from the reviewed bindings")
    return {"logInsertId": entry["insertId"], "timestamp": entry["timestamp"], "receiptSha256": digest(payload)}


def verify_readiness_mounts(manifest, task, container, nonce, db_ref, *, execution_secret_mounts=None):
    mounts = indexed(container.get("volumeMounts", []), "mountPath", "readiness mount path")
    volumes = indexed(task.get("volumes", []), "name", "readiness volume")
    secret_mounts = {**SHARED_SECRET_MOUNTS, OPERATOR_MOUNT: "public.pem", **(execution_secret_mounts or {})}
    require(set(mounts) == {*STATE_MOUNTS, *SHARED_MOUNTS, *secret_mounts}
            and set(volumes) == {mount["name"] for mount in mounts.values()} and len(volumes) == len(mounts),
            "Readiness requires separate fixture and shared mounts with no additional volumes")
    aliases = cloud_run_secret_aliases(manifest)
    for path, mount in mounts.items():
        require(set(mount) <= {"name", "mountPath", "readOnly"} and mount.get("readOnly", True) is True,
                "Readiness mounts must not be writable or redirected")
        volume = volumes[mount["name"]]
        if path in secret_mounts:
            name, version = secret_volume(volume, secret_mounts[path])
            resource = cloud_run_secret_version(name, version, aliases, path)
            if path == OPERATOR_MOUNT:
                require_separate_rehearsal_secrets((resource,), "readiness credentials")
                require(resource == f"{STAGING_SECRETS}{name}/versions/{version}" and name != db_ref["name"],
                        "Readiness operator and Neon references must use separate staging secrets without redirection")
        else:
            csi = volume.get("csi", {})
            require(set(volume) == {"name", "csi"} and set(csi) == {"driver", "readOnly", "volumeAttributes"}
                    and csi["driver"] == "gcsfuse.run.googleapis.com" and csi["readOnly"] is True
                    and set(csi["volumeAttributes"]) == {"bucketName", "mountOptions"},
                    "Readiness storage volumes must use read-only GCS mounts")
    db_version = cloud_run_secret_version(db_ref["name"], db_ref["key"], aliases, "readiness Neon")
    require_separate_rehearsal_secrets((db_version,), "readiness credentials")
    require(db_version == f"{STAGING_SECRETS}{db_ref['name']}/versions/{db_ref['key']}",
            "Readiness Neon reference must identify its staging secret without redirection")

    policy = read_review_export(STORAGE_POLICY)
    root = f"gs://{policy['rehearsalBucket']}/rehearsals/{nonce}"
    require(storage_bindings(task) == {"stateDestination": f"{root}/state", "evidenceDestination": f"{root}/evidence",
                                      "dispatchJournal": f"gs://{policy['rehearsalJournalBucket']}"},
            "Readiness storage routes differ from the reviewed disposable attempt")


def verify_readiness_manifest_policy(manifest, task, container, *, execution_env=None, execution_secret_mounts=None):
    image = container["image"]
    require(isinstance(image, str) and re.fullmatch(re.escape(h.CONTROLLER) + HASH, image),
            "Unpinned staging readiness controller image")
    require(literal_env(container, "PBOS_PLAYBOOK_IMAGE") == REHEARSAL_WORKER_IMAGE
            and all(literal_env(container, name) == pin for name, pin in REHEARSAL_PINS.items()),
            "Readiness manifest differs from the reviewed worker or controller runtime pins")
    nonce = literal_env(container, "PBOS_REHEARSAL_STORAGE_ID")
    authority = literal_env(container, "PBOS_DISPOSABLE_AUTHORITY_ID")
    seed = literal_env(container, "PBOS_REHEARSAL_STATE_SHA256")
    operator = literal_env(container, "PBOS_APPROVAL_PUBLIC_KEY_SHA256")
    provider = literal_env(container, "PBOS_PROVIDER_PUBLIC_KEY_SHA256")
    require(re.fullmatch(ATTEMPT_ID, nonce) and re.fullmatch(ATTEMPT_ID, authority) and re.fullmatch(HASH, seed)
            and re.fullmatch(HASH, operator) and re.fullmatch(HASH, provider) and operator != provider,
            "Readiness manifest has invalid seed, authority or public-key pins")
    neon_binding = rehearsal_neon_binding(container)
    env = indexed(container["env"], "name", "readiness environment variable")
    db_entry = env.get("PBOS_DATABASE_URL", {})
    db_ref = db_entry.get("valueFrom", {}).get("secretKeyRef", {})
    require(set(db_ref) == {"name", "key"}, "Readiness Neon database requires a numbered secret reference")
    expected = readiness_env(container, attempt=nonce, authority=authority, state_sha=seed, operator=operator,
        host=literal_env(container, "PBOS_EXPECTED_NEON_HOST"), journal_bucket=literal_env(container, "PBOS_DISPATCH_JOURNAL_BUCKET"),
        db_ref=db_ref, neon_binding=neon_binding)
    expected.update(execution_env or {})
    require(env == expected and "envFrom" not in container, "Unexpected readiness environment or credential reference")
    verify_readiness_mounts(manifest, task, container, nonce, db_ref, execution_secret_mounts=execution_secret_mounts)
    return neon_binding


def reviewed_readiness_workload(manifest, reviewed_sha):
    require(isinstance(reviewed_sha, str) and re.fullmatch(HASH, reviewed_sha) and digest(manifest) == reviewed_sha,
            "Rehearsal manifest does not match the independently reviewed digest")
    expected = readiness_job_template(manifest)
    planned_task = expected["template"]["spec"]
    planned, = planned_task["containers"]
    require(manifest["kind"] == "Job" and manifest["metadata"]["name"] == REHEARSAL_JOB
            and planned["command"] == COMMAND and planned["args"] == [*ARGS, "--verify-rehearsal-bindings"]
            and planned_task["serviceAccountName"] == SERVICE_ACCOUNT and exact_count(expected.get("taskCount"), 1)
            and exact_count(expected.get("parallelism"), 1) and exact_count(planned_task.get("maxRetries"), 0)
            and all(literal_env(planned, name) == "false" for name in
                    ("PBOS_MISSION_EXECUTION_APPROVED", "PBOS_REHEARSAL_EXECUTION_APPROVED")),
            "Reviewed manifest does not describe the one-task read-only rehearsal")
    return planned_task, planned, verify_readiness_manifest_policy(manifest, planned_task, planned)


def observed_ready_job(job):
    meta, status = job["metadata"], job["status"]
    generation = str(meta["generation"])
    require(job["kind"] == "Job" and meta["name"] == REHEARSAL_JOB and meta["namespace"] == STAGING_PROJECT_NUMBER
            and meta["labels"]["cloud.googleapis.com/location"] == REGION
            and isinstance(meta.get("uid"), str) and re.fullmatch(r"[a-zA-Z0-9_-]{1,128}", meta["uid"])
            and re.fullmatch(r"[1-9][0-9]*", generation) and str(status["observedGeneration"]) == generation
            and [c["status"] for c in status["conditions"] if c["type"] == "Ready"] == ["True"],
            "Observed rehearsal job is missing, unready or outside staging")
    return meta, status, generation


def require_matching_job_spec(job, manifest):
    effective = h.promotion["effective_spec"]
    require(digest(effective(job["spec"])) == digest(effective(manifest["spec"]))
            and cloud_run_secret_aliases(job) == cloud_run_secret_aliases(manifest),
            "Observed rehearsal job differs from the reviewed manifest")


def update_baseline(job):
    job_template(job, REHEARSAL_JOB)
    meta, status, generation = observed_ready_job(job)
    version, count = meta.get("resourceVersion"), status.get("executionCount")
    require(isinstance(version, str) and version and version.strip() == version,
            "Expected the existing rehearsal job's resourceVersion")
    require(valid_generation(count), "Expected a positive rehearsal execution count")
    latest = status["latestCreatedExecution"]
    resource = f"projects/{PROJECT}/locations/{REGION}/jobs/{REHEARSAL_JOB}/executions/{latest['name']}"
    require_disposable_execution(resource)
    require(latest.get("completionStatus") in ("EXECUTION_SUCCEEDED", "EXECUTION_FAILED", "EXECUTION_CANCELLED"),
            "The latest rehearsal execution must be terminal")
    evidence_time(latest.get("completionTimestamp"))
    return {"jobUid": meta["uid"], "baselineGeneration": int(generation), "executionCount": int(count),
            "resourceVersion": version, "latestExecution": resource, "executionSummarySha256": digest(latest),
            "baselineBindingSha256": readiness_job_binding(job)}


def require_reviewable_job_metadata(meta, manifest):
    provider_annotations = {"run.googleapis.com/client-name", "run.googleapis.com/client-version",
                            "run.googleapis.com/creator", "run.googleapis.com/lastModifier", "run.googleapis.com/operation-id"}
    current_aliases = cloud_run_secret_aliases({"metadata": meta, "spec": {}})
    require(set(meta.get("labels", {})) <= {"cloud.googleapis.com/location", "run.googleapis.com/lastUpdatedTime"}
            and set(meta.get("annotations", {})) <= {*provider_annotations, "run.googleapis.com/secrets"}
            and current_aliases.items() <= cloud_run_secret_aliases(manifest).items(),
            "Rehearsal Job has metadata outside the reviewed replacement")


def prepare_readiness_update(manifest, reviewed_sha, before):
    _, container, _ = reviewed_readiness_workload(manifest, reviewed_sha)
    baseline = update_baseline(before)
    meta = before["metadata"]
    require_reviewable_job_metadata(meta, manifest)
    replacement = copy.deepcopy(manifest)
    replacement["metadata"].update(namespace=meta["namespace"], resourceVersion=baseline["resourceVersion"])
    return {"replacement": replacement, "verification": {
        "status": "REHEARSAL_READINESS_UPDATE_PREPARED", **baseline, "manifestSha256": reviewed_sha,
        "replacementSha256": digest(replacement), "attemptNonce": literal_env(container, "PBOS_REHEARSAL_STORAGE_ID"),
        "rehearsalExecutionAuthorized": False, "missionExecutionAuthorized": False,
    }}


def verify_readiness_update(manifest, reviewed_sha, before, after):
    expected = prepare_readiness_update(manifest, reviewed_sha, before)["verification"]
    observed = update_baseline(after)
    require(observed["jobUid"] == expected["jobUid"], "Observed replacement changed the rehearsal job UID")
    require(observed["baselineGeneration"] == expected["baselineGeneration"] + 1
            and observed["resourceVersion"] != expected["resourceVersion"],
            "Expected exactly one Ready rehearsal job generation update")
    require(observed["executionCount"] == expected["executionCount"]
            and observed["executionSummarySha256"] == expected["executionSummarySha256"],
            "Rehearsal execution history changed during the update")
    require_reviewable_job_metadata(after["metadata"], manifest)
    require_matching_job_spec(after, manifest)
    return {**expected, "status": "REHEARSAL_READINESS_UPDATE_VERIFIED", "jobGeneration": observed["baselineGeneration"],
            "updatedResourceVersion": observed["resourceVersion"]}


def verify_readiness_execution(manifest, reviewed_sha, job, execution, logs, controller_index=None):
    planned_task, planned, neon_binding = reviewed_readiness_workload(manifest, reviewed_sha)
    meta, status, generation = observed_ready_job(job)
    require_matching_job_spec(job, manifest)
    execution_meta = execution["metadata"]
    execution_name = execution_meta["name"]
    resource = f"projects/{PROJECT}/locations/{REGION}/jobs/{REHEARSAL_JOB}/executions/{execution_name}"
    started, completed = completed_rehearsal_execution(resource, execution)
    labels = execution_meta["labels"]
    latest = status["latestCreatedExecution"]
    require(labels.get("run.googleapis.com/jobUid") == meta["uid"] and labels.get("run.googleapis.com/jobGeneration") == generation
            and latest["name"] == execution_name
            and latest["completionStatus"] == "EXECUTION_SUCCEEDED",
            "Readiness execution is not the latest successful execution of this job generation")
    require(evidence_time(latest.get("creationTimestamp")) == evidence_time(execution_meta.get("creationTimestamp")) <= evidence_time(started)
            and evidence_time(latest.get("completionTimestamp")) == evidence_time(completed),
            "Readiness execution lifecycle timestamps differ from the job summary or precede creation")
    actual_task = copy.deepcopy(execution["spec"]["template"]["spec"])
    executed, = actual_task["containers"]
    observed_image = executed["image"]
    permitted_images = {planned["image"]}
    if controller_index is not None:
        permitted_images.add(h.readiness["common"]["execution_image_from_index"](planned["image"], controller_index))
    require(observed_image in permitted_images, "Executed readiness image differs from the reviewed image")
    executed["image"] = planned["image"]
    require(digest(actual_task) == digest(planned_task) and cloud_run_secret_aliases(execution) == cloud_run_secret_aliases(manifest),
            "Executed rehearsal task differs from the reviewed manifest")

    reviewed_policy = controller_runtime_policy_sha(manifest["spec"]["template"].get("metadata"), planned_task)
    require(controller_runtime_policy_sha(execution_meta, execution["spec"]["template"]["spec"]) == reviewed_policy,
            "Executed readiness controller runtime policy differs from the reviewed manifest")

    nonce = literal_env(planned, "PBOS_REHEARSAL_STORAGE_ID")
    namespace = literal_env(planned, "PBOS_STATE_NAMESPACE")
    seed = literal_env(planned, "PBOS_REHEARSAL_STATE_SHA256")
    receipt = {"schema": SCHEMA, "status": STATUS, "execution": resource, "attemptNonce": nonce,
               "stateNamespace": namespace, "sourceSha": reviewed_playbook_source(planned),
               "workerImage": literal_env(planned, "PBOS_PLAYBOOK_IMAGE"), "seedStateSha256": seed,
               **neon_binding, "journalProtectionVerified": True, "rehearsalQueueHeadVerified": True,
               "rehearsalExecutionAuthorized": False, "missionExecutionAuthorized": False}
    marker = readiness_stdout(logs, receipt, execution_name, started, completed)
    return {"status": "REHEARSAL_READINESS_EXECUTION_VERIFIED", "manifestSha256": reviewed_sha,
            "jobUid": meta["uid"], "jobGeneration": generation, "executionUid": execution_meta["uid"],
            "executionImage": observed_image, "executionStartedAt": started, "executionCompletedAt": completed,
            **marker, "receipt": receipt, "independentReviewRequired": True,
            "rehearsalExecutionAuthorized": False, "missionExecutionAuthorized": False}


def readiness_job_binding(job):
    meta, status = job["metadata"], job["status"]
    return digest({
        "kind": job["kind"], "name": meta["name"], "namespace": meta["namespace"], "uid": meta["uid"],
        "region": meta["labels"]["cloud.googleapis.com/location"], "generation": meta["generation"],
        "spec": job["spec"], "secretAliases": cloud_run_secret_aliases(job),
        "observedGeneration": status["observedGeneration"], "executionCount": status.get("executionCount"),
        "ready": [condition["status"] for condition in status["conditions"] if condition["type"] == "Ready"],
        "latestCreatedExecution": status["latestCreatedExecution"],
    })


def collect_readiness_execution(manifest, reviewed_sha, resource, controller_index=None, *,
                                read_job=describe, read_execution=describe_execution, read_logs=drill_stdout,
                                pause=time.sleep, monotonic=time.monotonic):
    """Read the exact completed staging execution and verify its readiness receipt."""
    require(isinstance(reviewed_sha, str) and re.fullmatch(HASH, reviewed_sha) and digest(manifest) == reviewed_sha,
            "Rehearsal manifest does not match the independently reviewed digest")
    require_disposable_execution(resource)
    execution_name = resource.rsplit("/", 1)[-1]
    before = read_job("jobs", REHEARSAL_JOB)
    latest = before["status"]["latestCreatedExecution"]
    require(latest["name"] == execution_name and latest["completionStatus"] == "EXECUTION_SUCCEEDED",
            "Requested readiness execution is not the job's latest successful execution")
    binding = readiness_job_binding(before)
    execution = read_execution(execution_name)
    completed_rehearsal_execution(resource, execution)
    deadline = monotonic() + STDOUT_COLLECTION_SECONDS
    for retry_delay in (*STDOUT_RETRY_DELAYS, None):
        remaining = deadline - monotonic()
        if remaining <= 0:
            break
        try:
            logs = read_logs(resource, execution, timeout=min(25, remaining))
        except HandoffError as exc:
            raise HandoffError("Cannot read the staging readiness stdout") from exc
        try:
            report = verify_readiness_execution(manifest, reviewed_sha, before, execution, logs, controller_index)
        except MissingRehearsalStdoutMarker:
            if retry_delay is None or deadline - monotonic() <= retry_delay:
                break
            pause(retry_delay)
        else:
            require(readiness_job_binding(read_job("jobs", REHEARSAL_JOB)) == binding,
                    "Rehearsal job changed during readiness evidence collection")
            return report
    raise MissingRehearsalStdoutMarker("Expected exactly one rehearsal stdout marker")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", type=Path, required=True, help="Readiness Job JSON or the complete renderer output")
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--job-export", type=Path)
    source.add_argument("--live-execution", help="Full staging rehearsal execution resource to read")
    source.add_argument("--before-job-export", type=Path, help="Existing staging Job export before a bindings-only update")
    parser.add_argument("--after-job-export", type=Path, help="Verify the updated job before execution")
    parser.add_argument("--execution-export", type=Path)
    parser.add_argument("--stdout-export", type=Path)
    parser.add_argument("--reviewed-manifest-sha", required=True)
    parser.add_argument("--controller-index", type=Path)
    args = parser.parse_args()
    live = args.live_execution is not None
    update = args.before_job_export is not None
    if update and any((args.execution_export, args.stdout_export, args.controller_index)):
        parser.error("Job update review uses only Job exports and the reviewed manifest")
    if args.after_job_export and not update:
        parser.error("--after-job-export requires --before-job-export")
    if live and (args.execution_export is not None or args.stdout_export is not None):
        parser.error("--live-execution cannot be combined with local provider exports")
    if not (live or update) and (args.execution_export is None or args.stdout_export is None):
        parser.error("--job-export requires --execution-export and --stdout-export")
    try:
        index = read_evidence_export(args.controller_index, 1024 * 1024) if args.controller_index else None
        manifest = read_readiness_job(args.manifest)
        if update:
            before = read_review_export(args.before_job_export)
            if args.after_job_export:
                report = verify_readiness_update(manifest, args.reviewed_manifest_sha, before,
                                                 read_review_export(args.after_job_export))
            else:
                report = prepare_readiness_update(manifest, args.reviewed_manifest_sha, before)
        elif live:
            report = collect_readiness_execution(manifest, args.reviewed_manifest_sha, args.live_execution, index)
        else:
            report = verify_readiness_execution(manifest, args.reviewed_manifest_sha, read_review_export(args.job_export),
                read_review_export(args.execution_export), read_review_export(args.stdout_export), index)
        print(json.dumps(report, sort_keys=True))
    except HandoffError as error:
        parser.exit(1, f"Readiness evidence held: {error}\n")
    except (AttributeError, KeyError, TypeError, ValueError, OSError):
        evidence_kind = "staging evidence" if live else "local export"
        parser.exit(1, f"Readiness evidence held: missing or malformed {evidence_kind}\n")


if __name__ == "__main__":
    main()
