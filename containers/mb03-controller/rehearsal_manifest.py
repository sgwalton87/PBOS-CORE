"""Check a proposed read-only rehearsal job against a reviewed signed job export."""
import argparse
import copy
import hashlib
import json
import re
import subprocess
from pathlib import Path

from rehearsal_gate import (ATTEMPT_ID, CLEAN_REHEARSAL_DATABASE, CONTROLLER_ENV_PINS, HASH, JOB, MISSION_NEON_BRANCH, NEON_BRANCH_ENV,
                            NEON_DATABASE_ENV, PROJECT, REGION, REHEARSAL_JOB, REHEARSAL_ROLE, digest, literal_env,
                            read_evidence_export, read_review_export, rehearsal_neon_binding, reviewed_playbook_source,
                            storage_bindings, verify_isolated_storage, verify_write_routes)
from successor_handoff import REHEARSAL_WORKER_IMAGE, h, reviewed_transition
from writer_handoff import HandoffError, require

COMMAND = ["/usr/local/bin/mb03-stage-secrets"]
ARGS = ["./node_modules/.bin/tsx", "pbos/tools/mb03-protected-playbook-codex.ts"]
SERVICE_ACCOUNT = f"{JOB}@{PROJECT}.iam.gserviceaccount.com"
STATE_MOUNTS = ("/var/lib/pbos-missions", "/var/lib/pbos-evidence")
OBSERVATION_MOUNT = "/var/lib/pbos-observation"
PPS_MOUNT = "/var/run/pbos-canon"
SHARED_MOUNTS = (OBSERVATION_MOUNT, PPS_MOUNT, "/var/run/secrets/mb03/observation", "/var/run/secrets/mb03/provider-public")
OPERATOR_MOUNT = "/var/run/secrets/mb03/operator"
MAX_STATE_BYTES = 32 * 1024 * 1024
REHEARSAL_PINS = {
    "PBOS_CODEX_BINARY_SHA256": "b76a027d6b210f9a8da7aaf321dd235c700f0ef7a794d4a5314b9af6c134f0f0",
    "PBOS_VERCEL_SANDBOX_TEAM_ID": "team_uEIqx3HHy04a9D2ePf3NwRdl",
    "PBOS_VERCEL_SANDBOX_PROJECT_ID": "prj_1zGe3VEqWFxaBgxRfKYPI9hafyg9",
    "PBOS_WORKER_ID": "vercel-pbos-canary-01", "PBOS_WORKER_MODEL": "gpt-4.1-mini",
    "PBOS_MODEL_ORIGIN": "https://mb03-model-ingress.playbookseriesinc.org",
    "PBOS_MODEL_ADMIN_ORIGIN": "https://mb03-model-admin.playbookseriesinc.org",
    "PBOS_MISSION_INPUT_FILE": "/var/lib/pbos-missions/mission.json",
    "PBOS_DISPOSABLE_STATE_FILE": "/var/lib/pbos-missions/genesis-state.json",
    "PBOS_EVIDENCE_DIRECTORY": "/var/lib/pbos-evidence", "PBOS_EXPECTED_RUNTIME_SERVICE_ACCOUNT": SERVICE_ACCOUNT,
}
SHARED_ENV = set(CONTROLLER_ENV_PINS.values()) | {
    "PBOS_MISSION_INPUT_FILE", "PBOS_WORKER_ID", "PBOS_MODEL_ADMIN_ORIGIN", "PBOS_EVIDENCE_DIRECTORY",
    "PBOS_DISPOSABLE_STATE_FILE", "PBOS_OBSERVATION_HOME", "PBOS_OBSERVATION_KEY_FILE",
    "PBOS_EXPECTED_STATE_SET_SHA256", "PBOS_PPS_DIRECTORY", "PBOS_PPS_MANIFEST_SHA256",
    "PBOS_APPROVAL_PUBLIC_KEY_FILE", "PBOS_PROVIDER_PUBLIC_KEY_FILE", "PBOS_PROVIDER_PUBLIC_KEY_SHA256",
    "PBOS_PLAYBOOK_SOURCE_SHA", "PBOS_EXPECTED_RUNTIME_SERVICE_ACCOUNT",
}


