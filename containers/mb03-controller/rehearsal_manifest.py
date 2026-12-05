"""Render or check a local read-only rehearsal job against a reviewed candidate."""
import argparse
import copy
import hashlib
import json
import os
import re
import subprocess
import tempfile
from pathlib import Path

from rehearsal_gate import (ATTEMPT_ID, CLEAN_REHEARSAL_DATABASE, CONTROLLER_ENV_PINS, HASH, JOB, MISSION_NEON_BRANCH, NEON_BRANCH_ENV,
                            NEON_DATABASE_ENV, PROJECT, REGION, REHEARSAL_JOB, REHEARSAL_ROLE, STAGING_PROJECT_NUMBER,
                            controller_runtime_policy_sha, cloud_run_secret_aliases, cloud_run_secret_version, controller_storage_routes, digest, literal_env,
                            parse_evidence_json, public_key_fingerprint, read_evidence_export, read_review_export, rehearsal_neon_binding, reviewed_playbook_source, storage_bindings,
                            staging_secret_version, verify_isolated_storage, verify_write_routes)
from rehearsal_controller_rollout import approval_comment
from successor_handoff import DRILL_REFRESH_SCHEMA, REHEARSAL_WORKER_IMAGE, REFRESH_SCHEMA, h, reviewed_transition
from writer_handoff import HandoffError, require

