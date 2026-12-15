"""One reviewed controller rollout or one separate, owner-confirmed terminal successor. No retry."""
import copy
import hashlib
from pathlib import Path
from urllib.parse import quote, urlsplit

import writer_custodian as writer
import json
import os
import re
import sys
import time

import recovery_handoff as h
import continuation_review as continuation
import terminal_successor as terminal
from writer_handoff import HandoffError, require, approved_step, recovery_controller_args, timestamp

PACKET = json.loads((h.HERE.parents[1] / "infra/mb03/mission-001-continuation-review.json").read_text())
DECISION = "a237997d338592f635826878c3b9b7763adbaf90ca68429175e3a89f92e56ec4"
REGION = "us-west1"
NAME = "Mission 001 reviewed continuation"
PRECHECK = "Verify successor controller and prior receipts"
WAIT = "Await successor signature and owner nonce"
WRITER, APPROVAL = "13", "5"
DEPLOYED_IMAGE_SOURCE = "87fffbf53221cf4d6dc567d9a3f3803150a68137"
DEPLOYED_DIGEST = "sha256:5e45b6e393dba7ecb666fc7a7d9236b933731d3f13e9c0777fd085b14621e94f"
PRE_ROLLOUT_GENERATION, DEPLOYED_GENERATION, EXECUTIONS = 39, 40, 33
PREDECESSOR_PATH = h.promotion["ENDPOINT"].rsplit("/jobs/", 1)[0] + "/executions/" + continuation.EXECUTION
REHEARSAL_WORKER_IMAGE = ("vcr.vercel.com/pbos-genesis/the-playbook/pbos-mb03-playbook-worker"
                          "@sha256:d3e2be0f9ca1b27e5fc839bef3f42fdafed1a04a4c227b600faf5110cae87b52")
