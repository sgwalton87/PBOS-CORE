"""Prepare the one-shot rehearsal Job for review from local manifests and numbered references."""
import argparse
import copy
import json
import re
from pathlib import Path

from rehearsal_gate import (EPHEMERAL_CREDENTIAL_ENV, HASH, JOB, REHEARSAL_CONTROLLER_MODE, REHEARSAL_WRITER_BOT_ID,
                            cloud_run_env_secret_version, cloud_run_secret_aliases, cloud_run_secret_version,
                            controller_runtime_policy_sha, digest, execution_credential_versions, literal_env,
                            read_evidence_export, read_review_export, require_broker_admin_reference,
                            require_rehearsal_execution_mode, require_separate_rehearsal_secrets, reviewed_playbook_source,
                            storage_bindings, verify_isolated_storage)
from rehearsal_manifest import (ARGS, COMMAND, SECRET_ANNOTATION, SERVICE_ACCOUNT, indexed, job_template, numbered_secret,
                                read_readiness_job, require_distinct_secret_version, require_separate_operator_key,
                                reviewed_signed_args, secret_volume, signed_config_sha256, task_secret_names)
from rehearsal_readiness import (require_reviewable_job_metadata, reviewed_readiness_workload, update_baseline,
                                 verify_readiness_execution)
from writer_handoff import HandoffError, require

PROVIDER_MOUNT = "/var/run/secrets/mb03/provider"
PROVIDER_FILE = "/var/lib/pbos-private/provider-private.pem"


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


def prepare_execution_replacement(readiness, reviewed_readiness_sha, signed, inputs, *, reviewed_signed_sha,
                                  ack_drill=False, reviewed_manifest_sha, before_job, execution, logs, controller_index,
                                  acceptance):
    """Bind a reproduced executable render to the current job and the accepted bindings run."""
    output = prepare_execution_manifest(readiness, reviewed_readiness_sha, signed, inputs,
                                        reviewed_signed_sha=reviewed_signed_sha, ack_drill=ack_drill)
    manifest, render = output["manifest"], output["verification"]
    require(isinstance(reviewed_manifest_sha, str) and re.fullmatch(HASH, reviewed_manifest_sha)
            and render["manifestSha256"] == reviewed_manifest_sha,
            "Executable rehearsal candidate differs from the independently reviewed manifest")
    baseline = update_baseline(before_job)
    require_reviewable_job_metadata(before_job["metadata"], readiness)
    bindings = verify_readiness_execution(readiness, reviewed_readiness_sha, before_job, execution, logs, controller_index)
    expected = {"jobUid": baseline["jobUid"], "jobGeneration": baseline["baselineGeneration"],
                "executionCount": baseline["executionCount"], "execution": baseline["latestExecution"],
                "executionUid": bindings["executionUid"], "receiptSha256": bindings["receiptSha256"]}
    require(isinstance(acceptance, dict) and acceptance.keys() == expected.keys()
            and all(type(acceptance[key]) is type(value) and acceptance[key] == value for key, value in expected.items()),
            "Fresh staging evidence differs from the independently accepted bindings execution")

    replacement = copy.deepcopy(manifest)
    replacement["metadata"].update(namespace=before_job["metadata"]["namespace"], resourceVersion=baseline["resourceVersion"])
    return {"replacement": replacement, "verification": {**render, **baseline,
        "status": "REHEARSAL_EXECUTION_UPDATE_PREPARED", "reviewedBindings": expected,
        "jobGenerationExpected": baseline["baselineGeneration"] + 1, "replacementSha256": digest(replacement),
        "jobUpdateAuthorized": False, "rehearsalExecutionAuthorized": False, "missionExecutionAuthorized": False,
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
    parser.add_argument("--reviewed-execution-manifest-sha", help="Independently reviewed executable manifest digest")
    parser.add_argument("--before-job-export", type=Path, help="Fresh staging Job export after the accepted bindings execution")
    parser.add_argument("--bindings-execution-export", type=Path)
    parser.add_argument("--bindings-stdout-export", type=Path)
    parser.add_argument("--reviewed-bindings", type=Path, help="Local JSON with the independently accepted bindings receipt and identities")
    parser.add_argument("--controller-index", type=Path, help="Reviewed OCI index when the bindings execution used its child image")
    args = parser.parse_args()
    replacement_args = (args.reviewed_execution_manifest_sha, args.before_job_export, args.bindings_execution_export,
                        args.bindings_stdout_export, args.reviewed_bindings)
    prepare_replacement = any(value is not None for value in (*replacement_args, args.controller_index))
    if prepare_replacement and not all(value is not None for value in replacement_args):
        parser.error("Replacement review requires the executable digest, before-job, bindings execution and stdout exports, and reviewed bindings")
    try:
        readiness = read_readiness_job(args.readiness_job)
        signed, inputs = read_review_export(args.signed_job), read_review_export(args.inputs)
        if prepare_replacement:
            index = read_evidence_export(args.controller_index, 1024 * 1024) if args.controller_index else None
            output = prepare_execution_replacement(readiness, args.reviewed_readiness_sha, signed, inputs,
                reviewed_signed_sha=args.reviewed_signed_config_sha, ack_drill=args.ack_drill,
                reviewed_manifest_sha=args.reviewed_execution_manifest_sha,
                before_job=read_review_export(args.before_job_export), execution=read_review_export(args.bindings_execution_export),
                logs=read_review_export(args.bindings_stdout_export), controller_index=index,
                acceptance=read_review_export(args.reviewed_bindings))
        else:
            output = prepare_execution_manifest(readiness, args.reviewed_readiness_sha, signed, inputs,
                reviewed_signed_sha=args.reviewed_signed_config_sha, ack_drill=args.ack_drill)
        print(json.dumps(output, sort_keys=True))
    except HandoffError as error:
        parser.exit(1, f"Execution manifest held: {error}\n")
    except (AttributeError, KeyError, TypeError, ValueError, OSError):
        parser.exit(1, "Execution manifest held: missing or malformed local evidence\n")


if __name__ == "__main__":
    main()
