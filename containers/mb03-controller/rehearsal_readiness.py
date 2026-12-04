"""Verify one read-only rehearsal from local Cloud Run and Cloud Logging exports."""
import argparse
import copy
import json
import re
from pathlib import Path

from rehearsal_gate import (ATTEMPT_ID, HASH, PROJECT, REGION, REHEARSAL_JOB, STAGING_PROJECT_NUMBER,
                            cloud_run_secret_aliases, completed_rehearsal_execution, digest, evidence_time, exact_count,
                            require_single_log_payload, literal_env, parse_evidence_json, read_evidence_export, read_review_export, rehearsal_neon_binding, reviewed_playbook_source)
from rehearsal_manifest import ARGS, COMMAND, REHEARSAL_ROLE, SERVICE_ACCOUNT
from successor_handoff import h
from writer_handoff import HandoffError, require
from rehearsal_gate import controller_runtime_policy_sha

SCHEMA = "pbos.mb03.rehearsal-bindings.v1"
STATUS = "REHEARSAL_BINDINGS_VERIFIED"


def readiness_stdout(logs, expected, execution_name, started, completed):
    require(isinstance(logs, list) and len(logs) <= 1000, "Unexpected readiness log export")
    markers = []
    for entry in logs:
        require(isinstance(entry, dict), "Malformed readiness log entry")
        require_single_log_payload(entry)
        payload = entry.get("jsonPayload")
        if payload is None and isinstance(entry.get("textPayload"), str):
            try:
                payload = parse_evidence_json(entry["textPayload"])
            except json.JSONDecodeError:
                continue
        if isinstance(payload, dict) and (payload.get("schema") == SCHEMA or payload.get("status") == STATUS):
            markers.append((entry, payload))
    require(len(markers) == 1, "Expected exactly one rehearsal readiness stdout marker")
    entry, payload = markers[0]
    resource, labels = entry.get("resource", {}), entry.get("labels", {})
    require(resource.get("type") == "cloud_run_job" and all(resource.get("labels", {}).get(k) == v for k, v in
            {"job_name": REHEARSAL_JOB, "location": REGION, "project_id": PROJECT}.items()) and
            entry.get("logName") == f"projects/{PROJECT}/logs/run.googleapis.com%2Fstdout",
            "Readiness marker does not come from staging job stdout")
    for name, value in (("execution_name", execution_name), ("task_index", "0"), ("task_attempt", "0")):
        actual = [labels[key] for key in (name, "run.googleapis.com/" + name) if key in labels]
        require(actual and all(item == value for item in actual), "Readiness marker does not match the executed task")
    timestamp = entry.get("timestamp")
    require(evidence_time(started) <= evidence_time(timestamp) <= evidence_time(completed),
            "Readiness marker is outside the Cloud Run execution window")
    log_id = entry.get("insertId")
    require(isinstance(log_id, str) and re.fullmatch(r"[a-zA-Z0-9._-]{1,128}", log_id),
            "Readiness marker has no valid Cloud Logging identifier")
    require(set(payload) == set(expected) and all(type(payload[k]) is type(v) and payload[k] == v for k, v in expected.items()),
            "Readiness marker differs from the reviewed bindings")
    return {"logInsertId": log_id, "timestamp": timestamp, "receiptSha256": digest(payload)}