TRANSITION_SCHEMA = "pbos.mb03.rehearsal-image-transition.v1"
TWO_IMAGE_TRANSITION_SCHEMA = "pbos.mb03.rehearsal-controller-and-worker-transition.v1"
REFRESH_SCHEMA = "pbos.mb03.generation-41-controller-refresh.v1"
# Issued plan 47254299947 and completed rollout 47255114353.
DRILL_REFRESH_SCHEMA = "pbos.mb03.generation-42-controller-refresh.v1"
DRILL_PUBLICATION_CORE = "74bdf0c6eb704565af6e7893178e9baf3fc8b83e"
DRILL_PUBLICATION_DIGEST = "sha256:ddd1c5aa69ff001b96cb1ab0ffebf905492945872002e42334b08750f2bca196"
DRILL_BASELINE_DIGEST = "sha256:ebfcd4edda9c9e7a269299ea788dd9fcdb78c9241c47933aea5414d2a39fdf2b"
DRILL_SPEC_SHA = "8446da0bfe2ef30c2d77e89d85c5edf37bec20758be497a27b8fd3babb0a7d43"
WORKER_FIX_SOURCE = "6f0fce1d924b285be3f3f39ae9e0bd1470c7f1fc"
WORKER_FIX_INDEX = h.HERE.parents[1] / "infra/mb03/controller-6f0fce1.index.json"
WORKER_FIX_SCHEMA = "pbos.mb03.generation-43-controller-refresh.v1"
GEN43_AMD64_DIGEST = "sha256:2d32ec2615162036acc6380d4475b457affd4293c325d3fe04beb2190dd2ad6f"
GEN43_SPEC_SHA = "14b1e4e1d5973e45c43f0a1dfb4fb4118076e7dc22fd012b7f1dc52c92c60e5e"
COLLECTOR_FIX_SOURCE = "e291d5bfe3b84372e40a1666cad22bb9f5b5fcaa"
COLLECTOR_FIX_INDEX = h.HERE.parents[1] / "infra/mb03/controller-e291d5b.index.json"
COLLECTOR_FIX_SCHEMA = "pbos.mb03.generation-44-controller-refresh.v1"
REHEARSAL_EDIT_SOURCE = "ff7252830b6bf3efb1b059e404be71bc03aa1581"
REHEARSAL_EDIT_INDEX = h.HERE.parents[1] / "infra/mb03/controller-ff72528.index.json"
REHEARSAL_EDIT_SCHEMA = "pbos.mb03.generation-45-controller-refresh.v1"
PATCH_INPUT_SOURCE = "56a0b4b7ab37e77fe40cff3ad1f03dbbdd9e5078"
PATCH_INPUT_INDEX = h.HERE.parents[1] / "infra/mb03/controller-56a0b4b.index.json"
PATCH_INPUT_SCHEMA = "pbos.mb03.generation-46-controller-refresh.v1"
CLOSING_SOURCE = "5e9f01f0782b4d3644dcf86b7e1d7787d4338441"
CLOSING_INDEX = h.HERE.parents[1] / "infra/mb03/controller-5e9f01f.index.json"
CLOSING_SCHEMA = "pbos.mb03.generation-48-controller-refresh.v1"
FORWARD_CANDIDATE = json.loads((h.HERE.parents[1] / "infra/mb03/mission-001-forward-candidate.json").read_text())
FORWARD_DISABLED_SCHEMA = "pbos.mb03.generation-49-disabled-controller-refresh.v1"
# Generation 50, provider GET and publication run 48105892098 (Core cafa7f12).
# Historical plans remain verifiable. The protected workflow targets generation 51.
GEN50_SPEC_SHA = "dab7503019dcdfb6a738ba16a75822662ddc9b3a128287d2835bc84da5e0c223"
GEN50_INDEX_DIGEST = "sha256:ce27d24d25f4e2111d6ba9e1b291ed805270fc674b9e5af5c54a7741b17c2c38"
GEN50_AMD64_DIGEST = "sha256:9668fd7a8aa2e051fd9027717536178f29b9acb321eaa39ec4c74cb7e731080e"
# Verified disabled readback 49072361906, publication 49071477338.
GEN51_SPEC_SHA = "c66ddbbaf2b5b42e9375663d5fe8a7fe928259def5a3395f2bfaaba6616fd5e3"
GEN51_INDEX_DIGEST = "sha256:38673782ed42d5ae7310bf2a0452d9dbc0c2c17a5bb994df7d9bf0d7b7f074a2"
GEN51_AMD64_DIGEST = "sha256:28ef3b29081389e2cfef9f2744541ca36c75a919af74add646be71d50a752a5f"
DISABLED_SCHEMAS = {51: "pbos.mb03.generation-51-disabled-controller-refresh.v1", 49: FORWARD_DISABLED_SCHEMA, 50: "pbos.mb03.generation-50-disabled-controller-refresh.v1"}
FORWARD_SPEC_SHA = FORWARD_CANDIDATE["deployment"]["jobSpecSha256"]
FORWARD_CONTROLLER_IMAGE = FORWARD_CANDIDATE["deployment"]["controllerImage"]
GEN48_INDEX_DIGEST = "sha256:b6a1a2f73f86015d3f1c7f1542fa8464b663296c7ec182636b0c71df84a2031e"
GEN48_AMD64_DIGEST = "sha256:c3ba829a29019e79ff0df4ffac695f60b9577518a312d1f61497f0338127cbff"
GEN48_SPEC_SHA = "ccd378fd7f690ffcf6e9277cfd33a6d619f1917d17464ed263db71b76b4e7df2"
PARITY_SOURCE = "207757efe88520d184166acf065904538969e72e"
PARITY_INDEX = h.HERE.parents[1] / "infra/mb03/controller-207757e.index.json"
PARITY_SCHEMA = "pbos.mb03.generation-47-controller-refresh.v1"
GEN47_INDEX_DIGEST = "sha256:059f9a59dfb2760f3194cbbeb462299f9b51148e7c68d344d3292aab31f7101f"
GEN47_AMD64_DIGEST = "sha256:fcaeb18812322f08728fec82bd2a3d51b54c39e31cd8365d1ee879ec70903eec"
GEN47_SPEC_SHA = "afe7d851941470e9a13121e5b69784fb3cc41747d73a644d3f06e968d0c8a7fc"
GEN46_INDEX_DIGEST = "sha256:95d2668eea3f240807338c7536292fa50bfa14323cedac5719e6eaf353be0fcb"
GEN46_AMD64_DIGEST = "sha256:11c864ecda54a702f3d3c860e9b6d66cb87babfc48f7232cec5ae82dc7d73641"
GEN46_SPEC_SHA = "8872f07d6b548f2c1934c73a217dd65e80f6b22cb4b79cab7d02c00dd57a2def"
GEN45_INDEX_DIGEST = "sha256:d676bdfc46ba25ce07610f23b9cff98d9780c22e0eccd8f9a9c51772ef5ed02b"
GEN45_AMD64_DIGEST = "sha256:3b3b53047e900cf9af2eb90f27fad553e5564d041279b21860136510257caac8"
GEN45_SPEC_SHA = "3f8d55d132816965810762c253510fad935eb4c92308d48d6c76cf7aab8297c8"
GEN44_INDEX_DIGEST = "sha256:dbf5db493139f8e81c056dd96dcd7c338ba0646dfaffaafbf0df4a29d9419e41"
GEN44_AMD64_DIGEST = "sha256:2ceb8d36ef390d3dde307ad39135360c8bc57fb3009af1f20551041c13ca18f3"
GEN44_SPEC_SHA = "641acb71b4db4560201a864772c3e87697aef4cdadf91abdc39959651e26c2f7"
REHEARSAL_GENERATION = 41
REHEARSAL_SOURCE = "86501dda55ec16f5108de6ab8884cc122f242386"
REHEARSAL_CONTROLLER_DIGEST = "sha256:db0e215bd4731213aa156303c4d15cf411380d00dc0b2fcc04748a5aee49862f"
REHEARSAL_SPEC_SHA = "8c0986e38bf42e82198440004a4e5a7d8e2260928f1f497c474243d60fc771d7"
REHEARSAL_EXECUTION_SHA = "457fd35ed47f76463d72ba19c7eaf5527a275c3d933279b972adeac5a39966e8"


