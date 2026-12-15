"""Read-only preparation of the closed wq4cl attempt for independent review."""
import base64
import json
import subprocess
import sys

import recovery_handoff as h
import terminal_successor as old

EXECUTION = old.JOB + "-wq4cl"
UID = "5d6e348f-8420-4422-b1b0-99c7e75a5fc4"
IMAGE = h.CONTROLLER + "3ec93aa3684dbcc36973caf507fc80cebcc064584642dbf50fc0de1b98b12ee6"
AMD64_IMAGE = h.CONTROLLER + "408f34f1ac1b6e47ad5c0d74d15f37e1e910c0933087ba8a058757b4c2baf61c"
PREDECESSOR = old.JOURNAL + ".successor-1"
GENERATION = "1796199050324855"
NONCE = "3a437073-c1a1-47ab-b150-e757655ebe4b"
PREVIOUS_DECISION = "fea4c7a857de010af1319553f74601a2001f245caee693a1dc86af186822189a"
OWNER_COMMENT = 7354011177
RECONCILIATION = 7340038925
ISSUE = "https://github.com/sgwalton87/PBOS-CORE/issues/95"
OWNER = ("I accept pbos-mb03-playbook-codex-wq4cl as a closed failed attempt. I authorize preparing a "
         "continuation of the existing Mission 001 run for review, preserving both reservations and the "
         "approved one-file scope. Preparation only.")
RECONCILIATION_SHA = "5bd40a9996c3beaebcb216a79f70fcb36ea6215ecb0f75fe084dfc45851126de"


def comment(number):
    return json.loads(old.command("gh", "api", "--method", "GET",
                                  f"repos/sgwalton87/PBOS-CORE/issues/comments/{number}"))


def check_record(record, number, body_hash):
    url = f"{ISSUE}#issuecomment-{number}"
    old.check(record["id"] == number and record["html_url"] == url
              and record["issue_url"] == "https://api.github.com/repos/sgwalton87/PBOS-CORE/issues/95"
              and record["user"]["id"] == 294628948 and record["user"]["login"] == "sgwalton87"
              and record["author_association"] == "OWNER" and old.digest(record["body"].encode()) == body_hash,
              "owner record " + str(number))
    return {"url": url, "bodySha256": body_hash}


def check_closed_execution(e):
    m, spec, status = e["metadata"], e["spec"], e["status"]
    labels = m["labels"]
    task = spec["template"]["spec"]
    c, = task["containers"]
    completed = [v for v in status["conditions"] if v["type"] == "Completed"]
    old.check(m["uid"] == UID and m["name"] == EXECUTION and labels["run.googleapis.com/jobUid"] == h.promotion["UID"]
              and labels["run.googleapis.com/jobGeneration"] == "39" and labels["run.googleapis.com/job"] == old.JOB
              and labels["cloud.googleapis.com/location"] == "us-west1" and c["image"] == AMD64_IMAGE
              and c["args"][-1] == "--terminal-successor" and
              [v.get("value") for v in c["env"] if v["name"] == "PBOS_SUCCESSOR_OWNER_NONCE"] == [NONCE]
              and spec["taskCount"] == 1 and task["maxRetries"] == 0 and status["failedCount"] == 1
              and status["completionTime"] and len(completed) == 1 and completed[0]["status"] == "False"
              and completed[0]["reason"] == "NonZeroExitCode", "failed successor execution")


def check_platform_ci(read):
    # Same exact-base workflow bytes required by the independent delivery verifier.
    path = ".github/workflows/ci.yml"
    record = read("/contents/" + path + "?ref=" + old.CANDIDATE)
    old.check(record["type"] == "file" and record["path"] == path and record["encoding"] == "base64",
              "Platform CI file identity")
    raw = base64.b64decode("".join(record["content"].splitlines()), validate=True)
    old.check(old.git_id("blob", raw) == record["sha"]
              and old.digest(raw) == "d48ef5d104a49e2a50d6357214c81c8295390d747ba36890bcc8304839777215",
              "Platform CI workflow bytes")