def verify_readiness_execution(manifest, reviewed_sha, job, execution, logs, controller_index=None):
    require(isinstance(reviewed_sha, str) and re.fullmatch(HASH, reviewed_sha) and digest(manifest) == reviewed_sha,
            "Rehearsal manifest does not match the independently reviewed digest")
    expected = manifest["spec"]["template"]["spec"]
    planned_task = expected["template"]["spec"]
    planned, = planned_task["containers"]
    require(manifest["kind"] == "Job" and manifest["metadata"]["name"] == REHEARSAL_JOB
            and planned["command"] == COMMAND and planned["args"] == [*ARGS, "--verify-rehearsal-bindings"]
            and planned_task["serviceAccountName"] == SERVICE_ACCOUNT and exact_count(expected.get("taskCount"), 1)
            and exact_count(expected.get("parallelism"), 1) and exact_count(planned_task.get("maxRetries"), 0)
            and all(literal_env(planned, name) == "false" for name in
                    ("PBOS_MISSION_EXECUTION_APPROVED", "PBOS_REHEARSAL_EXECUTION_APPROVED")),
            "Reviewed manifest does not describe the one-task read-only rehearsal")
    meta, status = job["metadata"], job["status"]
    generation = str(meta["generation"])
    require(job["kind"] == "Job" and meta["name"] == REHEARSAL_JOB and meta["namespace"] == STAGING_PROJECT_NUMBER
            and meta["labels"]["cloud.googleapis.com/location"] == REGION
            and isinstance(meta.get("uid"), str) and re.fullmatch(r"[a-zA-Z0-9_-]{1,128}", meta["uid"])
            and re.fullmatch(r"[1-9][0-9]*", generation) and str(status["observedGeneration"]) == generation
            and [c["status"] for c in status["conditions"] if c["type"] == "Ready"] == ["True"],
            "Observed rehearsal job is missing, unready or outside staging")
    effective = h.promotion["effective_spec"]
    require(digest(effective(job["spec"])) == digest(effective(manifest["spec"]))
            and cloud_run_secret_aliases(job) == cloud_run_secret_aliases(manifest),
            "Observed rehearsal job differs from the reviewed manifest")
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
    if observed_image != planned["image"]:
        require(controller_index is not None and observed_image ==
                h.readiness["common"]["execution_image_from_index"](planned["image"], controller_index),
                "Executed readiness image differs from the reviewed image")
        executed["image"] = planned["image"]
    require(digest(actual_task) == digest(planned_task) and cloud_run_secret_aliases(execution) == cloud_run_secret_aliases(manifest),
            "Executed rehearsal task differs from the reviewed manifest")

    reviewed_policy = controller_runtime_policy_sha(manifest["spec"]["template"].get("metadata"), planned_task)
    require(controller_runtime_policy_sha(execution_meta, execution["spec"]["template"]["spec"]) == reviewed_policy,
            "Executed readiness controller runtime policy differs from the reviewed manifest")

    nonce = literal_env(planned, "PBOS_REHEARSAL_STORAGE_ID")
    namespace = literal_env(planned, "PBOS_STATE_NAMESPACE")
    seed = literal_env(planned, "PBOS_REHEARSAL_STATE_SHA256")
    role = literal_env(planned, "PBOS_EXPECTED_NEON_ROLE")
    require(re.fullmatch(ATTEMPT_ID, nonce) and namespace == f"mb03-rehearsal-{nonce}"
            and re.fullmatch(HASH, seed) and role == REHEARSAL_ROLE, "Reviewed rehearsal seed or database role differs")
    receipt = {"schema": SCHEMA, "status": STATUS, "execution": resource, "attemptNonce": nonce,
               "stateNamespace": namespace, "sourceSha": reviewed_playbook_source(planned),
               "workerImage": literal_env(planned, "PBOS_PLAYBOOK_IMAGE"), "seedStateSha256": seed,
               **rehearsal_neon_binding(planned), "journalProtectionVerified": True, "rehearsalQueueHeadVerified": True,
               "rehearsalExecutionAuthorized": False, "missionExecutionAuthorized": False}
    marker = readiness_stdout(logs, receipt, execution_name, started, completed)
    return {"status": "REHEARSAL_READINESS_EXECUTION_VERIFIED", "manifestSha256": reviewed_sha,
            "jobUid": meta["uid"], "jobGeneration": generation, "executionUid": execution_meta["uid"],
            "executionImage": observed_image, "executionStartedAt": started, "executionCompletedAt": completed,
            **marker, "receipt": receipt, "independentReviewRequired": True,
            "rehearsalExecutionAuthorized": False, "missionExecutionAuthorized": False}


def main():
    parser = argparse.ArgumentParser(description="Verify one completed read-only rehearsal using local provider exports")
    for name in ("manifest", "job-export", "execution-export", "stdout-export"):
        parser.add_argument("--" + name, type=Path, required=True)
    parser.add_argument("--reviewed-manifest-sha", required=True)
    parser.add_argument("--controller-index", type=Path)
    args = parser.parse_args()
    try:
        index = read_evidence_export(args.controller_index, 1024 * 1024) if args.controller_index else None
        report = verify_readiness_execution(read_review_export(args.manifest), args.reviewed_manifest_sha,
            read_review_export(args.job_export), read_review_export(args.execution_export), read_review_export(args.stdout_export), index)
        print(json.dumps(report, sort_keys=True))
    except HandoffError as error:
        parser.exit(1, f"Readiness evidence held: {error}\n")
    except (AttributeError, KeyError, TypeError, ValueError, OSError):
        parser.exit(1, "Readiness evidence held: missing or malformed local export\n")


if __name__ == "__main__":
    main()