COMMAND = ["/usr/local/bin/mb03-stage-secrets"]
ARGS = ["./node_modules/.bin/tsx", "pbos/tools/mb03-protected-playbook-codex.ts"]
SERVICE_ACCOUNT = f"{JOB}@{PROJECT}.iam.gserviceaccount.com"
STATE_MOUNTS = ("/var/lib/pbos-missions", "/var/lib/pbos-evidence")
OBSERVATION_MOUNT = "/var/lib/pbos-observation"
PPS_MOUNT = "/var/run/pbos-canon"
SHARED_SECRET_MOUNTS = {"/var/run/secrets/mb03/observation": "key", "/var/run/secrets/mb03/provider-public": "public.pem"}
SHARED_MOUNTS = (OBSERVATION_MOUNT, PPS_MOUNT, *SHARED_SECRET_MOUNTS)
OPERATOR_MOUNT = "/var/run/secrets/mb03/operator"
SECRET_ANNOTATION = "run.googleapis.com/secrets"
STAGING_SECRETS = f"projects/{STAGING_PROJECT_NUMBER}/secrets/"
OPERATOR_KEY_REVIEW_SCHEMA = "pbos.mb03.rehearsal-operator-key-review.v1"
MANIFEST_VERIFIED_STATUS = "REHEARSAL_READINESS_MANIFEST_VERIFIED"
MAX_OPERATOR_KEY_EVIDENCE_BYTES = 4096
MAX_STATE_BYTES = 32 * 1024 * 1024
REHEARSAL_PINS = {
    "PBOS_CODEX_BINARY_SHA256": "b76a027d6b210f9a8da7aaf321dd235c700f0ef7a794d4a5314b9af6c134f0f0",
    "PBOS_VERCEL_SANDBOX_TEAM_ID": "team_uEIqx3HHy04a9D2ePf3NwRdl",
    "PBOS_VERCEL_SANDBOX_PROJECT_ID": "prj_1zGe3VEqWFxaBgxRfKYPI9hafyg9",
    "PBOS_WORKER_ID": "vercel-pbos-canary-01", "PBOS_WORKER_MODEL": "gpt-4.1-mini",
    "PBOS_MODEL_ORIGIN": "https://mb03-model-ingress.playbookseriesinc.org",
    "PBOS_MODEL_ADMIN_ORIGIN": "https://mb03-model-admin.playbookseriesinc.org",
    "PBOS_MISSION_INPUT_FILE": "/var/lib/pbos-missions/mission.json",
    "PBOS_OBSERVATION_HOME": OBSERVATION_MOUNT, "PBOS_PPS_DIRECTORY": PPS_MOUNT,
    "PBOS_OBSERVATION_KEY_FILE": "/var/lib/pbos-private/observation-key",
    "PBOS_PROVIDER_PUBLIC_KEY_FILE": "/var/lib/pbos-private/provider-public.pem",
    "PBOS_APPROVAL_PUBLIC_KEY_FILE": "/var/lib/pbos-private/operator-public.pem",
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
    return numbered_secret(volume["secret"]["secretName"], item["key"]), item["key"]


def job_template(job, expected_name):
    meta = job["metadata"]
    require(job["apiVersion"] == "run.googleapis.com/v1" and job["kind"] == "Job" and meta["name"] == expected_name
            and meta.get("namespace", PROJECT) in (PROJECT, STAGING_PROJECT_NUMBER)
            and meta.get("labels", {}).get("cloud.googleapis.com/location", REGION) == REGION,
            "Expected the named Cloud Run v1 job in staging")
    return job["spec"]["template"]["spec"]


def read_readiness_job(path):
    """Read a bare Job or select the Job from the offline renderer's output."""
    document = read_review_export(path)
    require(isinstance(document, dict), "Expected a readiness Job or renderer output")
    if not document.keys() & {"manifest", "verification"}:
        return document
    require(set(document) == {"manifest", "verification"} and isinstance(document["manifest"], dict)
            and isinstance(document["verification"], dict), "Malformed rehearsal renderer output")
    job, verification = document["manifest"], document["verification"]
    require(verification.get("status") == MANIFEST_VERIFIED_STATUS
            and verification.get("job") == REHEARSAL_JOB
            and verification.get("manifestSha256") == digest(job)
            and verification.get("rehearsalExecutionAuthorized") is False
            and verification.get("missionExecutionAuthorized") is False,
            "Rehearsal renderer verification differs from its manifest or read-only scope")
    return job


def verify_state_seed(receipt, state_bytes, attempt, authority, expected_sha):
    namespace = f"mb03-rehearsal-{attempt}"
    require(isinstance(state_bytes, bytes) and 0 < len(state_bytes) <= MAX_STATE_BYTES and
            re.fullmatch(HASH, expected_sha) and hashlib.sha256(state_bytes).hexdigest() == expected_sha,
            "Rehearsal state seed SHA-256 differs from the proposed pin")
    require(receipt["status"] == "REHEARSAL_STATE_SEEDED" and receipt["namespace"] == namespace
            and receipt["authorityId"] == authority and receipt["stateSha256"] == expected_sha
            and receipt["rehearsalExecutionAuthorized"] is False and receipt["missionExecutionAuthorized"] is False,
            "Rehearsal state seed receipt differs from the proposed namespace, authority or digest")
    state = parse_evidence_json(state_bytes)
    require(state["disposableNamespace"] == namespace and state["disposableAuthorityId"] == authority,
            "Rehearsal state seed bytes differ from the proposed namespace or authority")


def inspect_seed_admission(state_bytes, attempt, authority, expected_sha):
    """Run the controller's read-only admission logic on the exact bytes under review."""
    root = Path(__file__).resolve().parents[2]
    require("CLOUD_RUN_JOB" not in os.environ, "Inspect the rehearsal seed outside Cloud Run jobs")
    try:
        with tempfile.NamedTemporaryFile(prefix="mb03-seed-inspection-") as snapshot:
            snapshot.write(state_bytes)
            snapshot.flush()
            result = subprocess.run(["node", "--import", "tsx", "pbos/tools/mb03-rehearsal-state.ts", "--inspect",
                                     attempt, authority, expected_sha, snapshot.name], cwd=root,
                                    env={"PATH": os.environ.get("PATH", os.defpath)}, capture_output=True, timeout=30)
    except (OSError, subprocess.SubprocessError):
        raise HandoffError("Offline rehearsal seed inspector is unavailable") from None
    if result.returncode:
        reason = result.stderr.decode(errors="replace").strip()
        diagnostic = reason if re.fullmatch(r"[A-Za-z .]{1,100}", reason) else "inspector failed or is unavailable"
        raise HandoffError("Rehearsal seed admission failed: " + diagnostic)
    report = parse_evidence_json(result.stdout)
    require(report == {"status": "REHEARSAL_SEED_ADMISSION_VERIFIED", "stateSha256": expected_sha,
                       "namespace": f"mb03-rehearsal-{attempt}", "authorityId": authority,
                       "queueHead": "MB03-MISSION-001"}, "Missing or mismatched rehearsal seed admission result")


def readiness_env(signed_container, *, attempt, authority, state_sha, operator, host, journal_bucket, db_ref, neon_binding):
    values = {name: literal_env(signed_container, name) for name in sorted(SHARED_ENV)}
    values.update({
        "PBOS_MISSION_EXECUTION_APPROVED": "false", "PBOS_REHEARSAL_EXECUTION_APPROVED": "false",
        "PBOS_REHEARSAL_STORAGE_ID": attempt, "PBOS_STATE_NAMESPACE": f"mb03-rehearsal-{attempt}",
        "PBOS_REHEARSAL_STATE_SHA256": state_sha, "PBOS_DISPOSABLE_AUTHORITY_ID": authority,
        "PBOS_APPROVAL_PUBLIC_KEY_SHA256": operator, "PBOS_EXPECTED_NEON_HOST": host,
        "PBOS_EXPECTED_NEON_ROLE": REHEARSAL_ROLE, "PBOS_DISPATCH_JOURNAL_BUCKET": journal_bucket,
    })
    if "neonBranch" in neon_binding:
        values[NEON_DATABASE_ENV] = CLEAN_REHEARSAL_DATABASE
        values[NEON_BRANCH_ENV] = neon_binding["neonBranch"]
    env = {name: {"name": name, "value": value} for name, value in values.items()}
    env["PBOS_DATABASE_URL"] = {"name": "PBOS_DATABASE_URL", "valueFrom": {"secretKeyRef": {
        "name": numbered_secret(db_ref["name"], db_ref["key"]), "key": db_ref["key"]}}}
    return env


def require_separate_operator_key(signed_container, operator):
    live = [literal_env(signed_container, name) for name in ("PBOS_APPROVAL_PUBLIC_KEY_SHA256", "PBOS_PROVIDER_PUBLIC_KEY_SHA256")]
    require(all(re.fullmatch(HASH, pin) for pin in live), "Signed job public-key fingerprints are incomplete")
    require(re.fullmatch(HASH, operator) and operator not in {
        *live,
        "44f5ac7bb1e41e9f979ca0733a3eae1b73bf4745151f1071c7dfda630da0e99a",
        "db04246cbc743ba2c75652de473ea3aba8e558f954826dd6e30d8bd0425bcff0",
    }, "Rehearsal readiness requires a separately reviewed operator public key")


def inspect_operator_key(signed, pem):
    task = job_template(signed, JOB)["template"]["spec"]
    container, = task["containers"]
    fingerprint = public_key_fingerprint(pem)
    require_separate_operator_key(container, fingerprint)
    return {"status": "REHEARSAL_OPERATOR_PUBLIC_KEY_INSPECTED", "operatorPublicKeySha256": fingerprint,
            "independentReviewRequired": True, "missionExecutionAuthorized": False}


def task_secret_names(task, container):
    names = {volume["secret"]["secretName"] for volume in task["volumes"] if "secret" in volume}
    names.update(entry["valueFrom"]["secretKeyRef"]["name"] for entry in container["env"] if "valueFrom" in entry)
    return names


def require_distinct_secret_version(name, version, aliases, signed_aliases, signed_names, label):
    resource = STAGING_SECRETS + name
    version_resource = cloud_run_secret_version(name, version, aliases, label)
    require(version_resource == f"{resource}/versions/{version}" and signed_aliases.get(name, resource) == resource,
            "Rehearsal secret names must identify their exact staging secrets without redirection")
    require(name not in signed_names and all(signed_aliases.get(ref, STAGING_SECRETS + ref) != resource for ref in signed_names),
            "Readiness must use separate database and operator secret references")
    return version_resource


def operator_key_review_record(resource, fingerprint):
    return {"schema": OPERATOR_KEY_REVIEW_SCHEMA, "operatorSecretVersion": resource,
            "operatorPublicKeySha256": fingerprint, "secretVersionState": "ENABLED",
            "independentReviewRequired": True, "rehearsalExecutionAuthorized": False, "missionExecutionAuthorized": False}


def preview_operator_key_review(signed, pem, metadata):
    """Pair local public PEM and provider version metadata for independent review."""
    require(isinstance(metadata, dict) and set(metadata) == {"name", "state"} and metadata["state"] == "ENABLED",
            "Expected metadata only for one enabled rehearsal public-key secret version")
    resource = staging_secret_version(metadata["name"])
    fingerprint = inspect_operator_key(signed, pem)["operatorPublicKeySha256"]
    task = job_template(signed, JOB)["template"]["spec"]
    container, = task["containers"]
    name, version = resource.removeprefix(STAGING_SECRETS).split("/versions/")
    require_distinct_secret_version(name, version, {}, cloud_run_secret_aliases(signed), task_secret_names(task, container),
                                    "rehearsal operator")
    review = operator_key_review_record(resource, fingerprint)
    return {"review": review, "reviewSha256": digest(review)}


def verify_operator_key_review(evidence, resource, fingerprint):
    packet, reviewed_sha = evidence
    require(isinstance(packet, dict) and set(packet) == {"review", "reviewSha256"}
            and isinstance(reviewed_sha, str) and re.fullmatch(HASH, reviewed_sha)
            and packet["reviewSha256"] == reviewed_sha and digest(packet["review"]) == reviewed_sha,
            "Operator key review differs from the independently reviewed SHA-256")
    require(digest(operator_key_review_record(resource, fingerprint)) == reviewed_sha,
            "Reviewed operator fingerprint or numbered secret version differs from the manifest")
    return {"operatorKeyReviewSha256": reviewed_sha, "operatorSecretVersion": resource, "operatorPublicKeySha256": fingerprint}


def signed_config_sha256(job):
    # Cloud Run also resolves aliases from job metadata, outside the hashed spec.
    spec = h.promotion["effective_spec"](job["spec"])
    aliases = cloud_run_secret_aliases(job)
    if aliases:
        return digest({"spec": spec, "secretAliases": aliases})
    return digest(spec)


def reviewed_signed_args(args):
    # The source template omits the mode. The deployed recovery job sets it explicitly.
    return args in (ARGS, [*ARGS, "--recover-plan-ready"])


def verify_rehearsal_job_manifest(signed, proposed, seed_receipt, seed_state, *, operator_key_review=None):
    """Validate a local manifest without accessing credentials or preparing an execution."""
    signed_template, rehearsal_template = job_template(signed, JOB), job_template(proposed, REHEARSAL_JOB)
    require(set(proposed) == {"apiVersion", "kind", "metadata", "spec"}
            and set(proposed["metadata"]) <= {"name", "namespace", "labels"}
            and set(proposed["metadata"].get("labels", {})) <= {"cloud.googleapis.com/location"},
            "Expected a review manifest with only staging resource metadata")
    production, rehearsal = (template["template"]["spec"] for template in (signed_template, rehearsal_template))
    controller_runtime_policy_sha(signed["spec"]["template"].get("metadata"), production)
    signed_container, = production["containers"]
    container, = rehearsal["containers"]
    require(type(rehearsal_template["taskCount"]) is int and rehearsal_template["taskCount"] == 1
            and type(rehearsal_template["parallelism"]) is int and rehearsal_template["parallelism"] == 1
            and type(rehearsal["maxRetries"]) is int and rehearsal["maxRetries"] == 0,
            "Rehearsal readiness requires one task, parallelism one, and zero retries")
    require(production["serviceAccountName"] == rehearsal["serviceAccountName"] == SERVICE_ACCOUNT
            and signed_container["command"] == container["command"] == COMMAND
            and reviewed_signed_args(signed_container["args"]) and container["args"] == [*ARGS, "--verify-rehearsal-bindings"],
            "Rehearsal readiness must use the signed controller identity and the read-only entrypoint")
    image = signed_container["image"]
    require(re.fullmatch(re.escape(h.CONTROLLER) + HASH, image) and image == container["image"]
            and literal_env(signed_container, "PBOS_PLAYBOOK_IMAGE") == REHEARSAL_WORKER_IMAGE,
            "Rehearsal readiness requires the reviewed controller and worker images")
    for name, pin in REHEARSAL_PINS.items():
        require(literal_env(signed_container, name) == pin, f"Rehearsal readiness runtime pin differs: {name}")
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
    require_separate_operator_key(signed_container, operator)
    endpoint = host.split(".")[0].removesuffix("-pooler")
    require(re.fullmatch(r"ep-[a-z0-9-]+\.(?:[a-z0-9-]+\.)*neon\.tech", host) and endpoint not in {
                production_host.split(".")[0].removesuffix("-pooler"), "ep-silent-lab-ar43qcr3"},
            "Rehearsal readiness requires a separate Neon endpoint")
    neon_binding = rehearsal_neon_binding(container)
    db_ref = env["PBOS_DATABASE_URL"]["valueFrom"]["secretKeyRef"]
    expected_env = readiness_env(signed_container, attempt=attempt, authority=authority, state_sha=state_sha,
        operator=operator, host=host, journal_bucket=literal_env(container, "PBOS_DISPATCH_JOURNAL_BUCKET"),
        db_ref=db_ref, neon_binding=neon_binding)
    require(env == expected_env, "Unexpected readiness environment, credentials or execution authorization")
    database_secret = db_ref["name"]

    mounts = indexed(container["volumeMounts"], "mountPath", "rehearsal mount path")
    signed_mounts = indexed(signed_container["volumeMounts"], "mountPath", "signed mount path")
    volumes = indexed(rehearsal["volumes"], "name", "rehearsal volume")
    signed_volumes = indexed(production["volumes"], "name", "signed volume")
    paths = {*STATE_MOUNTS, *SHARED_MOUNTS, OPERATOR_MOUNT}
    require(set(mounts) == paths and set(volumes) == {entry["name"] for entry in mounts.values()}
            and len(volumes) == len(mounts), "Unexpected or aliased readiness mount or volume")
    require(all(mounts[path] == signed_mounts[path] for path in (*SHARED_MOUNTS, OPERATOR_MOUNT)),
            "Shared readiness mounts differ from reviewed controller paths")
    signed_aliases = cloud_run_secret_aliases(signed)
    aliases = cloud_run_secret_aliases(proposed)
    require(all(signed_aliases.get(alias) == resource for alias, resource in aliases.items()),
            "Readiness contains an unreviewed Cloud Run secret alias")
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
            name, version = secret_volume(volume, SHARED_SECRET_MOUNTS[path])
            require(cloud_run_secret_version(name, version, aliases, path)
                    == cloud_run_secret_version(name, version, signed_aliases, path),
                    "Shared readiness secret differs from the signed candidate")
    operator_secret, operator_version = secret_volume(volumes[mounts[OPERATOR_MOUNT]["name"]], "public.pem")
    signed_names = task_secret_names(production, signed_container)
    require_distinct_secret_version(database_secret, db_ref["key"], aliases, signed_aliases, signed_names, "rehearsal Neon")
    operator_resource = require_distinct_secret_version(operator_secret, operator_version, aliases, signed_aliases, signed_names,
                                                       "rehearsal operator")
    require(database_secret != operator_secret, "Readiness must use separate database and operator secret references")
    key_review = verify_operator_key_review(operator_key_review, operator_resource, operator) if operator_key_review is not None else {}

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
    expected, actual = effective_spec(expected_spec), effective_spec(proposed["spec"])
    for spec in (expected, actual):
        spec["template"].get("metadata", {}).get("annotations", {}).pop(SECRET_ANNOTATION, None)
    require(digest(expected) == digest(actual),
            "Unexpected readiness workload, networking, or container settings")
    inspect_seed_admission(seed_state, attempt, authority, state_sha)
    return {"status": MANIFEST_VERIFIED_STATUS, "job": REHEARSAL_JOB, "attemptNonce": attempt,
            "controllerImage": image, "workerImage": REHEARSAL_WORKER_IMAGE, "bindings": observed_storage,
            "signedSpecSha256": digest(signed["spec"]), "signedConfigSha256": signed_config_sha256(signed),
            "manifestSha256": digest(proposed), "seedStateSha256": state_sha,
            **neon_binding, **key_review, "rehearsalExecutionAuthorized": False, "missionExecutionAuthorized": False}


def render_rehearsal_job_manifest(signed, seed_receipt, seed_state, inputs, *, operator_key_review=None):
    """Build and verify the dedicated readiness job from local public pins and numbered references."""
    require(isinstance(inputs, dict) and set(inputs) == {
        "neonHost", "neonBranch", "neonSecret", "operatorPublicKeySha256", "operatorSecret",
    }, "Expected only the rehearsal Neon and operator review inputs")
    for key in ("neonSecret", "operatorSecret"):
        ref = inputs[key]
        require(isinstance(ref, dict) and set(ref) == {"name", "version"},
                "Expected only a Secret Manager name and numbered version")
        numbered_secret(ref["name"], ref["version"])

    namespace = seed_receipt["namespace"]
    require(isinstance(namespace, str) and re.fullmatch(r"mb03-rehearsal-" + ATTEMPT_ID, namespace),
            "Expected a rehearsal UUID namespace in the state seed receipt")
    attempt = namespace.removeprefix("mb03-rehearsal-")
    authority, state_sha = seed_receipt["authorityId"], seed_receipt["stateSha256"]
    routes = controller_storage_routes(REHEARSAL_JOB, attempt)

    proposed = {"apiVersion": signed["apiVersion"], "kind": signed["kind"], "metadata": {
        "name": REHEARSAL_JOB, "namespace": STAGING_PROJECT_NUMBER,
        "labels": {"cloud.googleapis.com/location": REGION},
    }, "spec": copy.deepcopy(signed["spec"])}
    template = job_template(proposed, REHEARSAL_JOB)
    template.update(taskCount=1, parallelism=1)
    task = template["template"]["spec"]
    task["maxRetries"] = 0
    container, = task["containers"]
    db, operator = inputs["neonSecret"], inputs["operatorSecret"]
    env = readiness_env(container, attempt=attempt, authority=authority, state_sha=state_sha,
        operator=inputs["operatorPublicKeySha256"], host=inputs["neonHost"], journal_bucket=routes["journalBucket"],
        db_ref={"name": db["name"], "key": db["version"]}, neon_binding={"neonBranch": inputs["neonBranch"]})
    container.update(args=[*ARGS, "--verify-rehearsal-bindings"], env=list(env.values()))
    paths = {*STATE_MOUNTS, *SHARED_MOUNTS, OPERATOR_MOUNT}
    container["volumeMounts"] = [mount for mount in container["volumeMounts"] if mount["mountPath"] in paths]
    mounts = indexed(container["volumeMounts"], "mountPath", "rehearsal mount path")
    retained_volumes = {mount["name"] for mount in mounts.values()}
    task["volumes"] = [volume for volume in task["volumes"] if volume["name"] in retained_volumes]
    volumes = indexed(task["volumes"], "name", "rehearsal volume")
    for path, prefix in zip(STATE_MOUNTS, (routes["statePrefix"], routes["evidencePrefix"])):
        mount = mounts[path]
        mount.pop("readOnly", None)
        csi = volumes[mount["name"]]["csi"]
        csi["readOnly"] = True
        attrs = csi["volumeAttributes"]
        flags = [flag for flag in attrs["mountOptions"].split(",") if not flag.startswith("only-dir=")]
        attrs.update(bucketName=routes["bucket"], mountOptions=",".join([f"only-dir={prefix}", *flags]))
    volumes[mounts[OPERATOR_MOUNT]["name"]]["secret"] = {
        "secretName": operator["name"], "items": [{"key": operator["version"], "path": "public.pem"}],
    }
    signed_aliases = cloud_run_secret_aliases(signed)
    shared_names = {volumes[mounts[path]["name"]]["secret"]["secretName"] for path in SHARED_SECRET_MOUNTS}
    shared_aliases = [f"{name}:{signed_aliases[name]}" for name in sorted(shared_names & signed_aliases.keys())]
    properties = proposed["spec"]["template"]
    if shared_aliases:
        properties.setdefault("metadata", {}).setdefault("annotations", {})[SECRET_ANNOTATION] = ",".join(shared_aliases)
    else:
        properties.get("metadata", {}).get("annotations", {}).pop(SECRET_ANNOTATION, None)
    report = verify_rehearsal_job_manifest(signed, proposed, seed_receipt, seed_state, operator_key_review=operator_key_review)
    return {"manifest": proposed, "verification": report}


def transition_candidate(preview, reviewed_sha, before, execution, index_bytes):
    require(isinstance(preview, dict), "Expected a reviewed transition preview")
    preview_fields = {"status", "plan", "planSha256", "missionAuthorized"}
    protected_fields = preview_fields | {"controllerAmd64Image", "requiredApprovalComment"}
    fields = set(preview)
    require(fields == preview_fields or fields == protected_fields, "Unexpected transition preview fields")
    bare_preview = {key: preview[key] for key in preview_fields}
    candidate_spec, amd64_image = reviewed_transition(bare_preview, reviewed_sha, before, execution, index_bytes)
    if fields == protected_fields:
        require(bare_preview["plan"]["schema"] in (REFRESH_SCHEMA, DRILL_REFRESH_SCHEMA)
                and preview["controllerAmd64Image"] == amd64_image
                and preview["requiredApprovalComment"] == approval_comment(reviewed_sha, bare_preview["plan"]["generation"]),
                "Protected transition summary differs from the verified image or approval comment")
    return {**before, "spec": candidate_spec}, {"planSha256": reviewed_sha, "controllerAmd64Image": amd64_image}


def verify_manifest_for_transition(proposed, seed_receipt, seed_state, preview, reviewed_sha, before, execution, index_bytes):
    candidate, transition = transition_candidate(preview, reviewed_sha, before, execution, index_bytes)
    return {**verify_rehearsal_job_manifest(candidate, proposed, seed_receipt, seed_state), **transition}


def main():
    parser = argparse.ArgumentParser(description="Render or verify a local read-only rehearsal job manifest",
        epilog="Render input fields are neonHost, neonBranch, neonSecret, operatorPublicKeySha256 and operatorSecret. "
               "Each secret reference contains name and version as strings.")
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--signed-job", type=Path, help="Reviewed signed candidate job JSON")
    source.add_argument("--transition-plan", type=Path, help="Offline signed-job transition preview JSON")
    parser.add_argument("--reviewed-plan-sha", help="Independently reviewed transition plan SHA-256")
    parser.add_argument("--before-job", type=Path, help="Signed job export used for the transition preview")
    parser.add_argument("--latest-execution", type=Path, help="Latest signed execution export used for the transition preview")
    parser.add_argument("--controller-index", type=Path, help="Published candidate controller OCI index bytes")
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--rehearsal-job", type=Path, help="Verify a readiness Job JSON or the complete renderer output")
    mode.add_argument("--render-inputs", type=Path, help="Render from local Neon/operator pins and numbered secret references")
    mode.add_argument("--inspect-operator-public-key", type=Path, help="Inspect one local public PEM against the exported signed job before requesting independent review")
    parser.add_argument("--operator-key-version-metadata", type=Path, help="Metadata-only JSON with name and state for the numbered operator public-key version")
    parser.add_argument("--operator-key-review", type=Path, help="Local numbered operator public-key review JSON")
    parser.add_argument("--reviewed-operator-key-review-sha", help="Independently reviewed operator public-key record SHA-256")
    parser.add_argument("--state-seed-receipt", type=Path, help="Local offline state-seed receipt JSON")
    parser.add_argument("--state-seed", type=Path, help="Exact local rehearsal Genesis state bytes")
    args = parser.parse_args()
    transition_context = (args.reviewed_plan_sha, args.before_job, args.latest_execution, args.controller_index)
    if args.transition_plan and not all(transition_context):
        parser.error("--transition-plan requires --reviewed-plan-sha, --before-job, --latest-execution, and --controller-index")
    if args.signed_job and any(value is not None for value in transition_context):
        parser.error("Transition evidence requires --transition-plan")
    if (args.operator_key_review is None) != (args.reviewed_operator_key_review_sha is None):
        parser.error("--operator-key-review and --reviewed-operator-key-review-sha must be supplied together")
    if args.operator_key_version_metadata and not args.inspect_operator_public_key:
        parser.error("--operator-key-version-metadata requires --inspect-operator-public-key")
    try:
        if args.inspect_operator_public_key:
            if not args.signed_job or args.state_seed or args.state_seed_receipt or args.operator_key_review:
                parser.error("Public-key inspection requires --signed-job and accepts only optional version metadata")
            signed = read_review_export(args.signed_job)
            pem = read_evidence_export(args.inspect_operator_public_key, MAX_OPERATOR_KEY_EVIDENCE_BYTES)
            if args.operator_key_version_metadata:
                metadata = parse_evidence_json(read_evidence_export(args.operator_key_version_metadata, MAX_OPERATOR_KEY_EVIDENCE_BYTES))
                report = preview_operator_key_review(signed, pem, metadata)
            else:
                report = inspect_operator_key(signed, pem)
            print(json.dumps(report))
            return
        if not args.state_seed or not args.state_seed_receipt:
            parser.error("Manifest rendering and verification require --state-seed-receipt and --state-seed")
        seed_receipt = read_review_export(args.state_seed_receipt)
        seed_state = read_evidence_export(args.state_seed, MAX_STATE_BYTES)
        operator_key_review = None
        if args.operator_key_review:
            packet = parse_evidence_json(read_evidence_export(args.operator_key_review, MAX_OPERATOR_KEY_EVIDENCE_BYTES))
            operator_key_review = (packet, args.reviewed_operator_key_review_sha)
        transition = {}
        if args.transition_plan:
            candidate, transition = transition_candidate(read_review_export(args.transition_plan),
                args.reviewed_plan_sha, read_review_export(args.before_job), read_review_export(args.latest_execution),
                read_evidence_export(args.controller_index, 1024 * 1024))
        else:
            candidate = read_review_export(args.signed_job)
        if args.render_inputs:
            output = render_rehearsal_job_manifest(candidate, seed_receipt, seed_state, read_review_export(args.render_inputs),
                                                   operator_key_review=operator_key_review)
            output["verification"].update(transition)
        else:
            report = verify_rehearsal_job_manifest(candidate, read_readiness_job(args.rehearsal_job), seed_receipt, seed_state,
                                                    operator_key_review=operator_key_review)
            output = {**report, **transition}
        print(json.dumps(output, sort_keys=True))
    except HandoffError as error:
        parser.exit(1, f"Manifest verification held: {error}\n")
    except (KeyError, TypeError, ValueError, OSError, AttributeError, subprocess.SubprocessError):
        parser.exit(1, "Manifest verification held: missing or malformed local evidence\n")


if __name__ == "__main__":
    main()
