"""Prepare the one-shot rehearsal Job for review from local manifests and numbered references."""
import argparse
import copy
import json
from pathlib import Path

from rehearsal_gate import (EPHEMERAL_CREDENTIAL_ENV, JOB, REHEARSAL_CONTROLLER_MODE, cloud_run_env_secret_version,
                            cloud_run_secret_aliases, cloud_run_secret_version, controller_runtime_policy_sha, digest,
                            execution_credential_versions, literal_env, read_review_export, require_rehearsal_execution_mode,
                            require_broker_admin_reference, require_separate_rehearsal_secrets, reviewed_playbook_source,
                            storage_bindings, verify_isolated_storage)
from rehearsal_manifest import (ARGS, COMMAND, SECRET_ANNOTATION, SERVICE_ACCOUNT, indexed, job_template, numbered_secret,
                                read_readiness_job, require_distinct_secret_version, require_separate_operator_key,
                                reviewed_signed_args, secret_volume, signed_config_sha256, task_secret_names)
from rehearsal_readiness import reviewed_readiness_workload
from writer_handoff import HandoffError, require

PROVIDER_MOUNT = "/var/run/secrets/mb03/provider"
PROVIDER_FILE = "/var/lib/pbos-private/provider-private.pem"
# Dedicated fixture writer bot user ID from the reviewed App setup.
# https://github.com/sgwalton87/PBOS-CORE/issues/95#issuecomment-7426735129
REHEARSAL_WRITER_BOT_ID = 365019426