def indexed(entries, key, description):
    result = {entry[key]: entry for entry in entries}
    require(len(result) == len(entries), f"Duplicate {description}")
    return result


def numbered_secret(name, version):
    require(isinstance(name, str) and re.fullmatch(r"[a-zA-Z0-9_-]{1,255}", name)
            and isinstance(version, str) and re.fullmatch(r"[1-9][0-9]{0,18}", version),
            "Expected a Secret Manager name and numbered version")
    return name


def secret_volume(volume, path):
    require(set(volume) == {"name", "secret"} and set(volume["secret"]) == {"secretName", "items"},
            "Expected exactly one secret volume reference")
    item, = volume["secret"]["items"]
    require(set(item) == {"key", "path"} and item["path"] == path, "Unexpected secret volume file")
    return numbered_secret(volume["secret"]["secretName"], item["key"])


def job_template(job, expected_name):
    meta = job["metadata"]
    require(job["apiVersion"] == "run.googleapis.com/v1" and job["kind"] == "Job" and meta["name"] == expected_name
            and meta.get("namespace", PROJECT) in (PROJECT, "211508256780")
            and meta.get("labels", {}).get("cloud.googleapis.com/location", REGION) == REGION,
            "Expected the named Cloud Run v1 job in staging")
    return job["spec"]["template"]["spec"]


def verify_state_seed(receipt, state_bytes, attempt, authority, expected_sha):
    namespace = f"mb03-rehearsal-{attempt}"
    require(isinstance(state_bytes, bytes) and 0 < len(state_bytes) <= MAX_STATE_BYTES and
            re.fullmatch(HASH, expected_sha) and hashlib.sha256(state_bytes).hexdigest() == expected_sha,
            "Rehearsal state seed SHA-256 differs from the proposed pin")
    require(receipt["status"] == "REHEARSAL_STATE_SEEDED" and receipt["namespace"] == namespace
            and receipt["authorityId"] == authority and receipt["stateSha256"] == expected_sha
            and receipt["rehearsalExecutionAuthorized"] is False and receipt["missionExecutionAuthorized"] is False,
            "Rehearsal state seed receipt differs from the proposed namespace, authority or digest")
    state = json.loads(state_bytes)
    require(state["disposableNamespace"] == namespace and state["disposableAuthorityId"] == authority,
            "Rehearsal state seed bytes differ from the proposed namespace or authority")


