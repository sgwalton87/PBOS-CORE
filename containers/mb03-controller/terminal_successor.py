"""Prepare the Mission 001 successor decision using authenticated GETs. No signing or dispatch."""
import hashlib
import json
import subprocess

from recovery_handoff import AMD64_IMAGE, BASE, PIN
from recovery_custodian import BRANCH, SOURCE, TARGET
from writer_custodian import PLATFORM
from worker_boot import WORKER

PROJECT = "pbos-genesis-staging"
JOB = "pbos-mb03-playbook-codex"
EXECUTION = JOB + "-zsbv5"
UID = "a7637a90-50c9-4a8f-8501-f45f78e72170"
MISSION = "MB03-MISSION-001"
CANDIDATE = "1c313d5f1ce98569a2db940ee7a64e311459c1bf"
ROOT = "gs://pbos-genesis-staging-mb03-execution-state/synthetic/"
STATE = ROOT + "genesis-state.json"
PACKAGE = ROOT + "mission.json"
JOURNAL = ("gs://pbos-genesis-staging-mb03-dispatch-journal/pbos-dispatch/"
           "2a2e06c94942a07b9054bf5f7d96f95b5a16496f6f973d5283969c5348a792ac")
STATE_GEN = "1796083939497050"
PACKAGE_GEN = "1795592118024571"
JOURNAL_GEN = "1796083932641736"
STATE_SHA = "1bcdfb2d3f5bff9a135c320dd5a55ac21d025b606084aa2a4dd1cbc032cc250c"
BINDING = "f1a6e1f530900698ce908137a66ef5bb68491dabe9b3dc772928868d2af49ace"
PREIMAGE = "7e046b0a3b1526a8a683eef2e3a9991c40325094"
OUTPUT = "bc314aa604692bd5545efe8346b1ad41cbddd97c6aa75a9beae75c98e8b6665f"


def check(ok, field):
    if not ok:
        raise ValueError("Reconcile " + field)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def git_id(kind, raw):
    return hashlib.sha1(kind.encode() + b" " + str(len(raw)).encode() + b"\0" + raw).hexdigest()


def projected_tree(read, original, parts, new_blob):
    """Rebuild only ancestor trees. Verify each listing against its Git object ID."""
    tree = read("/git/trees/" + original)
    check(tree["sha"] == original and tree["truncated"] is False, "complete Git tree")
    entries = tree["tree"]
    raw = bytearray()
    updated = bytearray()
    found = 0
    for entry in entries:
        name, mode, oid = entry["path"], entry["mode"], entry["sha"]
        header = mode.lstrip("0").encode() + b" " + name.encode() + b"\0"
        raw.extend(header + bytes.fromhex(oid))
        if name == parts[0]:
            found += 1
            if len(parts) == 1:
                check((mode, entry["type"], oid) == ("100644", "blob", PREIMAGE), "target preimage")
                oid = new_blob
            else:
                check((mode, entry["type"]) == ("040000", "tree"), "target directory")
                oid = projected_tree(read, oid, parts[1:], new_blob)
        updated.extend(header + bytes.fromhex(oid))
    check(found == 1 and git_id("tree", raw) == original, "tree identity and target")
    return git_id("tree", updated)


def command(*args):
    return subprocess.check_output(list(args), stderr=subprocess.DEVNULL, timeout=45)


def gh(path):
    return json.loads(command("gh", "api", "--method", "GET", "repos/" + PLATFORM + path))


def cloud(*args):
    return command("gcloud", *args, "--project=" + PROJECT)


def pinned(uri, generation):
    current = cloud("storage", "objects", "describe", uri, "--format=value(generation)").decode().strip()
    check(current == generation, "object generation " + uri.rsplit("/", 1)[1])
    return cloud("storage", "cat", uri + "#" + generation)


def later_boot_receipt(log):
    rows = []
    for line in log.splitlines():
        _, _, body = line.partition(b" ")
        if body.startswith(b'{') and b'WORKER_IMAGE_BOOT_VERIFIED' in body:
            rows.append(json.loads(body))
    check(len(rows) == 1, "one protected boot receipt")
    receipt = rows[0]
    expected = {"execution": "pbos-mb03-playbook-readiness-zn528", "image": WORKER,
                "sessionId": "sbx_JchSuz8s7uR7L9T2IoAVrh26UZEO", "secretVersion": 1,
                "projectId": "prj_1zGe3VEqWFxaBgxRfKYPI9hafyg9",
                "teamId": "team_uEIqx3HHy04a9D2ePf3NwRdl", "command": "/bin/true",
                "status": "WORKER_IMAGE_BOOT_VERIFIED", "exitCode": 0,
                "teardown": "stopped", "missionExecuted": False}
    check(all(type(receipt.get(k)) is type(v) and receipt[k] == v for k, v in expected.items()),
          "later boot identity, outcome and cleanup")
    return expected


def boot_logs():
    return command("gh", "api", "--method", "GET",
                   "repos/sgwalton87/PBOS-CORE/actions/jobs/142841061940/logs")


def verify_publication_absent(read):
    check(isinstance(read_refs := read("/git/matching-refs/heads/" + BRANCH), list)
          and not any(ref["ref"] == "refs/heads/" + BRANCH for ref in read_refs), "existing mission branch")
    check(read("/pulls?state=all&head=sgwalton87%3A" + BRANCH + "&per_page=1") == [], "existing mission PR")


