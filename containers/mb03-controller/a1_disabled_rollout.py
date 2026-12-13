"""Inert A1 rollout and separately reviewed Gate A activation. No RunJob operations."""
import copy
import json
import re
import subprocess
import time
from pathlib import Path

import successor_handoff as t
from writer_handoff import require

P = t.h.promotion
BASE = "208bdb0e3e3622ea7222dbae462ac0e69877296ade6d1a9a6732e48c0173f792"
JOB = "pbos-mb03-playbook-codex"
LATEST = JOB + "-gj87g"
V2 = "/v2/projects/pbos-genesis-staging/locations/us-west1/jobs/" + JOB
ROOT = Path(__file__).resolve().parents[2]
ACCOUNT_ENV = "PBOS_EXPECTED_RUNTIME_SERVICE_ACCOUNT"
SHARED = json.loads((ROOT / "infra/mb03/mission-001-forward-candidate.json").read_text())["deployment"]["controllerIdentity"]
ACCOUNT = json.loads((ROOT / "pbos/production-runtime/mission001-a1-controller.json").read_text())["serviceAccount"]
DIRECT = "PBOS_VERCEL_SANDBOX_TOKEN"
DB = "PBOS_DATABASE_URL"
MOUNTS = {"execution-state", "evidence-state", "observation-state", "pps-canon"}
# Closed set of distinct references. The protected review covers the exact versions.
REFS = {
    "PBOS_A1_HOST_DATABASE_URL": ("mb03-a1-controller-neon", "controllerDbVersion"),
    "PBOS_FORWARD_GITHUB_READ_TOKEN": ("mb03-forward-github-read-token", "githubReadVersion"),
}


def parse(raw, limit):
    def unique(pairs):
        require(len(dict(pairs)) == len(pairs), "Duplicate A1 input")
        return dict(pairs)
    require(isinstance(raw, str) and 0 < len(raw) <= limit, "Expected reviewed A1 coordinates")
    return json.loads(raw, object_pairs_hook=unique)


def bindings(raw, publication):
    pins = parse(raw, 512)
    require(type(pins) is dict and set(pins) == {
        "controllerDbVersion", "githubReadVersion", "approvalSlot", "nonce"
    }, "Expected only reviewed A1 version numbers, approval slot and owner nonce")
    require(all(isinstance(v, str) and re.fullmatch(r"[1-9][0-9]{0,18}", v)
                for k, v in pins.items() if k != "nonce"), "Numbered references only")
    # Retired versions 1..5 predate this release. An exact unused slot still
    # needs current custodian inventory and independent review, never auto-increment.
    require(int(pins["approvalSlot"]) > 5, "Historical approval slot is retired")
    nonce = pins["nonce"]
    require(isinstance(nonce, str) and re.fullmatch(
        r"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}", nonce),
        "Reviewed forward nonce required")
    # Reference only. No approval is created, fetched or implied by this rollout.
    literals = {
        "PBOS_FORWARD_APPROVAL_REF": "projects/pbos-genesis-staging/secrets/mb03-mission-001-recovery-approval/versions/" + pins["approvalSlot"],
        "PBOS_FORWARD_DECISION_FILE": "/var/lib/pbos-missions/forward-decision.json",
        "PBOS_FORWARD_REHEARSAL_FILE": "/var/lib/pbos-missions/forward-rehearsal.json",
        "PBOS_FORWARD_IMAGE_BUILD_RUN_ID": publication["runId"],
        "PBOS_SUCCESSOR_OWNER_NONCE": nonce,
    }
    return literals, {key: (secret, pins[field]) for key, (secret, field) in REFS.items()}


def check_identity(task, generation, *, v2):
    require(generation in (52, 53, 54) and SHARED != ACCOUNT, "Unexpected A1 identity transition")
    expected = SHARED if generation == 52 else ACCOUNT
    field = "serviceAccount" if v2 else "serviceAccountName"
    pins = [e for e in task["containers"][0]["env"] if e["name"] == ACCOUNT_ENV]
    require(task.get(field) == expected and pins == [{"name": ACCOUNT_ENV, "value": expected}],
            "A1 controller identity drift")