def verify_rehearsal_job_manifest(signed, proposed, seed_receipt, seed_state):
    """Validate a local manifest without accessing credentials or preparing an execution."""
    signed_template, rehearsal_template = job_template(signed, JOB), job_template(proposed, REHEARSAL_JOB)
    require(set(proposed) == {"apiVersion", "kind", "metadata", "spec"}
            and set(proposed["metadata"]) <= {"name", "namespace", "labels"}
            and set(proposed["metadata"].get("labels", {})) <= {"cloud.googleapis.com/location"},
            "Expected a review manifest with only staging resource metadata")
    production, rehearsal = (template["template"]["spec"] for template in (signed_template, rehearsal_template))
    signed_container, = production["containers"]
    container, = rehearsal["containers"]
    require(type(rehearsal_template["taskCount"]) is int and rehearsal_template["taskCount"] == 1
            and type(rehearsal_template["parallelism"]) is int and rehearsal_template["parallelism"] == 1
            and type(rehearsal["maxRetries"]) is int and rehearsal["maxRetries"] == 0,
            "Rehearsal readiness requires one task, parallelism one, and zero retries")
    require(production["serviceAccountName"] == rehearsal["serviceAccountName"] == SERVICE_ACCOUNT
            and signed_container["command"] == container["command"] == COMMAND
            and signed_container["args"][:2] == ARGS and container["args"] == [*ARGS, "--verify-rehearsal-bindings"],
            "Rehearsal readiness must use the signed controller identity and the read-only entrypoint")
    image = signed_container["image"]
    require(re.fullmatch(re.escape(h.CONTROLLER) + HASH, image) and image == container["image"]
            and literal_env(signed_container, "PBOS_PLAYBOOK_IMAGE") == REHEARSAL_WORKER_IMAGE
            and all(literal_env(signed_container, name) == pin for name, pin in REHEARSAL_PINS.items()),
            "Rehearsal readiness requires the reviewed controller, worker and runtime pins")
    reviewed_playbook_source(signed_container)

    env = indexed(container["env"], "name", "rehearsal environment name")
    signed_env = indexed(signed_container["env"], "name", "signed environment name")
    require(not signed_env.keys() & {NEON_DATABASE_ENV, NEON_BRANCH_ENV},
            "Rehearsal Neon database pins cannot appear on the signed job")
    attempt = literal_env(container, "PBOS_REHEARSAL_STORAGE_ID")
    authority = literal_env(container, "PBOS_DISPOSABLE_AUTHORITY_ID")
    state_sha = literal_env(container, "PBOS_REHEARSAL_STATE_SHA256")
    operator = literal_env(container, "PBOS_APPROVAL_PUBLIC_KEY_SHA256")
    host = literal_env(container, "PBOS_EXPECTED_NEON_HOST")
    production_host = literal_env(signed_container, "PBOS_EXPECTED_NEON_HOST")
    require(re.fullmatch(ATTEMPT_ID, attempt) and re.fullmatch(ATTEMPT_ID, authority)
            and authority != literal_env(signed_container, "PBOS_DISPOSABLE_AUTHORITY_ID"),
            "Rehearsal readiness requires its own UUID and disposable authority")
    verify_state_seed(seed_receipt, seed_state, attempt, authority, state_sha)
    require(re.fullmatch(HASH, operator) and operator not in {
        literal_env(signed_container, "PBOS_APPROVAL_PUBLIC_KEY_SHA256"),
        literal_env(signed_container, "PBOS_PROVIDER_PUBLIC_KEY_SHA256"),
        "44f5ac7bb1e41e9f979ca0733a3eae1b73bf4745151f1071c7dfda630da0e99a",
        "db04246cbc743ba2c75652de473ea3aba8e558f954826dd6e30d8bd0425bcff0",
    }, "Rehearsal readiness requires a separately reviewed operator public key")
    endpoint = host.split(".")[0].removesuffix("-pooler")
    require(re.fullmatch(r"ep-[a-z0-9-]+\.(?:[a-z0-9-]+\.)*neon\.tech", host) and endpoint not in {
                production_host.split(".")[0].removesuffix("-pooler"), "ep-silent-lab-ar43qcr3"},
            "Rehearsal readiness requires a separate Neon endpoint")
    neon_binding = rehearsal_neon_binding(container)

    expected_env = {name: {"name": name, "value": literal_env(signed_container, name)} for name in SHARED_ENV}
    expected_env.update({name: {"name": name, "value": value} for name, value in {
        "PBOS_MISSION_EXECUTION_APPROVED": "false", "PBOS_REHEARSAL_EXECUTION_APPROVED": "false",
        "PBOS_REHEARSAL_STORAGE_ID": attempt, "PBOS_STATE_NAMESPACE": f"mb03-rehearsal-{attempt}",
        "PBOS_REHEARSAL_STATE_SHA256": state_sha,
        "PBOS_DISPOSABLE_AUTHORITY_ID": authority, "PBOS_APPROVAL_PUBLIC_KEY_SHA256": operator,
        "PBOS_EXPECTED_NEON_HOST": host, "PBOS_EXPECTED_NEON_ROLE": REHEARSAL_ROLE,
        "PBOS_DISPATCH_JOURNAL_BUCKET": literal_env(container, "PBOS_DISPATCH_JOURNAL_BUCKET"),
    }.items()})
    if "neonBranch" in neon_binding:
        expected_env[NEON_DATABASE_ENV] = {"name": NEON_DATABASE_ENV, "value": CLEAN_REHEARSAL_DATABASE}
        expected_env[NEON_BRANCH_ENV] = {"name": NEON_BRANCH_ENV, "value": neon_binding["neonBranch"]}
    db_ref = env["PBOS_DATABASE_URL"]["valueFrom"]["secretKeyRef"]
    database_secret = numbered_secret(db_ref["name"], db_ref["key"])
    expected_env["PBOS_DATABASE_URL"] = {"name": "PBOS_DATABASE_URL", "valueFrom": {
        "secretKeyRef": {"name": database_secret, "key": db_ref["key"]}}}
    require(env == expected_env, "Unexpected readiness environment, credentials or execution authorization")

    mounts = indexed(container["volumeMounts"], "mountPath", "rehearsal mount path")
    signed_mounts = indexed(signed_container["volumeMounts"], "mountPath", "signed mount path")
    volumes = indexed(rehearsal["volumes"], "name", "rehearsal volume")
    signed_volumes = indexed(production["volumes"], "name", "signed volume")
    paths = {*STATE_MOUNTS, *SHARED_MOUNTS, OPERATOR_MOUNT}
    require(set(mounts) == paths and set(volumes) == {entry["name"] for entry in mounts.values()}
            and len(volumes) == len(mounts), "Unexpected or aliased readiness mount or volume")
    require(all(mounts[path] == signed_mounts[path] for path in (*SHARED_MOUNTS, OPERATOR_MOUNT)),
            "Shared readiness mounts differ from reviewed controller paths")
    snapshot_pin = literal_env(container, "PBOS_EXPECTED_STATE_SET_SHA256")
    require(re.fullmatch(HASH, snapshot_pin), "Rehearsal readiness requires a sealed canonical snapshot pin")
    canonical_mounts = {
        OBSERVATION_MOUNT: ("pbos-genesis-staging-mb03-observation-state", f"mb03-admission/{snapshot_pin}"),
        PPS_MOUNT: ("pbos-genesis-staging-mb03-pps", "PPS"),
    }
    for path in SHARED_MOUNTS:
        volume = volumes[mounts[path]["name"]]
        require(volume == signed_volumes[volume["name"]], "Shared readiness volume differs from the signed candidate")
        if path in canonical_mounts:
            bucket, prefix = canonical_mounts[path]
            csi = volume.get("csi", {})
            attrs = csi.get("volumeAttributes", {})
            options = attrs.get("mountOptions", "").split(",")
            require(csi.get("driver") == "gcsfuse.run.googleapis.com" and csi.get("readOnly") is True
                    and attrs.get("bucketName") == bucket
                    and [option for option in options if option.startswith("only-dir=")] == [f"only-dir={prefix}"],
                    "Expected the read-only sealed canonical and PPS storage routes")
        else:
            secret_volume(volume, "key" if path.endswith("/observation") else "public.pem")
    operator_secret = secret_volume(volumes[mounts[OPERATOR_MOUNT]["name"]], "public.pem")
    signed_secrets = {v["secret"]["secretName"] for v in signed_volumes.values() if "secret" in v}
    signed_secrets.update(e["valueFrom"]["secretKeyRef"]["name"] for e in signed_env.values() if "valueFrom" in e)
    require(database_secret != operator_secret and not signed_secrets.intersection((database_secret, operator_secret)),
            "Readiness must use separate database and operator secret references")

    planned_storage, observed_storage = storage_bindings(production), storage_bindings(rehearsal)
    verify_isolated_storage(planned_storage, observed_storage)
    verify_write_routes(JOB, production, planned_storage)
    verify_write_routes(REHEARSAL_JOB, rehearsal, observed_storage)
    for path in STATE_MOUNTS:
        require(mounts[path].get("readOnly", True) is True
                and {k: v for k, v in mounts[path].items() if k != "readOnly"}
                == {k: v for k, v in signed_mounts[path].items() if k != "readOnly"},
                "Fixture mounts differ from the reviewed controller paths")
        volume = volumes[mounts[path]["name"]]
        csi = volume["csi"]
        attributes = csi["volumeAttributes"]
        original = signed_volumes[volume["name"]]["csi"]["volumeAttributes"]
        require(set(volume) == {"name", "csi"} and set(csi) == {"driver", "readOnly", "volumeAttributes"}
                and csi["readOnly"] is True and set(attributes) == {"bucketName", "mountOptions"}
                and sorted(o for o in attributes["mountOptions"].split(",") if not o.startswith("only-dir="))
                == sorted(o for o in original["mountOptions"].split(",") if not o.startswith("only-dir=")),
                "Fixture mounts must be read-only with the reviewed file ownership and modes")

    # Copy exactly the verified readiness substitutions and compare every other workload setting.
    expected_spec = copy.deepcopy(signed["spec"])
    expected_template = expected_spec["template"]["spec"]
    expected_template.update(taskCount=1, parallelism=1)
    expected_task = expected_template["template"]["spec"]
    expected_task["volumes"] = rehearsal["volumes"]
    expected_task["containers"][0].update(args=container["args"], env=container["env"], volumeMounts=container["volumeMounts"])
    effective_spec = h.promotion["effective_spec"]
    require(digest(effective_spec(expected_spec)) == digest(effective_spec(proposed["spec"])),
            "Unexpected readiness workload, networking, or container settings")
    return {"status": "REHEARSAL_READINESS_MANIFEST_VERIFIED", "job": REHEARSAL_JOB, "attemptNonce": attempt,
            "controllerImage": image, "workerImage": REHEARSAL_WORKER_IMAGE, "bindings": observed_storage,
            "signedSpecSha256": digest(signed["spec"]), "manifestSha256": digest(proposed), "seedStateSha256": state_sha,
            **neon_binding, "rehearsalExecutionAuthorized": False, "missionExecutionAuthorized": False}