def prepare_execution_manifest(readiness, reviewed_sha, signed, inputs, *, reviewed_signed_sha, ack_drill=False):
    require(isinstance(inputs, dict) and set(inputs) == {"writerBotId", "writerSecret", "vercelSecret"},
            "Expected a writer bot ID and two numbered rehearsal credential references")
    require(type(ack_drill) is bool, "Expected an explicit rehearsal mode")
    bot = inputs["writerBotId"]
    require(type(bot) is int and bot == REHEARSAL_WRITER_BOT_ID,
            f"Expected the reviewed rehearsal writer GitHub bot user ID ({REHEARSAL_WRITER_BOT_ID})")
    require(set(readiness) == {"apiVersion", "kind", "metadata", "spec"}
            and set(readiness["metadata"]) <= {"name", "namespace", "labels"}
            and set(readiness["metadata"].get("labels", {})) <= {"cloud.googleapis.com/location"},
            "Expected a readiness manifest with only staging resource metadata")
    continuation = copy.deepcopy(readiness)
    task, container, _ = reviewed_readiness_workload(continuation, reviewed_sha)

    signed_task = job_template(signed, JOB)["template"]["spec"]
    signed_container, = signed_task["containers"]
    signed_policy = controller_runtime_policy_sha(signed["spec"]["template"].get("metadata"), signed_task)
    runtime_policy = controller_runtime_policy_sha(continuation["spec"]["template"].get("metadata"), task)
    require(reviewed_signed_args(signed_container["args"]), "Unexpected signed controller arguments for rehearsal")
    require(signed_task["serviceAccountName"] == task["serviceAccountName"] == SERVICE_ACCOUNT
            and signed_container["command"] == COMMAND
            and signed_container["image"] == container["image"] and signed_policy == runtime_policy,
            "Readiness and signed controller image, identity, or workload policy differ")
    config_sha = signed_config_sha256(signed)
    require(config_sha == reviewed_signed_sha, "Signed controller configuration changed since readiness review")
    verify_isolated_storage(storage_bindings(signed_task), storage_bindings(task))
    require(literal_env(signed_container, "PBOS_PLAYBOOK_SOURCE_SHA") == reviewed_playbook_source(container),
            "Readiness differs from the reviewed Playbook source")
    require_separate_operator_key(signed_container, literal_env(container, "PBOS_APPROVAL_PUBLIC_KEY_SHA256"))
    for key in ("PBOS_PROVIDER_PUBLIC_KEY_SHA256", "PBOS_PROVIDER_PUBLIC_KEY_FILE", "PBOS_PLAYBOOK_IMAGE",
                "PBOS_MODEL_ORIGIN", "PBOS_MODEL_ADMIN_ORIGIN"):
        require(literal_env(signed_container, key) == literal_env(container, key),
                f"Readiness differs from the signed controller pin {key}")

    signed_env = indexed(signed_container["env"], "name", "signed environment name")
    signed_aliases = cloud_run_secret_aliases(signed)
    aliases = cloud_run_secret_aliases(continuation)
    signed_names = task_secret_names(signed_task, signed_container)
    readiness_names = task_secret_names(task, container)
    env = indexed(container["env"], "name", "readiness environment name")
    env["PBOS_REHEARSAL_EXECUTION_APPROVED"]["value"] = "true"
    env["PBOS_REHEARSAL_WRITER_BOT_ID"] = {"name": "PBOS_REHEARSAL_WRITER_BOT_ID", "value": str(bot)}
    if ack_drill:
        env["PBOS_REHEARSAL_DRAFT_ACK_DRILL"] = {"name": "PBOS_REHEARSAL_DRAFT_ACK_DRILL", "value": "withhold-one-create-response"}
    require(literal_env(signed_container, "PBOS_PROVIDER_SIGNING_KEY_FILE") == PROVIDER_FILE,
            "Signed controller provider signing key path differs")
    for name in ("PBOS_PROVIDER_SIGNING_KEY_FILE", "PBOS_PROVIDER_ID", "PBOS_PROVIDER_AUTHORITY_ID"):
        env[name] = {"name": name, "value": literal_env(signed_container, name)}
    shared_secret_names = set()
    shared_credentials = {name: cloud_run_env_secret_version(signed_container, name, signed_aliases)
                          for name in ("PBOS_CHECKPOINT_KEY_BASE64", "PBOS_MODEL_ADMIN_CREDENTIAL")}
    for name in shared_credentials:
        env[name] = copy.deepcopy(signed_env[name])
        shared_secret_names.add(env[name]["valueFrom"]["secretKeyRef"]["name"])
    require_broker_admin_reference(signed_container,
        signed_env["PBOS_MODEL_ADMIN_CREDENTIAL"]["valueFrom"]["secretKeyRef"]["key"], signed_aliases)

    ephemeral_names = set()
    for name, field in zip(EPHEMERAL_CREDENTIAL_ENV, ("writerSecret", "vercelSecret")):
        ref = inputs[field]
        require(isinstance(ref, dict) and set(ref) == {"name", "version"}, "Expected a numbered rehearsal secret reference")
        secret = numbered_secret(ref["name"], ref["version"])
        require(secret not in readiness_names | ephemeral_names, "Rehearsal credentials must have separate secret names")
        require_distinct_secret_version(secret, ref["version"], aliases, signed_aliases, signed_names, name)
        ephemeral_names.add(secret)
        env[name] = {"name": name, "valueFrom": {"secretKeyRef": {"name": secret, "key": ref["version"]}}}

    provider_mount = indexed(signed_container["volumeMounts"], "mountPath", "signed mount path")[PROVIDER_MOUNT]
    require(set(provider_mount) <= {"name", "mountPath", "readOnly"} and provider_mount.get("readOnly", True) is True,
            "Signed provider signing key mount must be read-only and exact")
    provider_volume = indexed(signed_task["volumes"], "name", "signed volume")[provider_mount["name"]]
    provider_name, version = secret_volume(provider_volume, "private.pem")
    provider = cloud_run_secret_version(provider_name, version, signed_aliases, PROVIDER_MOUNT)
    require_separate_rehearsal_secrets((shared_credentials["PBOS_CHECKPOINT_KEY_BASE64"], provider),
                                      "checkpoint and provider credentials")
    require(provider_volume["name"] not in {v["name"] for v in task["volumes"]}, "Provider signing volume name collides")
    shared_secret_names.add(provider_name)
    for name in shared_secret_names:
        expected = signed_aliases.get(name)
        require(name not in aliases or aliases[name] == expected, "Readiness secret alias differs from the signed controller")
        if expected is not None:
            aliases[name] = expected
    if aliases:
        annotations = continuation["spec"]["template"].setdefault("metadata", {}).setdefault("annotations", {})
        annotations[SECRET_ANNOTATION] = ",".join(f"{name}:{resource}" for name, resource in sorted(aliases.items()))

    task["volumes"].append(copy.deepcopy(provider_volume))
    container["volumeMounts"].append(copy.deepcopy(provider_mount))
    container.update(env=list(env.values()), args=[*ARGS, REHEARSAL_CONTROLLER_MODE])
    attempt = literal_env(container, "PBOS_REHEARSAL_STORAGE_ID")
    require_rehearsal_execution_mode(container, attempt)
    return {"manifest": continuation, "verification": {
        "status": "REHEARSAL_EXECUTION_MANIFEST_PREPARED", "manifestSha256": digest(continuation),
        "readinessManifestSha256": reviewed_sha, "signedSpecSha256": digest(signed["spec"]), "signedConfigSha256": config_sha,
        "attemptNonce": attempt, "ackDrill": ack_drill, "writerBotId": bot,
        "credentialVersions": execution_credential_versions(continuation, container),
        "rehearsalExecutionAuthorized": False, "missionExecutionAuthorized": False,
    }}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--readiness-job", type=Path, required=True)
    parser.add_argument("--reviewed-readiness-sha", required=True)
    parser.add_argument("--reviewed-signed-config-sha", required=True, help="Signed controller configuration SHA-256 from the independent readiness review")
    parser.add_argument("--signed-job", type=Path, required=True)
    parser.add_argument("--inputs", type=Path, required=True,
                        help=f"JSON with writerBotId {REHEARSAL_WRITER_BOT_ID}, writerSecret, and vercelSecret. "
                             "Each secret has name and version.")
    parser.add_argument("--ack-drill", action="store_true")
    args = parser.parse_args()
    try:
        output = prepare_execution_manifest(read_readiness_job(args.readiness_job), args.reviewed_readiness_sha,
            read_review_export(args.signed_job), read_review_export(args.inputs), reviewed_signed_sha=args.reviewed_signed_config_sha,
            ack_drill=args.ack_drill)
        print(json.dumps(output, sort_keys=True))
    except HandoffError as error:
        parser.exit(1, f"Execution manifest held: {error}\n")
    except (AttributeError, KeyError, TypeError, ValueError, OSError):
        parser.exit(1, "Execution manifest held: missing or malformed local evidence\n")


if __name__ == "__main__":
    main()