def inspect(read=old.gh, storage=old.pinned, gcp=old.cloud, logs=old.boot_logs, get_comment=comment, *,
            deployed_job_check=None):
    owner = check_record(get_comment(OWNER_COMMENT), OWNER_COMMENT, old.digest(OWNER.encode()))
    reconciliation = check_record(get_comment(RECONCILIATION), RECONCILIATION, RECONCILIATION_SHA)
    old.verify_terminal_state(storage)
    old.check(json.loads(storage(PREDECESSOR, GENERATION)) == {
        "parentGeneration": old.JOURNAL_GEN, "decisionSha256": PREVIOUS_DECISION, "nonce": NONCE},
        "consumed successor contents")

    job = json.loads(gcp("run", "jobs", "describe", old.JOB, "--region=us-west1", "--format=json"))
    meta, status = job["metadata"], job["status"]
    old.check(meta["uid"] == h.promotion["UID"] and meta["name"] == old.JOB and meta["namespace"] == "211508256780"
              and int(meta["generation"]) == int(status["observedGeneration"])
              and [v["status"] for v in status["conditions"] if v["type"] == "Ready"] == ["True"],
              "controller and latest execution")
    count = status["executionCount"]
    latest = status["latestCreatedExecution"]["name"]
    old.check(count == 33 and latest == EXECUTION,
              f"controller history: expected 33 executions, latest {EXECUTION}; observed {count}, latest {latest}")
    old.check(status["latestCreatedExecution"].get("completionStatus") == "EXECUTION_FAILED",
              "controller latest execution completion status")
    if deployed_job_check is None:
        old.check(int(meta["generation"]) == 39 and h.promotion["container"](job["spec"])["image"] == IMAGE,
                  "pre-rollout image and generation")
    else:
        deployed_job_check(job)
    check_closed_execution(json.loads(gcp("run", "jobs", "executions", "describe", EXECUTION,
                                          "--region=us-west1", "--format=json")))
    for secret, version in (("mb03-staging-writer-grant", "11"), ("mb03-mission-001-recovery-approval", "4")):
        old.check(gcp("secrets", "versions", "describe", version, "--secret=" + secret,
                      "--format=value(state)").strip() == b"DISABLED", "retired " + secret)

    check_platform_ci(read)
    tree, result = old.inspect_publication(read, storage)
    decision = {"schema": "pbos.mb03.terminal-continuation-review.v1", "repository": old.PLATFORM,
                "missionId": old.MISSION, "runId": old.PIN, "terminalExecution": EXECUTION, "executionUid": UID,
                "executedImage": AMD64_IMAGE, "priorControllerImage": IMAGE, "priorControllerGeneration": 39,
                "priorExecutionCount": 33, "reservation": old.JOURNAL, "reservationGeneration": old.JOURNAL_GEN,
                "reservationBinding": old.BINDING, "predecessorReservation": PREDECESSOR,
                "predecessorGeneration": GENERATION, "predecessorDecisionSha256": PREVIOUS_DECISION,
                "predecessorNonce": NONCE, "ownerDisposition": owner, "reconciliation": reconciliation,
                "stateGeneration": old.STATE_GEN, "stateSha256": old.STATE_SHA,
                "originalSource": old.SOURCE, "historicalPublicationBase": old.BASE,
                "candidatePublicationBase": old.CANDIDATE, "baseTree": tree,
                "branch": old.BRANCH, "path": old.TARGET, "beforeBlob": old.PREIMAGE, "contentSha256": old.OUTPUT,
                "expectedHeadTree": result, "laterBootJobId": "142841061940", "laterBoot": old.later_boot_receipt(logs()),
                "proposedSubmissionLimit": 1}
    raw = json.dumps(decision, sort_keys=True, separators=(",", ":")).encode()
    return {"decision": decision, "decisionSha256": old.digest(raw),
            "status": "READY_FOR_POLICY_REVIEW", "executionAuthorized": False}


if __name__ == "__main__":
    try:
        print(json.dumps(inspect(), sort_keys=True, indent=2))
    except (KeyError, TypeError, ValueError, OSError, subprocess.SubprocessError) as error:
        sys.exit(str(error) if isinstance(error, ValueError) else
                 "Continuation inspection incomplete: " + type(error).__name__)