def configure(template, image, inputs, *, v2):
    desired = copy.deepcopy(template)
    task = desired["template"] if v2 else desired["template"]["spec"]
    require(desired["taskCount"] == 1 and desired.get("parallelism", 1) == 1
            and task["maxRetries"] == 0 and len(task["containers"]) == 1, "Unexpected task policy")
    check_identity(task, 52, v2=v2)
    task["serviceAccount" if v2 else "serviceAccountName"] = ACCOUNT
    desired["parallelism"] = 1
    c = task["containers"][0]
    env = {e["name"]: e for e in c["env"]}
    literals, refs = inputs
    require(len(env) == len(c["env"]) and DIRECT in env and not (env.keys() & (literals.keys() | refs.keys()))
            and env["PBOS_MISSION_EXECUTION_APPROVED"]["value"] == "false"
            and c["args"][-1] == "--recover-plan-ready", "Expected unarmed historical controller")
    source, name, version = ("valueSource", "secret", "version") if v2 else ("valueFrom", "name", "key")
    existing = env[DB][source]["secretKeyRef"]
    require(existing == {name: "mb03-execution-neon", version: "latest"}, "Execution DB reference drift")
    existing[version] = "1"
    env[ACCOUNT_ENV]["value"] = ACCOUNT
    c["image"] = image
    c["env"].remove(env[DIRECT])
    c["env"].extend({"name": k, "value": v} for k, v in literals.items())
    c["env"].extend({"name": k, source: {"secretKeyRef": {name: n, version: v}}}
                    for k, (n, v) in refs.items())
    field = "gcs" if v2 else "csi"
    mounts = [v for v in task["volumes"] if field in v]
    require(len(mounts) == 4 and {v["name"] for v in mounts} == MOUNTS, "Unexpected storage mounts")
    for v in mounts:
        v[field]["readOnly"] = True
    return desired


def project_json(message):
    result = subprocess.run(["node", "--import", "tsx", "containers/mb03-controller/a1_projection.cjs"],
                            cwd=ROOT, input=json.dumps(message), capture_output=True, text=True, timeout=35)
    require(result.returncode == 0, "A1 task, release, nonce or independent Gate A decision rejected")
    return json.loads(result.stdout)


def projection(job, nonce):
    return project_json({"job": job, "nonce": nonce})


def baseline(job, generation):
    t.check_signed_job_identity(job, generation)
    P["require_replaceable_metadata"](job["metadata"])
    status = job["status"]
    last = status["latestCreatedExecution"]
    require(status["executionCount"] == 34 and last["name"] == LATEST
            and last["completionStatus"] == "EXECUTION_FAILED", "Historical execution changed")
    check_identity(job["spec"]["template"]["spec"]["template"]["spec"], generation, v2=False)
    if generation == 52:
        require(t.checksum(job["spec"]) == BASE, "Generation 52 configuration drift")


def read_v2(request, generation):
    job = request("GET", V2)
    require(job["uid"] == P["UID"] and job["generation"] == str(generation)
            and job["observedGeneration"] == str(generation) and job["executionCount"] == 34
            and job["terminalCondition"]["state"] == "CONDITION_SUCCEEDED" and not job.get("reconciling")
            and job["latestCreatedExecution"]["name"].split("/")[-1] == LATEST,
            "A1 v2 job identity or history differs")
    check_identity(job["template"]["template"], generation, v2=True)
    return job


def activate(spec, v2, publication, gate, verify):
    require(type(gate) is dict and set(gate) == {"boundary", "gateAComment"}, "Expected the reviewed Gate A boundary")
    c = P["container"](spec)
    entries = {e["name"]: e for e in c["env"]}
    require(len(entries) == len(c["env"]) and c["image"] == publication["image"]
            and entries["PBOS_FORWARD_IMAGE_BUILD_RUN_ID"]["value"] == publication["runId"]
            and entries["PBOS_MISSION_EXECUTION_APPROVED"]["value"] == "false"
            and DIRECT not in entries and c["args"][-1] == "--recover-plan-ready", "Inert release differs")
    nonce = entries["PBOS_SUCCESSOR_OWNER_NONCE"]["value"]
    message = {"job": v2, "nonce": nonce, "release": publication["sourceCommit"], "gate": gate}
    verified = verify(message)
    # The issuer's projectActivation authorizes exactly these two differences.
    c["args"][-1] = "--forward-continuation"
    entries["PBOS_MISSION_EXECUTION_APPROVED"]["value"] = "true"
    return verified, message


def approval_text(sha, activation):
    if activation:
        return f"I approve the Gate A activation of MB03-MISSION-001 generation 53 for plan {sha}. No dispatch."
    return t.approval_comment(sha, 52, disabled=True)