def verify_manifest_for_transition(proposed, seed_receipt, seed_state, preview, reviewed_sha, before, execution, index_bytes):
    candidate_spec, amd64_image = reviewed_transition(preview, reviewed_sha, before, execution, index_bytes)
    signed_candidate = {**before, "spec": candidate_spec}
    report = verify_rehearsal_job_manifest(signed_candidate, proposed, seed_receipt, seed_state)
    return {**report, "planSha256": reviewed_sha, "controllerAmd64Image": amd64_image}


def main():
    parser = argparse.ArgumentParser(description="Verify a local read-only rehearsal job manifest")
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--signed-job", type=Path, help="Reviewed signed candidate job JSON")
    source.add_argument("--transition-plan", type=Path, help="Offline signed-job transition preview JSON")
    parser.add_argument("--reviewed-plan-sha", help="Independently reviewed transition plan SHA-256")
    parser.add_argument("--before-job", type=Path, help="Signed job export used for the transition preview")
    parser.add_argument("--latest-execution", type=Path, help="Latest signed execution export used for the transition preview")
    parser.add_argument("--controller-index", type=Path, help="Published candidate controller OCI index bytes")
    parser.add_argument("--rehearsal-job", type=Path, required=True, help="Proposed readiness-only job JSON")
    parser.add_argument("--state-seed-receipt", type=Path, required=True, help="Local offline state-seed receipt JSON")
    parser.add_argument("--state-seed", type=Path, required=True, help="Exact local rehearsal Genesis state bytes")
    args = parser.parse_args()
    transition_context = (args.reviewed_plan_sha, args.before_job, args.latest_execution, args.controller_index)
    if args.transition_plan and not all(transition_context):
        parser.error("--transition-plan requires --reviewed-plan-sha, --before-job, --latest-execution, and --controller-index")
    if args.signed_job and any(value is not None for value in transition_context):
        parser.error("Transition evidence requires --transition-plan")
    try:
        proposed = read_review_export(args.rehearsal_job)
        seed_receipt = read_review_export(args.state_seed_receipt)
        seed_state = read_evidence_export(args.state_seed, MAX_STATE_BYTES)
        if args.transition_plan:
            report = verify_manifest_for_transition(proposed, seed_receipt, seed_state, read_review_export(args.transition_plan),
                args.reviewed_plan_sha, read_review_export(args.before_job), read_review_export(args.latest_execution),
                read_evidence_export(args.controller_index, 1024 * 1024))
        else:
            report = verify_rehearsal_job_manifest(read_review_export(args.signed_job), proposed, seed_receipt, seed_state)
        print(json.dumps(report, sort_keys=True))
    except HandoffError as error:
        parser.exit(1, f"Manifest verification held: {error}\n")
    except (KeyError, TypeError, ValueError, OSError, AttributeError, subprocess.SubprocessError):
        parser.exit(1, "Manifest verification held: missing or malformed local evidence\n")


if __name__ == "__main__":
    main()