def checksum(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def approval_comment(plan_sha, generation=41, *, disabled=False):
    if disabled:
        return f"I approve the MB-03 staging generation-{generation} controller rollout with live execution disabled for plan {plan_sha}."
    return f"I approve the MB-03 staging generation-{generation} controller-only rollout for plan {plan_sha}."


def checked_image(digest):
    require(isinstance(digest, str) and re.fullmatch(r"sha256:[0-9a-f]{64}", digest), "Exact controller digest required")
    return h.CONTROLLER.split("@")[0] + "@" + digest


def binding(run, sha, version, image):
    require(version == WRITER and image == DEPLOYED_DIGEST
            and PACKET["executionAuthorized"] is False and PACKET["status"] == "READY_FOR_POLICY_REVIEW"
            and PACKET["decisionSha256"] == checksum(PACKET["decision"]) == DECISION,
            "Unreviewed successor binding")
    return {**h.binding(run, sha, version), "approvalVersion": APPROVAL, "scopeDigest": DECISION,
            "controllerDigest": image, "generation": DEPLOYED_GENERATION}


def approved(bound, reserve=0, *, return_deadline=False):
    return approved_step(bound, job_name=NAME, step=WAIT, baseline=PRECHECK,
                         window=12 * 60 - reserve, return_deadline=return_deadline)


def check_signed_job_identity(job, generation):
    meta, status = job["metadata"], job["status"]
    require(meta.get("labels", {}).get("cloud.googleapis.com/location") == REGION,
            "Signed controller region differs")
    require(meta["name"] == terminal.JOB and meta["uid"] == h.promotion["UID"] and meta["namespace"] == "211508256780"
            and meta.get("resourceVersion") and int(meta["generation"]) == int(status["observedGeneration"]) == generation
            and [c["status"] for c in status["conditions"] if c["type"] == "Ready"] == ["True"],
            "Signed controller identity, generation or readiness changed")


def check_configuration(job, generation, image):
    check_signed_job_identity(job, generation)
    spec = copy.deepcopy(job["spec"])
    container = h.promotion["container"](spec)
    require(container["image"] == image, "Controller image differs")
    container["image"] = h.IMAGE
    require(checksum(spec) == h.SPEC_HASH, "Signed controller spec changed beyond image")


def check_job(job, generation, image):
    check_configuration(job, generation, image)
    status = job["status"]
    last = status["latestCreatedExecution"]
    require(status["executionCount"] == EXECUTIONS and last["name"] == continuation.EXECUTION
            and last["completionStatus"] == "EXECUTION_FAILED", "Signed controller execution history changed")


# System event emitted at the end of the reviewed generation-40 replacement.
ROLLOUT_LOG = f"projects/{terminal.PROJECT}/logs/cloudaudit.googleapis.com%2Fsystem_event"
ROLLOUT_EVENT = "1mdo0ea8rfi"
ROLLOUT_TIME = "2026-12-02T18:42:53.432847Z"


def inspect_deployed_rollout(cloud=terminal.cloud):
    query = f'logName="{ROLLOUT_LOG}" AND insertId="{ROLLOUT_EVENT}" AND timestamp="{ROLLOUT_TIME}"'
    events = json.loads(cloud("logging", "read", query, "--format=json", "--limit=2"))
    require(len(events) == 1, "Expected exactly one staging replacement audit record")
    record, = events
    audit, resource = record["protoPayload"], record["resource"]
    require(record["logName"] == ROLLOUT_LOG and record["insertId"] == ROLLOUT_EVENT and record["timestamp"] == ROLLOUT_TIME
            and resource["type"] == "cloud_run_job" and resource["labels"] == {
                "job_name": terminal.JOB, "location": REGION, "project_id": terminal.PROJECT}
            and audit["serviceName"] == "run.googleapis.com" and audit["methodName"] == "/Jobs.ReplaceJob"
            and audit["resourceName"] == f"namespaces/{terminal.PROJECT}/jobs/{terminal.JOB}"
            and audit.get("status", {}).get("code", 0) == 0, "Unexpected staging rollout audit identity or outcome")
    image = checked_image(DEPLOYED_DIGEST)
    check_job(audit["response"], DEPLOYED_GENERATION, image)
    current = json.loads(cloud("run", "jobs", "describe", terminal.JOB, f"--region={REGION}", "--format=json"))
    check_configuration(current, DEPLOYED_GENERATION, image)
    status = current["status"]
    count, latest = status["executionCount"], status["latestCreatedExecution"]
    require(type(count) is int and count >= EXECUTIONS and isinstance(latest["name"], str)
            and latest["name"].startswith(terminal.JOB + "-"), "Invalid current execution history")
    if count == EXECUTIONS:
        check_job(current, DEPLOYED_GENERATION, image)
    else:
        require(latest["name"] != continuation.EXECUTION, "Execution count advanced without a new execution identity")
    return {"status": "ROLLOUT_CONFIGURATION_VERIFIED", "job": terminal.JOB, "jobUid": current["metadata"]["uid"],
            "region": REGION, "generation": DEPLOYED_GENERATION, "digest": DEPLOYED_DIGEST,
            "auditEvent": ROLLOUT_EVENT, "completedAt": ROLLOUT_TIME, "countAtRollout": EXECUTIONS,
            "currentCount": count, "latestExecution": latest["name"], "missionAuthorized": False}


def worker_image_pin(spec):
    c = h.promotion["container"](spec)
    entries = [entry for entry in c["env"] if entry["name"] == "PBOS_PLAYBOOK_IMAGE"]
    require(len(entries) == 1 and set(entries[0]) == {"name", "value"}
            and isinstance(entries[0]["value"], str), "Expected one literal signed worker image pin")
    return entries[0]


def mission_execution_flag(spec):
    container = h.promotion["container"](spec)
    env = container.get("env")
    require(isinstance(env, list), "Expected the existing mission execution flag")
    entries = [entry for entry in env if isinstance(entry, dict) and entry.get("name") == "PBOS_MISSION_EXECUTION_APPROVED"]
    require(len(entries) == 1 and set(entries[0]) == {"name", "value"}
            and entries[0]["value"] in ("true", "false"), "Expected one literal true/false mission execution flag")
    return entries[0]


def checked_forward_publication(publication, workflow_core, candidate_core, image):
    fields = {"runId", "sourceCommit", "artifactId", "artifactSha256", "image", "controllerAmd64Image"}
    require(isinstance(publication, dict) and set(publication) == fields,
            "Expected the exact authenticated forward publication evidence")
    require(isinstance(workflow_core, str) and re.fullmatch(r"[0-9a-f]{40}", workflow_core),
            "Expected the exact rollout workflow commit")
    require(isinstance(publication["runId"], str) and re.fullmatch(r"[1-9][0-9]*", publication["runId"])
            and type(publication["artifactId"]) is int and 0 < publication["artifactId"] < 2**53
            and isinstance(publication["artifactSha256"], str)
            and re.fullmatch(r"sha256:[0-9a-f]{64}", publication["artifactSha256"])
            and publication["sourceCommit"] == candidate_core and publication["image"] == image,
            "Forward publication does not bind the candidate source and image")
    child = publication["controllerAmd64Image"]
    require(isinstance(child, str) and child.startswith(h.CONTROLLER.split("@")[0] + "@")
            and child == checked_image(child.rsplit("@", 1)[-1]), "Expected the published Linux AMD64 controller image")
    return copy.deepcopy(publication)


def candidate_spec(before, controller_image, update_worker, *, disable_mission=False):
    spec = copy.deepcopy(before)
    h.promotion["container"](spec)["image"] = controller_image
    if disable_mission:
        require(not update_worker, "Disabled forward preparation preserves the worker image")
        mission_execution_flag(spec)["value"] = "false"
    if update_worker:
        pin = worker_image_pin(spec)
        require(pin["value"] == PACKET["decision"]["laterBoot"]["image"], "Worker image is not the reviewed predecessor")
        pin["value"] = REHEARSAL_WORKER_IMAGE
    return spec


def transition_source(job):
    generation = int(job["metadata"]["generation"])
    if generation in (REHEARSAL_GENERATION, 42, 43, 44, 45, 46, 47, 48, *DISABLED_SCHEMAS):
        spec_sha, digest = {
            REHEARSAL_GENERATION: (REHEARSAL_SPEC_SHA, REHEARSAL_CONTROLLER_DIGEST),
            42: (DRILL_SPEC_SHA, DRILL_BASELINE_DIGEST),
            43: (GEN43_SPEC_SHA, DRILL_PUBLICATION_DIGEST),
            44: (GEN44_SPEC_SHA, GEN44_INDEX_DIGEST),
            45: (GEN45_SPEC_SHA, GEN45_INDEX_DIGEST),
            46: (GEN46_SPEC_SHA, GEN46_INDEX_DIGEST),
            48: (GEN48_SPEC_SHA, GEN48_INDEX_DIGEST),
            47: (GEN47_SPEC_SHA, GEN47_INDEX_DIGEST),
            49: (FORWARD_SPEC_SHA, FORWARD_CONTROLLER_IMAGE.rsplit("@", 1)[-1]),
            50: (GEN50_SPEC_SHA, GEN50_INDEX_DIGEST),
            51: (GEN51_SPEC_SHA, GEN51_INDEX_DIGEST),
        }[generation]
        if generation in (50, 51):
            require(mission_execution_flag(job["spec"])["value"] == "false"
                    and h.promotion["container"](job["spec"])["image"] == checked_image(digest)
                    and worker_image_pin(job["spec"])["value"] == REHEARSAL_WORKER_IMAGE,
                    f"Generation {generation} must preserve the disabled controller and reviewed worker")
        if generation == 49:
            require(FORWARD_CANDIDATE["executionAuthorized"] is False
                    and FORWARD_CANDIDATE["deployment"]["jobGeneration"] == "49"
                    and FORWARD_CANDIDATE["baselineCount"] == 34
                    and FORWARD_CANDIDATE["latestExecution"] == terminal.JOB + "-gj87g",
                    "Forward baseline differs from the recorded generation-49 candidate")
        check_signed_job_identity(job, generation)
        require(checksum(job["spec"]) == spec_sha, f"Generation {generation} job spec differs from the reviewed rollout")
        require(type(job["status"]["executionCount"]) is int and job["status"]["executionCount"] == 34 and
                job["status"]["latestCreatedExecution"]["name"] == terminal.JOB + "-gj87g" and
                job["status"]["latestCreatedExecution"]["completionStatus"] == "EXECUTION_FAILED",
                f"Generation {generation} execution count or latest execution differs from the reviewed rollout")
        return generation, checked_image(digest)
    image = checked_image(DEPLOYED_DIGEST)
    check_configuration(job, DEPLOYED_GENERATION, image)
    return DEPLOYED_GENERATION, image


def preview_rehearsal_image_transition(job, execution, candidate_core, candidate_digest, *, update_worker=False,
                                       forward_publication=None, workflow_core=None):
    """Bind the permitted controller changes to provider snapshots for independent review."""
    after = checked_image(candidate_digest)
    generation, before = transition_source(job)
    forward_disabled = forward_publication is not None
    require(forward_disabled == (generation in DISABLED_SCHEMAS),
            "Expected the explicit disabled forward publication transition only for generations 49 through 51")
    require(forward_disabled or workflow_core is None, "Workflow commit is only valid for disabled forward preparation")
    h.promotion["require_replaceable_metadata"](job["metadata"])
    require(isinstance(candidate_core, str) and re.fullmatch(r"[0-9a-f]{40}", candidate_core)
            and candidate_core != DEPLOYED_IMAGE_SOURCE
            and after not in (before, h.IMAGE, continuation.IMAGE, checked_image(DEPLOYED_DIGEST)),
            "New candidate Core commit and controller image are required")
    publication = None
    if forward_disabled:
        require(not update_worker and candidate_core != CLOSING_SOURCE,
                "Disabled forward preparation requires a new controller source and unchanged worker")
        publication = checked_forward_publication(forward_publication, workflow_core, candidate_core, after)
    schema = TWO_IMAGE_TRANSITION_SCHEMA if update_worker else TRANSITION_SCHEMA
    if generation in (REHEARSAL_GENERATION, 42, 43, 44, 45, 46, 47, 48, *DISABLED_SCHEMAS):
        require(not update_worker, f"Generation {generation} permits only the controller image to change")
        require(candidate_core != REHEARSAL_SOURCE, "Candidate Core matches the deployed generation-41 source")
        require(checksum(execution) == REHEARSAL_EXECUTION_SHA, "Historical gj87g execution differs from the reviewed export")
        schema = REFRESH_SCHEMA
        if generation == 42:
            require((candidate_core, candidate_digest) == (DRILL_PUBLICATION_CORE, DRILL_PUBLICATION_DIGEST),
                    "Expected the exact controller publication from run 47447706390")
            schema = DRILL_REFRESH_SCHEMA
        elif generation in (43, 44, 45, 46, 47, 48):
            source, index, previous, schema = {
                43: (WORKER_FIX_SOURCE, WORKER_FIX_INDEX, GEN43_AMD64_DIGEST, WORKER_FIX_SCHEMA),
                44: (COLLECTOR_FIX_SOURCE, COLLECTOR_FIX_INDEX, GEN44_AMD64_DIGEST, COLLECTOR_FIX_SCHEMA),
                45: (REHEARSAL_EDIT_SOURCE, REHEARSAL_EDIT_INDEX, GEN45_AMD64_DIGEST, REHEARSAL_EDIT_SCHEMA),
                46: (PATCH_INPUT_SOURCE, PATCH_INPUT_INDEX, GEN46_AMD64_DIGEST, PATCH_INPUT_SCHEMA),
                48: (CLOSING_SOURCE, CLOSING_INDEX, GEN48_AMD64_DIGEST, CLOSING_SCHEMA),
                47: (PARITY_SOURCE, PARITY_INDEX, GEN47_AMD64_DIGEST, PARITY_SCHEMA),
            }[generation]
            require(candidate_core == source, "Expected the reviewed controller fix image source")
            require(index.is_file(), "Missing reviewed controller publication index")
            reviewed_index = index.read_bytes()
            require(candidate_digest == "sha256:" + hashlib.sha256(reviewed_index).hexdigest(),
                    "Controller image differs from the reviewed publication")
            runtime_image = h.readiness["common"]["execution_image_from_index"](after, reviewed_index)
            require(runtime_image != checked_image(previous), "Fix must change the runnable controller image")
        elif generation in DISABLED_SCHEMAS:
            schema = DISABLED_SCHEMAS[generation]
    meta, status = job["metadata"], job["status"]
    latest, count = status["latestCreatedExecution"], status["executionCount"]
    name, outcome = latest["name"], latest["completionStatus"]
    require(type(count) is int and count >= EXECUTIONS
            and re.fullmatch(re.escape(terminal.JOB) + r"-[a-z0-9]+", name)
            and outcome in ("EXECUTION_SUCCEEDED", "EXECUTION_FAILED", "EXECUTION_CANCELLED"),
            "Latest signed controller execution is missing or still active")
    execution_meta, execution_status = execution["metadata"], execution["status"]
    labels = execution_meta["labels"]
    expected_generation = PRE_ROLLOUT_GENERATION if count == EXECUTIONS else DEPLOYED_GENERATION
    require(execution["kind"] == "Execution" and execution_meta["name"] == name
            and execution_meta["namespace"] == meta["namespace"]
            and re.fullmatch(r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}", execution_meta["uid"])
            and labels["run.googleapis.com/job"] == terminal.JOB and labels["run.googleapis.com/jobUid"] == meta["uid"]
            and labels["cloud.googleapis.com/location"] == REGION
            and labels["run.googleapis.com/jobGeneration"] == str(expected_generation),
            "Execution export does not match the signed controller's latest execution")
    expected_status = "True" if outcome == "EXECUTION_SUCCEEDED" else "False"
    completed_at = execution_status.get("completionTime")
    require(isinstance(completed_at, str) and bool(completed_at) and int(execution_status.get("runningCount", 0)) == 0
            and [c["status"] for c in execution_status["conditions"] if c["type"] == "Completed"] == [expected_status],
            "Latest signed controller execution has no matching terminal status")
    timestamp(completed_at)
    if count == EXECUTIONS:
        check_job(job, DEPLOYED_GENERATION, before)
        continuation.check_closed_execution(execution)
    else:
        require(name != continuation.EXECUTION, "Execution count advanced without a new execution identity")

    desired_spec = candidate_spec(job["spec"], after, update_worker, disable_mission=forward_disabled)
    plan = {
        "schema": schema,
        "project": terminal.PROJECT, "region": REGION, "job": terminal.JOB, "jobUid": meta["uid"],
        "generation": generation, "resourceVersion": meta["resourceVersion"],
        "executionCount": count, "latestExecution": name, "latestExecutionUid": execution_meta["uid"],
        "latestExecutionStatus": outcome, "latestExecutionCompletedAt": completed_at,
        "latestExecutionSha256": checksum(execution),
        "currentImage": before, "candidateImage": after, "candidateCore": candidate_core,
        "currentSpecSha256": checksum(job["spec"]), "candidateSpecSha256": checksum(desired_spec),
    }
    if update_worker:
        plan.update(currentWorkerImage=worker_image_pin(job["spec"])["value"],
                    candidateWorkerImage=REHEARSAL_WORKER_IMAGE)
    if forward_disabled:
        plan.update(workflowCore=workflow_core, imagePublication=publication)
    result = {"status": "IMAGE_TRANSITION_PREVIEW", "plan": plan, "planSha256": checksum(plan), "missionAuthorized": False}
    if forward_disabled:
        result["missionExecutionDisabled"] = True
    return result


def reviewed_transition(preview, reviewed_sha, before, execution, index_bytes):
    require(isinstance(preview, dict), "Expected a reviewed transition preview")
    require(isinstance(preview.get("plan"), dict), "Expected a reviewed transition plan")
    forward_disabled = preview["plan"].get("schema") in DISABLED_SCHEMAS.values()
    preview_fields = {"status", "plan", "planSha256", "missionAuthorized"}
    if forward_disabled:
        preview_fields.add("missionExecutionDisabled")
    protected_fields = preview_fields | {"controllerAmd64Image", "requiredApprovalComment"}
    fields = set(preview)
    require(fields == preview_fields or fields == protected_fields, "Unexpected transition preview fields")
    bare_preview = {key: preview[key] for key in preview_fields}
    plan = bare_preview["plan"]
    schema = plan["schema"]
    require(schema in (TRANSITION_SCHEMA, TWO_IMAGE_TRANSITION_SCHEMA, REFRESH_SCHEMA, DRILL_REFRESH_SCHEMA, WORKER_FIX_SCHEMA, COLLECTOR_FIX_SCHEMA, REHEARSAL_EDIT_SCHEMA, PATCH_INPUT_SCHEMA, PARITY_SCHEMA, CLOSING_SCHEMA, *DISABLED_SCHEMAS.values()), "Unrecognized image transition plan")
    update_worker = schema == TWO_IMAGE_TRANSITION_SCHEMA
    image_digest = plan["candidateImage"].rsplit("@", 1)[-1]
    forward_options = {"forward_publication": plan["imagePublication"], "workflow_core": plan["workflowCore"]} if forward_disabled else {}
    expected = preview_rehearsal_image_transition(before, execution, plan["candidateCore"], image_digest,
                                                  update_worker=update_worker, **forward_options)
    require(reviewed_sha == expected["planSha256"] and checksum(bare_preview) == checksum(expected),
            "Image transition differs from the independently reviewed plan SHA-256")
    require(0 < len(index_bytes) <= 1024 * 1024, "Expected the local published controller OCI index")
    image = expected["plan"]["candidateImage"]
    amd64 = h.readiness["common"]["execution_image_from_index"](image, index_bytes)
    if forward_disabled:
        require(amd64 == plan["imagePublication"]["controllerAmd64Image"],
                "Forward publication AMD64 image differs from the verified registry index")
        previous_amd64 = (checked_image(GEN51_AMD64_DIGEST) if plan["generation"] == 51 else
                          checked_image(GEN50_AMD64_DIGEST) if plan["generation"] == 50 else
                          h.readiness["common"]["execution_image_from_index"](FORWARD_CONTROLLER_IMAGE, CLOSING_INDEX.read_bytes()))
        require(amd64 != previous_amd64, "Disabled forward preparation must change the runnable controller image")
    if fields == protected_fields:
        require(schema in (REFRESH_SCHEMA, DRILL_REFRESH_SCHEMA, WORKER_FIX_SCHEMA, COLLECTOR_FIX_SCHEMA, REHEARSAL_EDIT_SCHEMA, PATCH_INPUT_SCHEMA, PARITY_SCHEMA, CLOSING_SCHEMA, *DISABLED_SCHEMAS.values())
                and preview["controllerAmd64Image"] == amd64
                and preview["requiredApprovalComment"] == approval_comment(reviewed_sha, plan["generation"], disabled=forward_disabled),
                "Protected transition summary differs from the verified image or approval comment")
    return candidate_spec(before["spec"], image, update_worker, disable_mission=forward_disabled), amd64


def verify_rehearsal_image_transition(preview, reviewed_sha, before, execution, after, index_bytes):
    desired_spec, amd64 = reviewed_transition(preview, reviewed_sha, before, execution, index_bytes)
    next_generation = preview["plan"]["generation"] + 1
    check_signed_job_identity(after, next_generation)
    before_meta, after_meta = before["metadata"], after["metadata"]
    before_status, after_status = before["status"], after["status"]
    require(after_meta["resourceVersion"] != before_meta["resourceVersion"]
            and checksum(after_status["latestCreatedExecution"]) == checksum(before_status["latestCreatedExecution"])
            and type(after_status["executionCount"]) is int
            and after_status["executionCount"] == before_status["executionCount"],
            "Signed controller execution history or revision changed")
    # The provider can stamp a replacement's client, last modifier, and operation.
    controller_metadata = {
        "labels": {"run.googleapis.com/lastUpdatedTime"},
        "annotations": {"run.googleapis.com/client-name", "run.googleapis.com/client-version",
                        "run.googleapis.com/lastModifier", "run.googleapis.com/operation-id"},
    }
    for field, provider_keys in controller_metadata.items():
        preserved = [{k: v for k, v in meta.get(field, {}).items() if k not in provider_keys} for meta in (before_meta, after_meta)]
        require(checksum(preserved[0]) == checksum(preserved[1]), "Signed controller metadata changed beyond provider bookkeeping")
    effective = h.promotion["effective_spec"]
    require(checksum(effective(after["spec"])) == checksum(effective(desired_spec)),
            "Signed controller export differs from the reviewed image changes")
    result = {"status": "IMAGE_TRANSITION_EXPORTS_VERIFIED", "planSha256": reviewed_sha,
            "generation": next_generation, "executionCount": after_status["executionCount"],
            "controllerAmd64Image": amd64, "missionAuthorized": False}
    if preview["plan"]["schema"] in DISABLED_SCHEMAS.values():
        result["missionExecutionDisabled"] = True
    return result


def prospective_rehearsal_image_parity(preview, reviewed_sha, before, execution, index_bytes):
    desired_spec, amd64 = reviewed_transition(preview, reviewed_sha, before, execution, index_bytes)
    worker = worker_image_pin(desired_spec)["value"]
    result = {"status": "REHEARSAL_IMAGE_PINS_MATCH_PROPOSAL", "planSha256": reviewed_sha,
              "controllerAmd64Image": amd64, "candidateWorkerImage": worker, "missionAuthorized": False}
    if preview["plan"]["schema"] in DISABLED_SCHEMAS.values():
        result["missionExecutionDisabled"] = True
    if worker != REHEARSAL_WORKER_IMAGE:
        result.update(status="BLOCKED", reason="Candidate signed job lacks the reviewed rehearsal worker image",
                      requiredWorkerImage=REHEARSAL_WORKER_IMAGE)
    return result


def read_rehearsal_transition_baseline(request):
    """Read the pinned signed job and its latest execution for the transition verifier."""
    endpoint = h.promotion["ENDPOINT"]
    before = request("GET", endpoint)
    transition_source(before)
    latest = before["status"]["latestCreatedExecution"]["name"]
    require(isinstance(latest, str) and re.fullmatch(re.escape(terminal.JOB) + r"-[a-z0-9]+", latest),
            "Invalid latest signed controller execution name")
    execution_path = f"{endpoint.rsplit('/jobs/', 1)[0]}/executions/{latest}"
    return before, request("GET", execution_path)


def rollout_reviewed_rehearsal_transition(request, mode, preview, reviewed_sha, index_bytes, *, pause=time.sleep):
    """Preview or replace the signed job once after a protected caller verifies independent approval."""
    require(mode in ("--preview", "--apply") and preview["plan"]["schema"] in (TWO_IMAGE_TRANSITION_SCHEMA, REFRESH_SCHEMA, DRILL_REFRESH_SCHEMA, WORKER_FIX_SCHEMA, COLLECTOR_FIX_SCHEMA, REHEARSAL_EDIT_SCHEMA, PATCH_INPUT_SCHEMA, PARITY_SCHEMA, CLOSING_SCHEMA, *DISABLED_SCHEMAS.values()),
            "Expected a reviewed rehearsal rollout")
    require(isinstance(reviewed_sha, str) and re.fullmatch(r"[0-9a-f]{64}", reviewed_sha)
            and reviewed_sha == preview["planSha256"], "Expected the independently reviewed plan SHA-256")
    before, execution = read_rehearsal_transition_baseline(request)
    desired, amd64 = reviewed_transition(preview, reviewed_sha, before, execution, index_bytes)
    manifest = {"apiVersion": "run.googleapis.com/v1", "kind": "Job", "metadata": {"name": terminal.JOB}, "spec": desired}

    source_generation = preview["plan"]["generation"]

    def check_readback(current, generation):
        if generation == source_generation:
            reviewed_transition(preview, reviewed_sha, current, execution, index_bytes)
        else:
            verify_rehearsal_image_transition(preview, reviewed_sha, before, execution, current, index_bytes)

    h.promotion["apply_reviewed"](mode, request, pause, before, manifest, h.promotion["effective_spec"](desired),
                                  check_readback, source_generation, endpoint=h.promotion["ENDPOINT"])
    applied = mode == "--apply"
    result = {"status": "REHEARSAL_IMAGE_TRANSITION_VERIFIED" if applied else "SERVER_PREVIEW_VERIFIED",
            "planSha256": reviewed_sha, "generation": source_generation + int(applied),
            "executionCount": before["status"]["executionCount"], "controllerAmd64Image": amd64,
            "missionAuthorized": False}
    if preview["plan"]["schema"] in DISABLED_SCHEMAS.values():
        result["missionExecutionDisabled"] = True
    return result


def rollout(request, image, mode):
    desired = checked_image(image)
    require(desired not in (h.IMAGE, continuation.IMAGE) and mode in ("--preview", "--apply"), "Successor rollout scope")
    live = request("GET", h.promotion["ENDPOINT"])
    check_job(live, PRE_ROLLOUT_GENERATION, continuation.IMAGE)
    continuation.check_closed_execution(request("GET", PREDECESSOR_PATH))
    spec = copy.deepcopy(live["spec"])
    h.promotion["container"](spec)["image"] = desired
    manifest = {"apiVersion": "run.googleapis.com/v1", "kind": "Job", "metadata": {"name": terminal.JOB}, "spec": spec}
    return h.promotion["apply_reviewed"](mode, request, time.sleep, live, manifest, h.promotion["effective_spec"](spec),
        lambda job, gen: check_job(job, gen, desired if gen == DEPLOYED_GENERATION else continuation.IMAGE),
        PRE_ROLLOUT_GENERATION)


def baseline(request, bound, nonce=None):
    image = checked_image(bound["controllerDigest"])
    check_job(request("GET", h.promotion["ENDPOINT"]), DEPLOYED_GENERATION, image)
    continuation.check_closed_execution(request("GET", PREDECESSOR_PATH))
    job = request("GET", h.JOB)
    require(not job.get("reconciling"), "Signed controller is reconciling")
    preview = h.promotion["writer_validation_request"](job, bound["version"], generation=DEPLOYED_GENERATION, image=image,
                                                      executions=EXECUTIONS, previous=continuation.EXECUTION)
    override, = preview["overrides"]["containerOverrides"]
    task = job["template"]["template"]
    require(int(job["template"]["taskCount"]) == 1 and int(task["maxRetries"]) == 0, "Unsafe task count or retries")
    override["args"] = recovery_controller_args(task["containers"][0]["args"], "--terminal-successor")
    override["env"].append({"name": "PBOS_RECOVERY_APPROVAL_JSON", "valueSource": {"secretKeyRef": {
        "secret": h.APPROVAL, "version": bound["approvalVersion"]}}})
    if nonce is not None:
        override["env"].append({"name": "PBOS_SUCCESSOR_OWNER_NONCE", "value": nonce})
    return {"etag": preview["etag"], "overrides": preview["overrides"]}


def require_unused_slot():
    parent = urlsplit(terminal.JOURNAL)
    name = parent.path[1:] + ".successor-2"
    path = "/storage/v1/b/" + parent.netloc + "/o/" + quote(name, safe="") + "?fields=generation"
    status, _ = writer.request("storage.googleapis.com", path, "GET", writer.preflight_access_token())
    require(status == 404, "Successor reservation present or unreadable; reconcile only")


def inspect_before_signing(image, read=terminal.gh):
    # The custodian can read both projects. The staging runner keeps its limited GitHub installation.
    observed = continuation.inspect(read=read, deployed_job_check=lambda job: check_job(job, DEPLOYED_GENERATION, checked_image(image)))
    require(observed == PACKET, "Terminal successor packet changed")


def local_transition_command(mode, args):
    def load(path):
        return json.loads(Path(path).read_text(encoding="utf-8"))

    if mode == "--preview-rehearsal-image-transition":
        update_worker = args[:1] == ["--with-reviewed-worker"]
        if update_worker:
            args = args[1:]
        require(len(args) == 4, "Usage: --preview-rehearsal-image-transition [--with-reviewed-worker] "
                                "<job.json> <execution.json> <core-sha> <image-digest>")
        job, execution, core, digest = args
        return preview_rehearsal_image_transition(load(job), load(execution), core, digest, update_worker=update_worker)

    verify = mode == "--verify-rehearsal-image-transition"
    after_example = " <after-job.json>" if verify else ""
    require(len(args) == (6 if verify else 5), f"Usage: {mode} <preview.json> <reviewed-sha> "
                                              f"<before-job.json> <execution.json>{after_example} <controller-index.json>")
    plan_path, reviewed_sha, before_path, execution_path, *extra_paths, index_path = args
    preview, before, execution = (load(path) for path in (plan_path, before_path, execution_path))
    with Path(index_path).open("rb") as index_file:
        index_bytes = index_file.read(1024 * 1024 + 1)
    if verify:
        return verify_rehearsal_image_transition(preview, reviewed_sha, before, execution, load(extra_paths[0]), index_bytes)
    return prospective_rehearsal_image_parity(preview, reviewed_sha, before, execution, index_bytes)


def main():
    if sys.argv[1:2] and sys.argv[1] in ("--preview-rehearsal-image-transition", "--verify-rehearsal-image-transition",
                                        "--check-rehearsal-image-parity"):
        try:
            result = local_transition_command(sys.argv[1], sys.argv[2:])
        except HandoffError as error:
            sys.exit(str(error))
        except (KeyError, OSError, TypeError, ValueError, AttributeError):
            sys.exit("Image transition requires valid local job, execution, and registry evidence")
        print(json.dumps(result, sort_keys=True))
        if result["status"] == "BLOCKED":
            sys.exit(2)
        return
    mode, = sys.argv[1:]
    if mode == "--inspect-deployed-rollout":
        print(json.dumps(inspect_deployed_rollout()))
        return
    image = os.environ["SUCCESSOR_IMAGE"]
    if mode == "--deployed-image-source":
        require(image == DEPLOYED_DIGEST, "Expected generation-40 controller digest")
        print(DEPLOYED_IMAGE_SOURCE)
        return
    if mode in ("--preview", "--apply"):
        print(rollout(h.request_cloud, image, mode))
        return
    bound = binding(os.environ["GITHUB_RUN_ID"], os.environ["GITHUB_SHA"], os.environ["RECOVERY_WRITER_VERSION"], image)
    require(os.environ["GITHUB_RUN_ATTEMPT"] == "1", "Repeated protected run")
    if mode == "preflight":
        baseline(h.request_cloud, bound)
        perms = {"run.jobs.runWithOverrides", "run.executions.get"}
        require(perms.issubset(h.request_cloud("POST", h.JOB + ":testIamPermissions",
                {"permissions": sorted(perms)}).get("permissions", [])), "Missing protected caller permission")
        print(json.dumps(h.verified_readiness_receipts(h.request_cloud, h.readiness["scoped_receipt"])))
        return
    require(mode == "handoff", "Unsupported successor operation")
    submitted = {}
    def prepare(request, ticket):
        submitted.update(nonce=ticket["nonce"])
        return baseline(request, bound, ticket["nonce"])
    resource = h.submit(bound, int(os.environ["RECOVERY_BASELINE_TIME"]), h.request_cloud, h.gh_json,
                        prepare=prepare, previous=continuation.EXECUTION)
    def verify(task, version):
        h.verify_executed_refs(task, version, approval_version=APPROVAL, mode="--terminal-successor",
                               images=(checked_image(image), checked_image(os.environ["SUCCESSOR_AMD64"])))
        require([e for e in task["containers"][0]["env"] if e["name"] == "PBOS_SUCCESSOR_OWNER_NONCE"] ==
                [{"name": "PBOS_SUCCESSOR_OWNER_NONCE", "value": submitted["nonce"]}], "Executed owner nonce differs")
    h.observe(resource, h.request_cloud, WRITER, verify=verify, generation=DEPLOYED_GENERATION, executions=EXECUTIONS)


if __name__ == "__main__":
    main()