def verify_terminal_state(storage):
    state = storage(STATE, STATE_GEN)
    check(digest(state) == STATE_SHA, "terminal state SHA-256")
    records = json.loads(state)
    run, = records["productionRuns"]
    check((run["runId"], run["status"], run["currentCommit"]) == (PIN, "FAILED", SOURCE)
          and all(run[k] == [] for k in ("filesAdded", "filesModified", "filesDeleted", "acceptanceEvidence")),
          "terminal mission effects")
    queue, = records["missionQueue"]
    check((queue["missionId"], queue["blockedRunId"], queue["status"]) == (MISSION, PIN, "BLOCKED")
          and [lease["status"] for lease in records["executionLeases"]] == ["STALE", "RELEASED"], "terminal leases")
    journal = json.loads(storage(JOURNAL, JOURNAL_GEN))
    check(journal == {"sourceSha": SOURCE, "bindingDigest": BINDING}, "original reservation")


def inspect_publication(read, storage):
    package = json.loads(storage(PACKAGE, PACKAGE_GEN))
    before = package["target"]["before"].encode()
    after = package["target"]["after"].encode()
    check(package["target"]["missionId"] == MISSION and git_id("blob", before) == PREIMAGE
          and digest(after) == OUTPUT and package["scope"] == {
              "branch": BRANCH, "path": TARGET, "contentSha256": OUTPUT}, "reviewed package bytes")
    check(read("/git/ref/heads/main")["object"]["sha"] == CANDIDATE, "candidate main")
    comparison = read("/compare/" + BASE + "..." + CANDIDATE)
    check(comparison["merge_base_commit"]["sha"] == BASE and comparison["status"] == "ahead", "base ancestry")
    commit = read("/git/commits/" + CANDIDATE)
    check(commit["sha"] == CANDIDATE, "candidate commit")
    tree = commit["tree"]["sha"]
    result = projected_tree(read, tree, TARGET.split("/"), git_id("blob", after))
    verify_publication_absent(read)
    check(read("/git/ref/heads/main")["object"]["sha"] == CANDIDATE, "main changed during inspection")
    return tree, result


def inspect(read=gh, storage=pinned, gcp=cloud, logs=boot_logs, *, deployed_job_check=None):
    verify_terminal_state(storage)
    job = json.loads(gcp("run", "jobs", "describe", JOB, "--region=us-west1", "--format=json"))
    status = job["status"]
    if deployed_job_check is not None:
        deployed_job_check(job)
    check((deployed_job_check is not None or int(job["metadata"]["generation"]) == 38) and status["executionCount"] == 32
          and status["latestCreatedExecution"]["name"] == EXECUTION
          and status["latestCreatedExecution"]["completionStatus"] == "EXECUTION_FAILED", "signed controller history")
    execution = json.loads(gcp("run", "jobs", "executions", "describe", EXECUTION, "--region=us-west1", "--format=json"))
    container, = execution["spec"]["template"]["spec"]["containers"]
    check(execution["metadata"]["uid"] == UID and container["image"] == AMD64_IMAGE
          and execution["status"]["failedCount"] == 1 and execution["status"]["completionTime"], "terminal execution")
    for name, version in (("mb03-staging-writer-grant", "9"), ("mb03-mission-001-recovery-approval", "3")):
        check(gcp("secrets", "versions", "describe", version, "--secret=" + name,
                  "--format=value(state)").strip() == b"DISABLED", "retired " + name)

    tree, result = inspect_publication(read, storage)
    decision = {"schema": "pbos.mb03.terminal-successor-review.v1", "repository": PLATFORM,
                "missionId": MISSION, "runId": PIN, "terminalExecution": EXECUTION, "executionUid": UID,
                "executedImage": AMD64_IMAGE, "providerCase": "CSE_014aYsyk2M69khdh",
                "providerReportedCreate": {"requestId": "4v8hw-1796083932752-beb5978ea9d1",
                                           "timeUtc": "2026-12-01T00:12:12.761Z",
                                           "httpStatus": 404, "code": "not_found", "message": "Image not found.",
                                           "provisioningStarted": False},
                "laterBootJobId": "142841061940", "laterBoot": later_boot_receipt(logs()),
                "stateGeneration": STATE_GEN, "stateSha256": STATE_SHA, "reservation": JOURNAL,
                "reservationGeneration": JOURNAL_GEN, "reservationBinding": BINDING, "originalSource": SOURCE,
                "historicalPublicationBase": BASE, "candidatePublicationBase": CANDIDATE, "baseTree": tree,
                "branch": BRANCH, "path": TARGET, "beforeBlob": PREIMAGE, "contentSha256": OUTPUT,
                "expectedHeadTree": result, "proposedSubmissionLimit": 1}
    return {"decision": decision, "decisionSha256": digest(json.dumps(decision, sort_keys=True,
            separators=(",", ":")).encode()), "status": "READY_FOR_POLICY_REVIEW", "executionAuthorized": False}


if __name__ == "__main__":
    try:
        print(json.dumps(inspect(), sort_keys=True, indent=2))
    except (KeyError, TypeError, ValueError, OSError, subprocess.SubprocessError) as error:
        raise SystemExit(str(error) if isinstance(error, ValueError) else
                         "Terminal successor inspection incomplete: " + type(error).__name__)