def run(mode, core, reviewed, raw, publication, request, confirm, *, activation=False,
        project=projection, verify=project_json, pause=time.sleep):
    require(mode in ("plan", "apply") and bool(reviewed) == (mode == "apply"), "Invalid A1 mode")
    require(core == publication["sourceCommit"], "A1 requires the publication for this release")
    generation = 53 if activation else 52
    endpoint = P["ENDPOINT"]
    history = endpoint.rsplit("/jobs/", 1)[0] + "/executions/" + LATEST
    before = request("GET", endpoint)
    baseline(before, generation)
    require(t.checksum(request("GET", history)) == t.REHEARSAL_EXECUTION_SHA, "Historical execution drift")
    desired = copy.deepcopy(before["spec"])
    v2 = read_v2(request, generation)
    if activation:
        gate = parse(raw, 48000)
        planned, message = activate(desired, v2, publication, gate, verify)
        fields = {"gateAComment": gate["gateAComment"], "boundarySha256": planned["boundarySha256"]}
    else:
        fields = bindings(raw, publication)
        nonce = fields[0]["PBOS_SUCCESSOR_OWNER_NONCE"]
        desired["template"]["spec"] = configure(desired["template"]["spec"], publication["image"], fields, v2=False)
        v2["template"] = configure(v2["template"], publication["image"], fields, v2=True)
        planned = project(v2, nonce)
    plan = {"core": core, "publication": publication, "jobUid": P["UID"], "generation": generation,
            "resourceVersion": before["metadata"]["resourceVersion"], "executionCount": 34,
            "previous": t.checksum(before["spec"]), "latestExecution": LATEST, "history": t.REHEARSAL_EXECUTION_SHA,
            "bindings": fields, "inertTask": planned["inertTaskSha"], "inertTemplate": planned["inertJobTemplateSha"],
            "desired": t.checksum(P["effective_spec"](desired)), "missionExecutionDisabled": not activation}
    sha = t.checksum(plan)
    if mode == "apply":
        require(sha == reviewed, "A1 plan changed since review")
    manifest = {"apiVersion": "run.googleapis.com/v1", "kind": "Job", "metadata": {"name": JOB}, "spec": desired}

    sent = False

    def guarded(method, path, body=None):
        nonlocal sent
        require(method in ("GET", "PUT"), "Controller rollout has no execution authority")
        if method == "PUT":
            require(path == endpoint + "?dryRun=all" or (mode == "apply" and path == endpoint),
                    "Unexpected mutation")
            if path == endpoint:
                require(not sent, "Replacement already attempted. Reconcile only")
                confirm()
                current = request("GET", endpoint)
                baseline(current, generation)
                if activation:
                    latest = read_v2(request, generation)
                    require(verify({**message, "job": latest}) == planned, "Gate A or live projection drift")
                require(current["metadata"]["resourceVersion"] == plan["resourceVersion"] and
                        t.checksum(request("GET", history)) == plan["history"], "A1 baseline changed before apply")
                sent = True
        return request(method, path, body) if body is not None else request(method, path)

    P["apply_reviewed"]("--apply" if mode == "apply" else "--preview", guarded, pause, before,
                        manifest, P["effective_spec"](desired), baseline, generation, endpoint=endpoint)
    if mode == "plan":
        return {"plan": plan, "planSha256": sha, "missionAuthorized": False,
                "requiredApprovalComment": approval_text(sha, activation)}
    after = read_v2(request, generation + 1)
    if activation:
        hashes = verify({"readback": after})
        require(after["etag"] != planned["inertEtag"] and
                hashes == {k: planned[k] for k in ("armedTaskSha", "armedJobTemplateSha")} and
                t.checksum(request("GET", history)) == plan["history"], "A1 activation drift. Reconcile only")
        return {"status": "A1_REVIEWED_CONFIGURATION_VERIFIED", "planSha256": sha, "generation": 54,
                "executionCount": 34, "dispatchAuthorized": False, "boundarySha256": planned["boundarySha256"]}
    actual = project(after, nonce)
    require(all(actual[k] == planned[k] for k in
                ("inertTaskSha", "inertJobTemplateSha", "armedTaskSha", "armedJobTemplateSha"))
            and t.checksum(request("GET", history)) == plan["history"], "A1 post-write drift. Reconcile only")
    return {"status": "A1_DISABLED_CONFIGURATION_VERIFIED", "planSha256": sha, "generation": 53,
            "executionCount": 34, "projection": actual, "missionAuthorized": False}
