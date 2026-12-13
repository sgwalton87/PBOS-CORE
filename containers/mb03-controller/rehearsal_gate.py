"""Read-only Mission 001 rehearsal attestation check. The reviewed Core commit pins the packet."""
import argparse
import base64
import hashlib
import json
import re
import runpy
import shutil
import subprocess
import time
from concurrent.futures import ThreadPoolExecutor
from decimal import Decimal
from urllib.parse import urlencode
from pathlib import Path
from typing import NamedTuple

from writer_handoff import HandoffError, REPO, gh_json, require, timestamp, recovery_controller_args

PACKET = "infra/mb03/mission-001-rehearsal-receipt.json"
PROJECT = "pbos-genesis-staging"
REGION = "us-west1"
JOB = "pbos-mb03-playbook-codex"
REHEARSAL_JOB = "pbos-mb03-playbook-rehearsal"
REHEARSAL_CONTROLLER_MODE = "--disposable-rehearsal"
BROKER = "pbos-mb03-model-broker"
BROKER_STREAM_EVENT = "pbos.mb03.rehearsal-broker-stream.v1"
BROKER_STREAM_PROOF = "pbos.mb03.rehearsal-broker-proof.v2"
ISSUE = f"https://api.github.com/repos/{REPO}/issues/95"
REVIEWER = 359396399
# Dedicated fixture writer bot user ID from the reviewed App setup.
# https://github.com/sgwalton87/PBOS-CORE/issues/95#issuecomment-7426735129
REHEARSAL_WRITER_BOT_ID = 365019426
HASH = r"[0-9a-f]{64}"
ATTEMPT_ID = r"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}"
MAX_WORKER_ARCHIVE = 8 * 1024 * 1024
SECRET_VERSION_RETIREMENT = "pbos.mb03.rehearsal-secret-version-retirement.v1"
EPHEMERAL_CREDENTIAL_ENV = ("PBOS_REHEARSAL_WRITER_GRANT_JSON", "PBOS_VERCEL_SANDBOX_TOKEN")
A1_FULL = "c8d7be86-2e92-4bc3-9497-84f4a8c5ddec"
A1_ATTEMPT = "1de355a4-a25a-44bd-8086-ba546b5613b0"
SECRET_NAME = r"[a-zA-Z0-9_-]{1,255}"
SECRET_VERSION = r"[1-9][0-9]{0,18}"
STAGING_PROJECT_NUMBER = "211508256780"
REHEARSAL_ROLE = "pbos_mb03_rehearsal_executor"
LEGACY_REHEARSAL_DATABASE = "pbos_runner"
CLEAN_REHEARSAL_DATABASE = "mb03_rehearsal_clean"
NEON_DATABASE_ENV = "PBOS_EXPECTED_NEON_DATABASE"
NEON_BRANCH_ENV = "PBOS_EXPECTED_NEON_BRANCH"
MISSION_NEON_BRANCH = "br-billowing-forest-ar8pwj81"
MISSION_NEON_ENDPOINT = "ep-silent-lab-ar43qcr3"
LEGACY_NEON_BINDING = {"neonDatabase": LEGACY_REHEARSAL_DATABASE, "neonRole": REHEARSAL_ROLE}
NEON_BINDING_FIELDS = {*LEGACY_NEON_BINDING, "neonBranch", "neonEndpoint"}
CHECKS = {"workerEdit", "brokerStream", "exactDiff", "draftPublication", "exactHeadCI",
          "workerShutdown", "credentialRetirement", "independentExecutionReceipt"}


# Only these named fields may vary between the signed plan and disposable execution.
SUBSTITUTIONS = {"authorization": "testAuthorization", "credentialReferences": "credential",
                 "controllerEntrypoint": "testAuthorizationMode",
                 "inputData": "data", "repositoryId": "destination",
                 "stateDestination": "destination", "evidenceDestination": "destination"}
PATH_PINS = {"controllerImage", "workerImage", "codexBinary", "controllerIdentity", "brokerRevision",
             "brokerImage", "brokerIdentity", "upstreamVersion", "model", "modelOrigin", "modelAdminOrigin", "sandboxProject",
             "sandboxTeam", "bootstrapCommand", "workerCommand", "workerIdentity", "isolationPolicy",
             "publisherPath", "verifierPath"}
CONTROLLER_ENV_PINS = {"workerImage": "PBOS_PLAYBOOK_IMAGE", "codexBinary": "PBOS_CODEX_BINARY_SHA256",
                       "model": "PBOS_WORKER_MODEL", "modelOrigin": "PBOS_MODEL_ORIGIN",
                       "modelAdminOrigin": "PBOS_MODEL_ADMIN_ORIGIN",
                       "sandboxProject": "PBOS_VERCEL_SANDBOX_PROJECT_ID", "sandboxTeam": "PBOS_VERCEL_SANDBOX_TEAM_ID"}
BROKER_ORIGINS = {"modelOrigin": "https://mb03-model-ingress.playbookseriesinc.org",
                  "modelAdminOrigin": "https://mb03-model-admin.playbookseriesinc.org"}
BROKER_ADMIN_SECRET = "mb03-model-broker-admin-credential"
BROKER_UPSTREAM_SECRET = "mb03-model-upstream-api-key"


def parse_evidence_json(data):
    def unique_fields(pairs):
        fields = dict(pairs)
        require(len(fields) == len(pairs), "Duplicate JSON field in rehearsal evidence")
        return fields

    return json.loads(data, object_pairs_hook=unique_fields)


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def controller_runtime_policy_sha(metadata, task):
    """Cloud Run v1 stores these on the Job execution template and on Execution metadata."""
    annotations = metadata.get("annotations") if isinstance(metadata, dict) else None
    require(isinstance(annotations, dict) and annotations.get("run.googleapis.com/execution-environment") == "gen2",
            "Missing or incorrect gen2 Cloud Run execution environment")
    keys = ("run.googleapis.com/execution-environment", "run.googleapis.com/vpc-access-connector",
            "run.googleapis.com/vpc-access-egress", "run.googleapis.com/network-interfaces")
    policy = {key: annotations[key] for key in keys if key in annotations}
    require(all(isinstance(value, str) and value.strip() for value in policy.values()),
            "Malformed Cloud Run runtime policy annotation")
    interfaces = "run.googleapis.com/network-interfaces"
    if interfaces in policy:
        try:
            policy[interfaces] = parse_evidence_json(policy[interfaces])
        except ValueError:
            raise HandoffError("Malformed Cloud Run network interfaces annotation") from None
        require(isinstance(policy[interfaces], list) and policy[interfaces]
                and all(isinstance(interface, dict) and interface for interface in policy[interfaces]),
                "Malformed Cloud Run network interfaces annotation")
    timeout = task.get("timeoutSeconds")
    require(type(timeout) in (int, str) and re.fullmatch(r"[1-9][0-9]*", str(timeout)),
            "Missing or malformed Cloud Run task timeout")
    container, = task["containers"]
    settings = {key: container[key] for key in ("resources", "workingDir", "securityContext") if key in container}
    return digest({"annotations": policy, "timeoutSeconds": str(timeout), "container": settings})


def describe(kind, name):
    try:
        return parse_evidence_json(subprocess.check_output(["gcloud", "run", kind, "describe", name,
            "--project", PROJECT, "--region", REGION, "--format=json"], timeout=20, stderr=subprocess.DEVNULL))
    except HandoffError:
        raise
    except (OSError, ValueError, subprocess.SubprocessError):
        raise HandoffError(f"Cannot read staging {kind} {name}") from None


def storage_bindings(task):
    container, = task["containers"]
    result = {}
    for key, path in (("stateDestination", "/var/lib/pbos-missions"), ("evidenceDestination", "/var/lib/pbos-evidence")):
        mounts = [m for m in container.get("volumeMounts", []) if m["mountPath"] == path]
        require(len(mounts) == 1, f"Missing or duplicate {key} mount")
        require(not mounts[0].get("subPath") and not mounts[0].get("subPathExpr") and
                not any(m["mountPath"].startswith(path + "/") for m in container["volumeMounts"]),
                f"Shadowed or redirected {key} mount")
        volumes = [v.get("csi", {}) for v in task["volumes"] if v["name"] == mounts[0]["name"]]
        require(len(volumes) == 1 and volumes[0].get("driver") == "gcsfuse.run.googleapis.com",
                f"Unexpected {key} volume")
        attributes = volumes[0]["volumeAttributes"]
        bucket = attributes["bucketName"]
        require(re.fullmatch(r"[a-z0-9][a-z0-9.-]+[a-z0-9]", bucket), f"Invalid {key} bucket")
        options = attributes.get("mountOptions", "").split(",")
        prefixes = [item[len("only-dir="):] for item in options if item.startswith("only-dir=")]
        require(len(prefixes) <= 1 and all(re.fullmatch(r"[A-Za-z0-9_-]+(?:/[A-Za-z0-9_-]+)*", v) for v in prefixes),
                f"Ambiguous {key} mount prefix")
        result[key] = "gs://" + bucket + ("/" + prefixes[0] if prefixes else "")
    journal = [e.get("value") for e in container["env"] if e["name"] == "PBOS_DISPATCH_JOURNAL_BUCKET"]
    require(len(journal) == 1 and isinstance(journal[0], str) and re.fullmatch(r"[a-z0-9][a-z0-9.-]+[a-z0-9]", journal[0]),
            "Missing or ambiguous dispatch journal bucket")
    result["dispatchJournal"] = "gs://" + journal[0]
    return result


def controller_storage_routes(job, attempt=None):
    # Evaluate the very same selector used at the GCS HTTP boundary. Pass only public routing metadata.
    env = {"CLOUD_RUN_JOB": job}
    if attempt is not None:
        env["PBOS_REHEARSAL_STORAGE_ID"] = attempt
    require(job == JOB or attempt is not None, "Disposable storage routing identity missing")
    node = shutil.which("node")
    selector = Path(__file__).resolve().parents[2] / "pbos/genesis-state/mb03-storage-routes.cjs"
    require(node and selector.is_file(), "Cannot resolve controller storage routing implementation")
    result = subprocess.run([node, str(selector)], env=env, capture_output=True, timeout=5)
    require(result.returncode == 0, "Controller rejects the storage routing identity")
    return json.loads(result.stdout)


def verify_write_routes(job, task, mounted):
    ids = [e.get("value") for e in task["containers"][0]["env"] if e["name"] == "PBOS_REHEARSAL_STORAGE_ID"]
    require(len(ids) <= 1 and all(isinstance(v, str) for v in ids), "Ambiguous storage routing identity")
    routes = controller_storage_routes(job, ids[0] if ids else None)
    require(mounted["dispatchJournal"] == "gs://" + routes["journalBucket"], "Unreviewed dispatch journal bucket")
    for key, prefix in (("stateDestination", "statePrefix"), ("evidenceDestination", "evidencePrefix")):
        require(mounted[key] == f"gs://{routes['bucket']}/{routes[prefix]}",
                f"Controller direct write differs from {key} mount")


def verify_isolated_storage(planned, observed):
    for name, dest in observed.items():
        for protected in planned.values():
            require(dest != protected and not dest.startswith(protected + "/") and not protected.startswith(dest + "/"),
                    f"Disposable {name} overlaps protected storage")


def valid_generation(value):
    return type(value) in (int, str) and re.fullmatch(r"[1-9][0-9]*", str(value)) is not None


def require_ready_generation(resource):
    generation = resource["metadata"].get("generation")
    require(valid_generation(generation) and str(resource["status"].get("observedGeneration")) == str(generation),
            "Staging resource generation is malformed or still reconciling")
    require([c["status"] for c in resource["status"]["conditions"] if c["type"] == "Ready"] == ["True"],
            "Staging resource is unready or reconciling")


def valid_uid(value):
    return isinstance(value, str) and re.fullmatch(r"[a-zA-Z0-9_-]{1,128}", value) is not None


def inspect_deployed_storage(name, read=describe):
    require(isinstance(name, str) and re.fullmatch(r"[a-z][a-z0-9-]*", name) and name != JOB,
            "Expected a separate disposable staging job")
    def get(job_name):
        obj = read("jobs", job_name)
        meta = obj["metadata"]
        require_ready_generation(obj)
        require(meta["name"] == job_name and meta["namespace"] == "211508256780" and
                meta["labels"]["cloud.googleapis.com/location"] == REGION and valid_uid(meta.get("uid")),
                "Storage inspection requires the current ready staging job")
        task = obj["spec"]["template"]["spec"]["template"]["spec"]
        mounted = storage_bindings(task)
        verify_write_routes(job_name, task, mounted)
        return meta["uid"], str(meta["generation"]), mounted
    signed_uid, _, planned = get(JOB)
    uid, generation, observed = get(name)
    require(signed_uid != uid, "Rehearsal storage inspection found the signed job")
    verify_isolated_storage(planned, observed)
    return {"status": "MOUNT_AND_JOURNAL_BINDINGS_VERIFIED", "job": name, "uid": uid,
            "generation": generation, "bindings": observed}


def reviewed_playbook_source(container):
    decision = Path(__file__).resolve().parents[2] / "infra/mb03/mission-001-continuation-review.json"
    expected = json.loads(decision.read_text())["decision"]["originalSource"]
    require(isinstance(expected, str) and re.fullmatch(r"[a-f0-9]{40}", expected) and
            literal_env(container, "PBOS_PLAYBOOK_SOURCE_SHA") == expected,
            "Playbook source differs from the reviewed Mission 001 revision or is ambiguous")
    return expected


def literal_env(container, name):
    entries = [entry for entry in container["env"] if entry["name"] == name]
    require(len(entries) == 1, f"Expected exactly one literal {name}")
    entry, = entries
    value = entry.get("value")
    require(isinstance(value, str) and value and value == value.strip() and "valueFrom" not in entry,
            f"Expected a nonempty literal {name}")
    return value


def check_rehearsal_neon_binding(binding):
    require(isinstance(binding, dict) and (binding == LEGACY_NEON_BINDING or (
            set(binding) == NEON_BINDING_FIELDS and binding["neonRole"] == REHEARSAL_ROLE
            and binding["neonDatabase"] == CLEAN_REHEARSAL_DATABASE
            and isinstance(binding["neonBranch"], str) and re.fullmatch(r"br-[a-z0-9-]{1,63}", binding["neonBranch"])
            and binding["neonBranch"] != MISSION_NEON_BRANCH
            and isinstance(binding["neonEndpoint"], str) and re.fullmatch(r"ep-[a-z0-9-]+", binding["neonEndpoint"])
            and binding["neonEndpoint"] != MISSION_NEON_ENDPOINT)),
            "Expected the clean rehearsal database and its separate Neon branch and endpoint")


def rehearsal_neon_binding(container):
    """Read only the public database identity pinned in a rehearsal task."""
    if all(entry["name"] not in {NEON_DATABASE_ENV, NEON_BRANCH_ENV} for entry in container["env"]):
        return dict(LEGACY_NEON_BINDING)
    database = literal_env(container, NEON_DATABASE_ENV)
    branch = literal_env(container, NEON_BRANCH_ENV)
    host = literal_env(container, "PBOS_EXPECTED_NEON_HOST")
    require(re.fullmatch(r"ep-[a-z0-9-]+\.(?:[a-z0-9-]+\.)*neon\.tech", host), "Expected a literal Neon host")
    binding = {"neonDatabase": database, "neonBranch": branch, "neonEndpoint": host.split(".")[0].removesuffix("-pooler"),
               "neonRole": literal_env(container, "PBOS_EXPECTED_NEON_ROLE")}
    check_rehearsal_neon_binding(binding)
    return binding


def broker_scaling_pin(service, revision):
    # Cloud Run v1 keeps these settings outside revision.spec. The currently
    # serving revision need not match the latest service template.
    service_annotations = service["metadata"].get("annotations", {})
    revision_annotations = revision["metadata"].get("annotations", {})
    mode = service_annotations.get("run.googleapis.com/scalingMode", "automatic")
    service_max = service_annotations.get("run.googleapis.com/maxScale")
    revision_max = revision_annotations.get("autoscaling.knative.dev/maxScale")
    manual_count = service_annotations.get("run.googleapis.com/manualInstanceCount")
    require(mode in ("automatic", "manual") and all(value is None or
            (isinstance(value, str) and re.fullmatch(r"[1-9][0-9]*", value)) for value in (service_max, revision_max))
            and (manual_count is None or (isinstance(manual_count, str) and re.fullmatch(r"0|[1-9][0-9]*", manual_count))),
            "Malformed Cloud Run broker scaling configuration")
    require(manual_count == "1" if mode == "manual" else "1" in (service_max, revision_max),
            "The in-process model lease broker requires one configured serving instance")
    return digest({"mode": mode, "serviceMax": service_max, "revisionMax": revision_max, "manualCount": manual_count})


def broker_mounted_secret_version(broker, container, file_env, secret_name, aliases):
    path = literal_env(container, file_env)
    refs = [(volume["secret"]["secretName"], item["key"]) for mount in container["volumeMounts"]
            for volume in broker["volumes"] if mount["name"] == volume["name"] and "secret" in volume
            for item in volume["secret"]["items"] if mount["mountPath"].rstrip("/") + "/" + item["path"] == path]
    require(len(refs) == 1,
            f"Expected one numbered broker secret version for {file_env}")
    name, version = refs[0]
    actual = cloud_run_secret_version(name, version, aliases, file_env)
    require(actual == f"projects/{STAGING_PROJECT_NUMBER}/secrets/{secret_name}/versions/{version}",
            f"Cloud Run broker {file_env} differs from the reviewed staging secret")
    return version


def require_broker_admin_reference(container, version, aliases):
    expected = f"projects/{STAGING_PROJECT_NUMBER}/secrets/{BROKER_ADMIN_SECRET}/versions/{version}"
    require(isinstance(version, str) and re.fullmatch(SECRET_VERSION, version) and
            cloud_run_env_secret_version(container, "PBOS_MODEL_ADMIN_CREDENTIAL", aliases) == expected,
            "Controller and broker administer leases with different numbered secret references")


def deployment(controller_mode, read=describe):
    job = read("jobs", JOB)
    service = read("services", BROKER)
    for resource in (job, service):
        require_ready_generation(resource)
        require(valid_uid(resource["metadata"].get("uid")), "Staging resource UID is missing or malformed")
    traffic = service["status"]["traffic"]
    require(len(traffic) == 1 and traffic[0].get("percent") == 100 and traffic[0].get("revisionName"),
            "Broker does not serve a single verified revision")
    name = traffic[0]["revisionName"]
    revision = read("revisions", name)
    require(revision["metadata"]["name"] == name and
            [c["status"] for c in revision["status"]["conditions"] if c["type"] == "Ready"] == ["True"],
            "Serving broker revision unready")
    scaling_pin = broker_scaling_pin(service, revision)
    # The complete specs bind commands, runtime identities, network settings, model,
    # worker binary/image and numbered secret references. Never read secret payloads.
    task = job["spec"]["template"]["spec"]["template"]["spec"]
    container, = task["containers"]
    command = container["command"]
    require(isinstance(command, list) and command and all(isinstance(arg, str) and arg for arg in command),
            "Missing deployed controllerEntrypoint")
    args = recovery_controller_args(container["args"], controller_mode)
    entrypoint = digest({"command": command, "args": args})
    rehearsal_entrypoint = digest({"command": command, "args": [*args[:-1], REHEARSAL_CONTROLLER_MODE]})
    pins = {field: literal_env(container, name) for field, name in CONTROLLER_ENV_PINS.items()}
    broker = revision["spec"]
    broker_container, = broker["containers"]
    broker_aliases = cloud_run_secret_aliases(revision)
    upstream_version = broker_mounted_secret_version(broker, broker_container, "PBOS_MODEL_UPSTREAM_KEY_FILE",
                                                     BROKER_UPSTREAM_SECRET, broker_aliases)
    admin_version = broker_mounted_secret_version(broker, broker_container, "PBOS_MODEL_BROKER_ADMIN_FILE",
                                                  BROKER_ADMIN_SECRET, broker_aliases)
    require_broker_admin_reference(container, admin_version, cloud_run_secret_aliases(job))
    require(literal_env(broker_container, "PBOS_WORKER_MODEL") == pins["model"],
            "Deployed worker and broker select different models")
    for field, expected_origin in BROKER_ORIGINS.items():
        require(literal_env(broker_container, CONTROLLER_ENV_PINS[field]) == pins[field] == expected_origin,
                f"Deployed controller and broker differ from the reviewed {field}")
    mounted = storage_bindings(task)
    verify_write_routes(JOB, task, mounted)
    return {**pins, "providerPublicKeySha256": literal_env(container, "PBOS_PROVIDER_PUBLIC_KEY_SHA256"),
            "providerId": literal_env(container, "PBOS_PROVIDER_ID"),
            "providerAuthorityId": literal_env(container, "PBOS_PROVIDER_AUTHORITY_ID"), "storageBindings": mounted, "playbookSource": reviewed_playbook_source(container),
            "controllerEntrypoint": entrypoint, "rehearsalControllerEntrypoint": rehearsal_entrypoint,
            "controllerImage": container["image"], "controllerIdentity": task["serviceAccountName"],
            "brokerIdentity": broker["serviceAccountName"], "upstreamVersion": upstream_version, "brokerAdminVersion": admin_version,
            "jobUid": job["metadata"]["uid"], "jobGeneration": str(job["metadata"]["generation"]),
            "controllerRuntimePolicySha256": controller_runtime_policy_sha(job["spec"]["template"].get("metadata"), task),
            "jobSpecSha256": digest(job["spec"]), "brokerUid": service["metadata"]["uid"],
            "brokerRevision": name, "brokerImage": revision["status"]["imageDigest"],
            "brokerSpecSha256": digest(revision["spec"]), "brokerTrafficSha256": digest(traffic),
            "brokerScalingSha256": scaling_pin}


def verify_deployment_exports(controller_mode, job, service, revision):
    revision_name = revision["metadata"]["name"]
    require_broker_revision(revision_name)
    resources = {("jobs", JOB): job, ("services", BROKER): service, ("revisions", revision_name): revision}
    for (key, name), resource in resources.items():
        kind = {"jobs": "Job", "services": "Service", "revisions": "Revision"}[key]
        meta = resource["metadata"]
        region = meta.get("labels", {}).get("cloud.googleapis.com/location")
        require(resource["kind"] == kind and meta["name"] == name and meta["namespace"] == STAGING_PROJECT_NUMBER
                and (region == REGION or (key == "revisions" and region is None)),
                "Expected the named Cloud Run staging resources")
    require(service["status"]["traffic"][0].get("revisionName") == revision_name,
            "Broker revision export differs from the serving revision")
    pins = deployment(controller_mode, lambda kind, name: resources[kind, name])
    require(pins["upstreamVersion"] == "3", "Unreviewed upstream secret version")
    return {"status": "REHEARSAL_DEPLOYMENT_EXPORTS_VERIFIED", "plannedDeployment": pins,
            "independentReviewRequired": True, "missionExecutionAuthorized": False}


def load_packet():
    result = subprocess.run(["git", "show", "HEAD:" + PACKET], capture_output=True, timeout=10)
    require(result.returncode == 0, "Missing independently verified Mission 001 rehearsal receipt at the reviewed commit")
    return parse_evidence_json(result.stdout)


def require_disposable_execution(execution):
    require(isinstance(execution, str) and re.fullmatch(
        rf"projects/(?:{PROJECT}|211508256780)/locations/{REGION}/jobs/{REHEARSAL_JOB}/executions/{REHEARSAL_JOB}-[a-z0-9]+",
        execution), "Disposable Cloud Run execution mismatch")


def canonical_rehearsal_execution(execution):
    """Normalize a discovery input to the exact project name emitted by the controller."""
    require_disposable_execution(execution)
    _, _, resource = execution.split("/", 2)
    return f"projects/{PROJECT}/{resource}"


def evidence_time(value):
    # Provider logs carry nanoseconds. Parse the whole second and fraction separately
    # so neither datetime's microseconds nor a floating-point epoch rounds a boundary.
    require(isinstance(value, str) and len(value) <= 64, "Malformed rehearsal evidence timestamp")
    match = re.fullmatch(r"([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2})"
                         r"(?:\.([0-9]{1,9}))?(Z|[+-](?:[01][0-9]|2[0-3]):[0-5][0-9])", value)
    require(match, "Malformed rehearsal evidence timestamp")
    second, fraction, zone = match.groups()
    try:
        return Decimal(int(timestamp(second + zone))) + Decimal("0." + (fraction or "0"))
    except ValueError:
        raise HandoffError("Malformed rehearsal evidence timestamp") from None


def check_broker_events(events, started, completed):
    require(isinstance(events, list) and len(events) in (2, 3), "Expected two or three completed rehearsal broker responses")
    inserted = set()
    instance = None
    earliest = evidence_time(started)
    latest = evidence_time(completed)
    for ordinal, event in enumerate(events, 1):
        require(isinstance(event, dict) and set(event) == {"responseOrdinal", "timestamp", "insertId", "instanceId"}
                and type(event["responseOrdinal"]) is int and event["responseOrdinal"] == ordinal
                and isinstance(event["timestamp"], str) and isinstance(event["insertId"], str)
                and re.fullmatch(r"[a-zA-Z0-9._-]{1,128}", event["insertId"]) and event["insertId"] not in inserted,
                "Duplicate or malformed rehearsal broker response")
        current_instance = event["instanceId"]
        require(isinstance(current_instance, str) and re.fullmatch(r"[a-zA-Z0-9._-]{1,256}", current_instance)
                and (instance is None or instance == current_instance),
                "Rehearsal broker responses did not come from the same Cloud Run instance")
        instance = current_instance
        when = evidence_time(event["timestamp"])
        require(earliest <= when <= latest, "Rehearsal broker response is outside the execution window or out of order")
        earliest = when
        inserted.add(event["insertId"])


def require_broker_revision(revision):
    require(isinstance(revision, str) and len(revision) <= 63 and re.fullmatch(BROKER + r"(?:-[a-z0-9]+)+", revision),
            "Invalid staging broker revision")


def derive_worker_archive_binding_sha256(worker_archive, result, container):
    require(isinstance(worker_archive, bytes) and 0 < len(worker_archive) <= MAX_WORKER_ARCHIVE
            and hashlib.sha256(worker_archive).hexdigest() == result["workerEvidenceSha256"],
            "Rehearsal worker archive does not match the controller's exact evidence bytes")
    archive = parse_evidence_json(worker_archive.decode("utf-8"))
    evidence = archive.get("value") if isinstance(archive, dict) else None
    require(isinstance(evidence, dict) and evidence.get("schema") == "pbos.mb03.hosted-remote-worker.v1",
            "Unknown rehearsal worker archive format")
    nonce = result["attemptNonce"]
    expected_mission = {"missionId": "MB03-MISSION-001", "repository": "sgwalton87/playbook-platform",
                        "environment": "DISPOSABLE", "sourceSha": reviewed_playbook_source(container),
                        "workerId": literal_env(container, "PBOS_WORKER_ID"),
                        "stateNamespace": "mb03-rehearsal-" + nonce, "attemptId": nonce,
                        "allowedPaths": ["docs/pbos-missions/MB03-MISSION-001.md"]}
    binding = evidence.get("binding")
    require(isinstance(binding, dict) and set(binding) == {"authorityId", "fence", "approvalDigest", "mission", "deadline"}
            and binding["mission"] == expected_mission
            and all(isinstance(binding[key], str) and re.fullmatch(pattern, binding[key])
                    for key, pattern in (("authorityId", r"[a-zA-Z0-9._-]+"), ("fence", ATTEMPT_ID), ("approvalDigest", HASH)))
            and isinstance(binding["deadline"], str)
            and re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z", binding["deadline"])
            and re.fullmatch(r"[a-zA-Z0-9._-]+", expected_mission["workerId"]),
            "Rehearsal worker archive binding does not match the executed worker attempt")
    require(binding["authorityId"] == literal_env(container, "PBOS_PROVIDER_AUTHORITY_ID"),
            "Worker archive authority differs from the executed provider authority")
    evidence_time(binding["deadline"])
    # The binding shape contains only ASCII strings and one path array, so the
    # controller's sorted canonical JSON and this verifier's digest match.
    binding_sha256 = digest(binding)
    require(binding_sha256 == result["modelBindingSha256"],
            "Rehearsal controller model binding does not match the worker archive")
    return binding_sha256


def shutdown_digest(proof):
    require(isinstance(proof, dict) and set(proof) == {"archive", "providerPublicKeyPem"}
            and isinstance(proof["providerPublicKeyPem"], str) and 0 < len(proof["providerPublicKeyPem"]) <= 4096,
            "Missing or malformed rehearsal worker shutdown proof")
    archive = proof["archive"]
    require(isinstance(archive, dict) and set(archive) == {"value", "retainUntil"}
            and isinstance(archive["value"], dict)
            and set(archive["value"]) == {"schema", "binding", "manifest", "provision", "receipt", "disposal"},
            "Missing or unexpected fields in rehearsal worker shutdown archive")
    for field in ("provision", "receipt", "disposal"):
        envelope = archive["value"][field]
        require(isinstance(envelope, dict) and set(envelope) == {"payload", "signature"}
                and isinstance(envelope["payload"], dict) and isinstance(envelope["signature"], str)
                and re.fullmatch(r"[a-f0-9]{128}", envelope["signature"]), "Malformed signed worker " + field)
    return digest(archive["value"]["disposal"])


def verify_worker_shutdown(proof, result, container, completed):
    shutdown_sha = shutdown_digest(proof)
    archive = proof["archive"]
    # encodeRetainedEvidence writes canonical JSON. Reconstruct its exact bytes before trusting any envelope.
    encoded = json.dumps(archive, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()
    derive_worker_archive_binding_sha256(encoded, result, container)
    worker = archive["value"]
    times = [result["executionStartedAt"], worker["provision"]["payload"].get("issuedAt"),
             worker["receipt"]["payload"].get("completedAt"), worker["disposal"]["payload"].get("disposedAt"), completed]
    observed = [evidence_time(t) for t in times]
    require(observed == sorted(observed), "Worker shutdown chronology differs from the executed rehearsal window")
    require(evidence_time(archive["retainUntil"]) > observed[-1], "Worker archive retention ended before execution completion")
    inputs = {field: literal_env(container, CONTROLLER_ENV_PINS[field]) for field in
              ("workerImage", "codexBinary", "model", "modelOrigin", "sandboxTeam", "sandboxProject")}
    inputs.update(worker=worker, providerPublicKeyPem=proof["providerPublicKeyPem"],
                  providerPublicKeySha256=literal_env(container, "PBOS_PROVIDER_PUBLIC_KEY_SHA256"),
                  providerId=literal_env(container, "PBOS_PROVIDER_ID"))
    root = Path(__file__).resolve().parents[2]
    try:
        verifier = subprocess.run(["node", "--import", "tsx", "pbos/tools/mb03-verify-rehearsal-shutdown.ts"],
                                  input=json.dumps(inputs), cwd=root, text=True, capture_output=True, timeout=20)
    except (OSError, subprocess.TimeoutExpired):
        raise HandoffError("Worker shutdown verifier unavailable or timed out") from None
    if verifier.returncode:
        reason = verifier.stderr.strip()
        # Node startup errors may include local paths. Only forward a single short diagnostic.
        diagnostic = reason if re.fullmatch(r"[A-Za-z .]{1,96}", reason) else "offline verifier unavailable"
        raise HandoffError("Worker shutdown verification failed: " + diagnostic)
    return shutdown_sha


def require_single_log_payload(entry):
    require(sum(entry.get(key) is not None for key in ("jsonPayload", "textPayload", "protoPayload")) <= 1,
            "Cloud Logging entry has multiple payload fields")


class MissingRehearsalStdoutMarker(HandoffError):
    pass


def rehearsal_stdout_marker(logs, schema, status, execution_name, started, completed):
    require(isinstance(logs, list) and len(logs) <= 1000, "Unexpected rehearsal log export")
    markers = []
    for entry in logs:
        require(isinstance(entry, dict), "Malformed rehearsal log entry")
        require_single_log_payload(entry)
        payload = entry.get("jsonPayload")
        if payload is None and isinstance(entry.get("textPayload"), str):
            try:
                payload = parse_evidence_json(entry["textPayload"])
            except json.JSONDecodeError:
                continue
        if isinstance(payload, dict) and (payload.get("schema") == schema or payload.get("status") == status):
            markers.append((entry, payload))
    if not markers:
        raise MissingRehearsalStdoutMarker("Expected exactly one rehearsal stdout marker")
    require(len(markers) == 1, "Expected exactly one rehearsal stdout marker")
    entry, payload = markers[0]
    resource, labels = entry.get("resource", {}), entry.get("labels", {})
    require(resource.get("type") == "cloud_run_job" and all(resource.get("labels", {}).get(k) == v for k, v in
            {"job_name": REHEARSAL_JOB, "location": REGION, "project_id": PROJECT}.items()) and
            entry.get("logName") == f"projects/{PROJECT}/logs/run.googleapis.com%2Fstdout",
            "Rehearsal marker does not come from staging job stdout")
    for name, value in (("execution_name", execution_name), ("task_index", "0"), ("task_attempt", "0")):
        actual = [labels[key] for key in (name, "run.googleapis.com/" + name) if key in labels]
        require(actual and all(item == value for item in actual), "Rehearsal marker does not match the executed task")
    timestamp = entry.get("timestamp")
    require(evidence_time(started) <= evidence_time(timestamp) <= evidence_time(completed),
            "Rehearsal marker is outside the Cloud Run execution window")
    log_id = entry.get("insertId")
    require(isinstance(log_id, str) and re.fullmatch(r"[a-zA-Z0-9._-]{1,128}", log_id),
            "Rehearsal marker has no valid Cloud Logging identifier")
    return entry, payload


def require_executed_writer(bot, container):
    require(exact_integer(bot, REHEARSAL_WRITER_BOT_ID)
            and literal_env(container, "PBOS_REHEARSAL_WRITER_BOT_ID") == str(bot),
            "Rehearsal writer must match the reviewed bot ID and executed configuration")


def controller_publication(result, container, *, ack_drill=False):
    bot, draft = result.get("writerBotId"), result.get("draft")
    require_executed_writer(bot, container)
    require(isinstance(draft, dict), "Controller result lacks the exact disposable draft publication")
    destination = recorded_destination(draft.get("baseSha"), result.get("attemptNonce"), ack_drill)
    require(type(draft.get("number")) is int and 0 < draft["number"] < 2**53
            and draft.get("url") == f"https://github.com/{FIXTURE_REPO}/pull/{draft['number']}"
            and draft.get("branch") == destination.branch
            and draft.get("fileOperation") == "modified" and isinstance(draft.get("headSha"), str)
            and re.fullmatch(r"[a-f0-9]{40}", draft["headSha"]) and draft["headSha"] != destination.base_sha,
            "Controller result lacks the exact disposable draft publication")
    return {"writerBotId": bot, "draftNumber": draft["number"], "draftHead": draft["headSha"],
            **({"fixtureBaseSha": destination.base_sha} if destination.base_sha != FIXTURE_BASE else {})}


def prepare_broker_stream_proof(result, execution, worker_archive, logs, revision):
    """Normalize local provider exports for a reviewer to verify independently."""
    require_broker_revision(revision)
    require(isinstance(result, dict) and result.get("schema") == "pbos.mb03.disposable-rehearsal-result.v1"
            and result.get("status") == "REHEARSAL_DRAFT_PUBLISHED"
            and result.get("stopReason") == "INDEPENDENT_VERIFICATION_REQUIRED"
            and result.get("missionExecutionAuthorized") is False and result.get("certificationGranted") is False
            and all(isinstance(result.get(key), str) and re.fullmatch(HASH, result[key])
                    for key in ("modelBindingSha256", "workerEvidenceSha256", "checkpointSha256")),
            "Malformed or unauthorized controller rehearsal result")
    started, completed = completed_rehearsal_execution(result["execution"], execution)
    controller_start = result["executionStartedAt"]
    require(evidence_time(started) <= evidence_time(controller_start) <= evidence_time(completed),
            "Recorded controller start is outside the provider execution window")
    nonce = result["attemptNonce"]
    task = execution["spec"]["template"]["spec"]
    container, = task["containers"]
    require_rehearsal_execution_mode(container, nonce)
    seed_state = literal_env(container, "PBOS_REHEARSAL_STATE_SHA256")
    require(re.fullmatch(HASH, seed_state) and seed_state == result.get("seedStateSha256"),
            "Rehearsal controller seed state digest differs from the executed pin")
    neon_binding = rehearsal_neon_binding(container)
    declared_binding = {key: result[key] for key in NEON_BINDING_FIELDS.intersection(result)}
    if declared_binding or neon_binding != LEGACY_NEON_BINDING:
        require(declared_binding == neon_binding, "Rehearsal controller Neon binding differs from the executed pins")
    publication = controller_publication(result, container)
    binding_sha256 = derive_worker_archive_binding_sha256(worker_archive, result, container)
    labels = {"project_id": PROJECT, "location": REGION, "service_name": BROKER, "revision_name": revision}
    require(isinstance(logs, list) and len(logs) <= 1000, "Unexpected broker log export")
    events = []
    for entry in logs:
        require(isinstance(entry, dict), "Malformed broker log entry")
        require_single_log_payload(entry)
        payload = entry.get("jsonPayload")
        if not isinstance(payload, dict) or payload.get("event") != BROKER_STREAM_EVENT or \
                payload.get("bindingSha256") != binding_sha256:
            continue
        resource = entry.get("resource")
        require(set(payload) == {"event", "bindingSha256", "responseOrdinal"}
                and type(payload["responseOrdinal"]) is int and payload["responseOrdinal"] in (1, 2, 3)
                and isinstance(resource, dict) and resource.get("type") == "cloud_run_revision"
                and isinstance(resource.get("labels"), dict)
                and all(resource["labels"].get(key) == value for key, value in labels.items())
                and entry.get("logName") == f"projects/{PROJECT}/logs/run.googleapis.com%2Fstdout",
                "Rehearsal broker response has unexpected provider identity or payload")
        entry_labels = entry.get("labels")
        events.append({"responseOrdinal": payload["responseOrdinal"], "timestamp": entry.get("timestamp"),
                       "insertId": entry.get("insertId"),
                       "instanceId": entry_labels.get("instanceId") if isinstance(entry_labels, dict) else None})
    events.sort(key=lambda event: event["responseOrdinal"])
    check_broker_events(events, controller_start, completed)
    return {"schema": BROKER_STREAM_PROOF, "project": PROJECT, "region": REGION, "brokerService": BROKER,
            "brokerRevision": revision, "execution": result["execution"], "executionUid": execution["metadata"]["uid"],
            "attemptNonce": nonce, "executionStartedAt": controller_start, "executionCompletedAt": completed,
            "seedStateSha256": seed_state,
            **({"neonBinding": neon_binding} if declared_binding else {}),
            "publication": publication, "providerAuthorityId": literal_env(container, "PBOS_PROVIDER_AUTHORITY_ID"),
            "controllerResultSha256": digest(result), "modelBindingSha256": binding_sha256,
            "workerEvidenceSha256": result["workerEvidenceSha256"], "events": events}


def check_broker_stream_receipt(receipt):
    proof = receipt.get("brokerStreamProof")
    require(isinstance(proof, dict) and set(proof) - {"neonBinding"} == {"schema", "project", "region", "brokerService", "brokerRevision",
                "execution", "executionUid", "attemptNonce", "executionStartedAt", "executionCompletedAt", "controllerResultSha256",
                "modelBindingSha256", "workerEvidenceSha256", "seedStateSha256", "events", "publication", "providerAuthorityId"}
            and proof["schema"] == BROKER_STREAM_PROOF
            and (proof["project"], proof["region"], proof["brokerService"]) == (PROJECT, REGION, BROKER)
            and all(proof[key] == receipt[key] for key in ("execution", "executionUid", "attemptNonce", "executionStartedAt", "seedStateSha256"))
            and proof["brokerRevision"] == receipt["observedContract"]["brokerRevision"]
            and proof["workerEvidenceSha256"] == receipt["checks"]["workerEdit"]["evidenceSha256"]
            and all(isinstance(proof[key], str) and re.fullmatch(HASH, proof[key])
                    for key in ("controllerResultSha256", "modelBindingSha256", "seedStateSha256"))
            and digest(proof) == receipt["checks"]["brokerStream"]["evidenceSha256"],
            "Rehearsal broker stream proof is missing, changed or unrelated")
    publication = proof["publication"]
    require(isinstance(publication, dict) and set(publication) - {"fixtureBaseSha"} == {"writerBotId", "draftNumber", "draftHead"}
            and ("fixtureBaseSha" not in publication or publication["fixtureBaseSha"] == V2_FIXTURE["baseSha"])
            and exact_integer(publication["writerBotId"], REHEARSAL_WRITER_BOT_ID)
            and all(exact_integer(publication[key], receipt.get(key)) and 0 < publication[key] < 2**53
                    for key in ("writerBotId", "draftNumber"))
            and publication["draftHead"] == receipt["draftHead"] and isinstance(proof["providerAuthorityId"], str)
            and re.fullmatch(r"[a-zA-Z0-9._-]+", proof["providerAuthorityId"]),
            "Reviewed draft or writer differs from the controller publication")
    if "neonBinding" in proof:
        check_rehearsal_neon_binding(proof["neonBinding"])
    require_broker_revision(proof["brokerRevision"])
    require(evidence_time(proof["executionCompletedAt"]) <= evidence_time(receipt["verifiedAt"]),
            "Rehearsal receipt predates broker execution completion")
    check_broker_events(proof["events"], proof["executionStartedAt"], proof["executionCompletedAt"])


def staging_secret_version(resource):
    prefix = rf"projects/(?:{PROJECT}|{STAGING_PROJECT_NUMBER})/secrets/"
    parts = re.fullmatch(prefix + rf"({SECRET_NAME})/versions/({SECRET_VERSION})", resource) if isinstance(resource, str) else None
    require(parts is not None, "Expected a numbered staging Secret Manager version")
    return f"projects/{STAGING_PROJECT_NUMBER}/secrets/{parts[1]}/versions/{parts[2]}"


def cloud_run_secret_aliases(obj):
    aliases = {}
    for meta in (obj["metadata"], obj["spec"].get("template", {}).get("metadata", {})):
        annotations = meta.get("annotations", {}) if isinstance(meta, dict) else None
        require(isinstance(annotations, dict), "Malformed Cloud Run secret annotations")
        raw = annotations.get("run.googleapis.com/secrets")
        if raw is None:
            continue
        require(isinstance(raw, str) and 0 < len(raw) <= 65536, "Malformed Cloud Run secret aliases")
        for entry in raw.split(","):
            parts = re.fullmatch(rf"({SECRET_NAME}):(projects/[a-zA-Z0-9-]+/secrets/{SECRET_NAME})", entry)
            require(parts is not None, "Malformed Cloud Run secret alias")
            alias, secret = parts.groups()
            stage_prefix = f"projects/{PROJECT}/"
            if secret.startswith(stage_prefix):
                secret = f"projects/{STAGING_PROJECT_NUMBER}/" + secret.removeprefix(stage_prefix)
            require(alias not in aliases or aliases[alias] == secret, "Conflicting Cloud Run secret aliases")
            aliases[alias] = secret
    return aliases


def cloud_run_secret_version(name, version, aliases, label):
    require(isinstance(name, str) and re.fullmatch(SECRET_NAME, name)
            and isinstance(version, str) and re.fullmatch(SECRET_VERSION, version),
            f"Expected a numbered secret reference for {label}")
    path = aliases.get(name, f"projects/{STAGING_PROJECT_NUMBER}/secrets/{name}")
    return staging_secret_version(f"{path}/versions/{version}")


def cloud_run_env_secret_version(container, name, aliases):
    entries = [entry for entry in container["env"] if entry["name"] == name]
    require(len(entries) == 1 and set(entries[0]) == {"name", "valueFrom"}
            and isinstance(entries[0]["valueFrom"], dict) and set(entries[0]["valueFrom"]) == {"secretKeyRef"},
            f"Expected exactly one numbered secret reference for {name}")
    ref = entries[0]["valueFrom"]["secretKeyRef"]
    require(isinstance(ref, dict) and set(ref) == {"name", "key"}, f"Expected a numbered secret reference for {name}")
    return cloud_run_secret_version(ref["name"], ref["key"], aliases, name)


def require_separate_rehearsal_secrets(resources, purpose):
    secret_names = {resource.split("/")[-3] for resource in resources}
    require(secret_names.isdisjoint({BROKER_ADMIN_SECRET, BROKER_UPSTREAM_SECRET}),
            f"Rehearsal {purpose} must be separate from protected broker secrets")
    # The signed controller receives these secrets as per-execution overrides.
    require(secret_names.isdisjoint({"mb03-staging-writer-grant", "mb03-mission-001-recovery-approval"}),
            f"Rehearsal {purpose} must be separate from protected Mission 001 custody secrets")


def execution_credential_versions(obj, container):
    aliases = cloud_run_secret_aliases(obj)
    versions = {name: cloud_run_env_secret_version(container, name, aliases) for name in EPHEMERAL_CREDENTIAL_ENV}
    require_separate_rehearsal_secrets(versions.values(), "execution credentials")
    require(len(set(versions.values())) == len(versions), "Rehearsal credentials share a Secret Manager version")
    return versions


def prepare_secret_version_retirement(execution, nonce, obj, exports, *, a1_summary=None, controller_result=None):
    """Check local metadata for the disposable run's exact sources, not provider token validity."""
    execution = canonical_rehearsal_execution(execution)
    _, completed = completed_rehearsal_execution(execution, obj)
    container, = obj["spec"]["template"]["spec"]["containers"]
    require_rehearsal_execution_mode(container, nonce)
    if nonce == A1_FULL:
        require(isinstance(controller_result, dict) and controller_result.get("execution") == execution
                and controller_result.get("attemptNonce") == nonce, "Missing or unrelated A1 full result")
        started, _ = completed_rehearsal_execution(execution, obj)
        controller_publication(controller_result, container)
        check_a1_retrospective(a1_summary, controller_result, obj, started, completed)
        consumed = a1_credential_versions(a1_summary)
    else:
        require(nonce != A1_ATTEMPT and a1_summary is None and controller_result is None,
                "Full retirement evidence cannot substitute for a drill or historical execution")
        consumed = execution_credential_versions(obj, container)
    require(isinstance(exports, list) and len(exports) == len(consumed),
            "Expected exactly one export per consumed rehearsal credential version")
    states = {}
    for record in exports:
        require(isinstance(record, dict), "Malformed Secret Manager version export")
        resource = staging_secret_version(record.get("name"))
        state = record.get("state")
        require(resource in consumed.values() and resource not in states,
                "Secret Manager export is duplicated or differs from the executed credential references")
        require(state in ("DISABLED", "DESTROYED"), "Consumed rehearsal Secret Manager version remains available")
        states[resource] = state
    return {"schema": SECRET_VERSION_RETIREMENT, "execution": execution, "executionUid": obj["metadata"]["uid"],
            "attemptNonce": nonce, "executionCompletedAt": completed, "versions": [
                {"environmentVariable": name, "resource": resource, "state": states[resource]}
                for name, resource in consumed.items()]}


def check_secret_version_retirement(receipt):
    proof = receipt.get("secretVersionRetirementProof")
    require(isinstance(proof, dict) and set(proof) == {"schema", "execution", "executionUid", "attemptNonce",
                                                     "executionCompletedAt", "versions"}
            and proof["schema"] == SECRET_VERSION_RETIREMENT
            and all(proof[key] == receipt[key] for key in ("execution", "executionUid", "attemptNonce"))
            and evidence_time(proof["executionCompletedAt"]) == evidence_time(receipt["brokerStreamProof"]["executionCompletedAt"])
            and digest(proof) == receipt.get("secretVersionRetirementProofSha256"),
            "Missing, changed or unrelated rehearsal Secret Manager retirement proof")
    versions = proof["versions"]
    require(isinstance(versions, list) and len(versions) == len(EPHEMERAL_CREDENTIAL_ENV),
            "Missing consumed rehearsal Secret Manager versions")
    resources = set()
    for name, version in zip(EPHEMERAL_CREDENTIAL_ENV, versions):
        require(isinstance(version, dict) and set(version) == {"environmentVariable", "resource", "state"}
                and version["environmentVariable"] == name
                and version["state"] in ("DISABLED", "DESTROYED")
                and staging_secret_version(version["resource"]) == version["resource"]
                and version["resource"] not in resources, "Invalid rehearsal Secret Manager retirement proof")
        resources.add(version["resource"])


def read_credential_version_metadata(resource):
    """Read only the provider name and state of an exact numbered staging secret."""
    resource = staging_secret_version(resource)
    secret, _, version = resource.split("/")[-3:]
    try:
        metadata = parse_evidence_json(subprocess.check_output(
            ["gcloud", "secrets", "versions", "describe", version, "--secret=" + secret,
             "--project=" + PROJECT, "--format=json(name,state)"], timeout=20, stderr=subprocess.DEVNULL))
    except (OSError, ValueError, subprocess.SubprocessError):
        raise HandoffError(f"Credential control metadata unavailable for {resource}") from None
    require(isinstance(metadata, dict) and metadata.get("name") == resource,
            f"Credential control identity mismatch for {resource}")
    return {"name": resource, "state": metadata.get("state")}


def check_credential_controls(pins, retired=(), *, drill_versions=()):
    """Read version metadata only. Provider authentication requires its own rehearsal evidence."""
    expected = {staging_secret_version(f"projects/{STAGING_PROJECT_NUMBER}/secrets/{secret}/versions/{pins[field]}"): ("ENABLED",)
                for secret, field in ((BROKER_UPSTREAM_SECRET, "upstreamVersion"),
                                      (BROKER_ADMIN_SECRET, "brokerAdminVersion"))}
    for item in retired:
        resource = staging_secret_version(item["resource"])
        require(resource not in expected and item["state"] in ("DISABLED", "DESTROYED"),
                "Conflicting rehearsal credential version requirements")
        expected[resource] = ("DESTROYED",) if item["state"] == "DESTROYED" else ("DISABLED", "DESTROYED")
    for name in drill_versions:
        resource = staging_secret_version(name)
        require(resource not in expected, "Conflicting rehearsal credential version requirements")
        expected[resource] = ("DISABLED", "DESTROYED")

    def observe(resource):
        metadata = read_credential_version_metadata(resource)
        require(metadata["state"] in expected[resource],
                f"Credential control changed for {resource}: expected {' or '.join(expected[resource])}")
        return metadata

    # Independent reads share a time budget in the protected handoff.
    with ThreadPoolExecutor(max_workers=len(expected)) as pool:
        return list(pool.map(observe, expected))


def require_separate_ack_drill(ack, receipt):
    require_disposable_execution(receipt.get("execution"))
    require_disposable_execution(ack.get("execution"))
    if receipt.get("attemptNonce") in (A1_FULL, A1_ATTEMPT) or ack.get("attemptNonce") in (A1_FULL, A1_ATTEMPT):
        require(receipt.get("attemptNonce") == A1_FULL and ack.get("attemptNonce") == A1_ATTEMPT,
                "A1 requires its separate full and lost-ack attempts")
    # Both allowed project identifiers address the same regional Cloud Run job.
    require(ack["execution"].rsplit("/", 1)[-1] != receipt["execution"].rsplit("/", 1)[-1],
            "The acknowledgment drill requires a separate Cloud Run execution")
    for key in ("executionUid", "attemptNonce", "draftNumber"):
        left, right = ack.get(key), receipt.get(key)
        if key == "draftNumber":
            valid = all(type(value) is int and value > 0 for value in (left, right))
        else:
            valid = all(isinstance(value, str) and value for value in (left, right))
        require(valid and left != right, f"The acknowledgment drill requires a separate {key}")


def check_forward_isolation_profiles(receipt, decision):
    """Bind both scope-specific profiles to the reviewed mission and signed worker.

    The rehearsal profile is subsequently cryptographically reconstructed and
    verified by verify_execution -> verify_worker_shutdown. Do not treat this
    comparison alone as acceptance.
    """
    candidate_path = Path(__file__).resolve().parents[2] / "infra/mb03/mission-001-forward-candidate.json"
    candidate = parse_evidence_json(candidate_path.read_bytes())
    mission = receipt["missionContract"]["isolationPolicy"]
    rehearsal = receipt["observedContract"]["isolationPolicy"]
    signed_profile = receipt["workerShutdownProof"]["archive"]["value"]["provision"]["payload"]["isolationProfile"]
    require(all(isinstance(value, str) and re.fullmatch(HASH, value)
                for value in (mission, rehearsal, signed_profile)),
            "Malformed scope-specific isolation profile")
    require(mission == candidate["missionIsolationProfile"] == decision["missionIsolationProfile"],
            "Mission isolation profile differs from reviewed forward scope")
    require(rehearsal == signed_profile and rehearsal != mission,
            "Rehearsal isolation profile differs from signed scope or is not distinct")
    # The candidate's worker policy must not change under a controller-only transition.
    for field in ("workerImage", "codexBinary", "model", "modelOrigin", "sandboxTeam",
                  "sandboxProject", "playbookSource", "providerPublicKeySha256", "providerId",
                  "providerAuthorityId"):
        require(decision["deployment"][field] == candidate["deployment"][field],
                "Unreviewed forward worker policy change: " + field)


# These fields deliberately differ across scopes; each value is reconstructed
# from the same immutable implementation and its own approved destination.
FORWARD_SCOPE_PINS = {
    "isolationPolicy": "scopeIsolation",
    "publisherPath": "publicationDestination",
    "verifierPath": "verificationPolicy",
}


def read_pinned_github_file(repository, path, commit, api):
    require(isinstance(commit, str) and re.fullmatch(r"[a-f0-9]{40}", commit),
            "Invalid immutable source commit")
    record = api(f"repos/{repository}/contents/{path}?ref={commit}")
    require(record.get("type") == "file" and record.get("path") == path
            and record.get("encoding") == "base64",
            "Expected immutable GitHub file: " + path)
    encoded = record.get("content")
    require(isinstance(encoded, str) and 0 < len(encoded) <= 2 * 1024 * 1024,
            "Missing or oversized GitHub file: " + path)
    raw = base64.b64decode("".join(encoded.splitlines()), validate=True)
    blob = hashlib.sha1(b"blob " + str(len(raw)).encode() + b"\0" + raw).hexdigest()
    require(blob == record.get("sha"), "GitHub blob identity mismatch: " + path)
    return raw, blob


def derive_forward_publication_policies(core_commit, attempt, api=gh_json):
    """Read-only reconstruction for a forward v2 receipt.

    This binds source and destination policies, not future mission CI success.
    Image-to-source provenance remains a separate protected rollout requirement.
    """
    root = Path(__file__).resolve().parents[2]
    candidate = parse_evidence_json((root / "infra/mb03/mission-001-forward-candidate.json").read_bytes())
    require(candidate["executionAuthorized"] is False, "Unexpected candidate authority")
    destination = attempt_destination(attempt)
    publisher_paths = (
        "pbos/production-runtime/fenced-playbook-pr-executor.ts",
        "pbos/production-runtime/github-app-playbook-pr-api.ts",
        "pbos/production-runtime/hosted-forward-continuation.ts",
        "pbos/production-runtime/hosted-playbook-codex-composition.ts",
        "pbos/production-runtime/rehearsal-destination.ts",
    )
    verifier_paths = (
        "pbos/master-builder/independent-disposable-verifier.ts",
        "pbos/tools/mb03-verify-terminal-delivery.ts",
        "pbos/production-runtime/forward-host-observation.ts",
        "pbos/tools/mb03-protected-playbook-codex.ts",
        "containers/mb03-controller/rehearsal_gate.py",
        "pbos/production-runtime/rehearsal-fixture.json",
        "infra/mb03/mission-001-forward-candidate.json",
    )
    def source_pins(paths):
        result = {}
        for path in paths:
            raw, blob = read_pinned_github_file(REPO, path, core_commit, api)
            require((root / path).read_bytes() == raw,
                    "Local implementation differs from reviewed source: " + path)
            result[path] = {"blob": blob, "sha256": hashlib.sha256(raw).hexdigest()}
        return result

    publisher = source_pins(publisher_paths)
    verifier = source_pins(verifier_paths)
    mission_repo = candidate["repository"]
    mission_base = candidate["publication"]["candidatePublicationBase"]
    mission_root = "repos/" + mission_repo
    require(api(mission_root).get("id") == 1273877600, "Mission repository identity mismatch")
    fixture_root = "repos/" + FIXTURE_REPO
    fixture = api(fixture_root)
    require(fixture.get("id") == FIXTURE_ID and fixture.get("private") is True,
            "Disposable repository identity mismatch")
    verify_fixture_ref(mission_root, "main", mission_base, api)
    verify_fixture_ref(fixture_root, destination.base_ref, destination.base_sha, api)

    mission_workflow = ".github/workflows/ci.yml"
    raw, _ = read_pinned_github_file(mission_repo, mission_workflow, mission_base, api)
    mission_workflow_sha = hashlib.sha256(raw).hexdigest()
    require(mission_workflow_sha == "d48ef5d104a49e2a50d6357214c81c8295390d747ba36890bcc8304839777215",
            "Mission CI policy changed")
    fixture_raw, fixture_blob = read_pinned_github_file(FIXTURE_REPO, CI_FILE, destination.base_sha, api)
    require(fixture_blob == destination.workflow_blob, "Disposable CI policy changed")
    for repository, workflow_id, workflow_path in (
            (mission_root, 327448423, mission_workflow),
            (fixture_root, CI_WORKFLOW_ID, CI_FILE)):
        workflow = api(f"{repository}/actions/workflows/{workflow_id}")
        require(workflow.get("id") == workflow_id and workflow.get("path") == workflow_path
                and workflow.get("state") == "active", "Reviewed CI workflow inactive or changed")

    mission_scope = {"repository": mission_repo, "repositoryId": 1273877600,
                     "baseRef": "main", **candidate["publication"]}
    fixture_scope = {"repository": FIXTURE_REPO, "repositoryId": FIXTURE_ID,
                     "baseRef": destination.base_ref, "candidatePublicationBase": destination.base_sha,
                     "branch": destination.branch, "expectedHeadTree": destination.output_tree,
                     "path": candidate["publication"]["path"],
                     "contentSha256": hashlib.sha256(b"# Disposable MB-03 worker edit verified\n").hexdigest()}
    mission_ci = {"workflowId": 327448423, "workflowPath": mission_workflow,
                  "workflowSha256": mission_workflow_sha, "event": "workflow_dispatch",
                  "requiredJobs": ["Dependency security audit", "validate"]}
    fixture_ci = {"workflowId": CI_WORKFLOW_ID, "workflowPath": CI_FILE,
                  "workflowSha256": hashlib.sha256(fixture_raw).hexdigest(),
                  "event": "workflow_dispatch", "requiredJobs": ["Verify exact disposable proposal"]}

    def policy(scope, ci):
        return {"publisherPath": digest({"schema": "pbos.mb03.publisher-policy.v1",
                                         "implementation": publisher, "scope": scope}),
                "verifierPath": digest({"schema": "pbos.mb03.verifier-policy.v1",
                                        "implementation": verifier, "scope": scope, "ci": ci})}

    return {"mission": policy(mission_scope, mission_ci),
            "rehearsal": policy(fixture_scope, fixture_ci)}


def check_forward_publication_policies(receipt, decision):
    policies = derive_forward_publication_policies(decision["coreCommit"], receipt["attemptNonce"])
    for name, contract in (("mission", receipt["missionContract"]), ("rehearsal", receipt["observedContract"])):
        for field, expected in policies[name].items():
            require(contract[field] == expected, "Forward " + name + " policy differs: " + field)


def check(packet, review, current, now, *, forward_decision=None,
          independently_observed_parity=None):
    receipt = packet["receipt"]
    forward = forward_decision is not None
    require(not forward or isinstance(independently_observed_parity, dict),
            "Forward rehearsal requires independently observed parity evidence")
    require(forward or independently_observed_parity is None,
            "Forward parity requires external decision")
    schema = ("pbos.mb03.disposable-rehearsal.forward.v2" if forward
              else "pbos.mb03.disposable-rehearsal.v1")
    require(receipt["schema"] == schema and
            receipt["missionId"] == "MB03-MISSION-001", "Rehearsal receipt scope mismatch")
    require(receipt["status"] == "PASS", "Rehearsal receipt does not record PASS")
    require(review["id"] == packet["reviewComment"] and review["issue_url"] == ISSUE and
            review["user"]["id"] == REVIEWER and review["body"].strip() ==
            "Independently verified MB-03 rehearsal PASS " + digest(receipt),
            "Independent review of this exact rehearsal receipt is missing or changed")
    execution = receipt["execution"]
    require_disposable_execution(execution)
    require(set(receipt["checks"]) == CHECKS, "Missing required rehearsal evidence")
    for name, evidence in receipt["checks"].items():
        require(evidence["execution"] == execution and re.fullmatch(HASH, evidence["evidenceSha256"]),
                f"Missing or unrelated rehearsal evidence for {name}")
    ack = receipt.get("lostAcknowledgmentProof")
    require(isinstance(ack, dict) and digest(ack) == receipt.get("lostAcknowledgmentEvidenceSha256"),
            "Missing or changed lost acknowledgment drill proof")
    require_separate_ack_drill(ack, receipt)
    require(exact_integer(receipt["draftCount"], 1) and exact_integer(receipt["changedFileCount"], 1) and
            re.fullmatch(r"[a-f0-9]{40}", receipt["draftHead"]) and receipt["checkoutSha"] == receipt["draftHead"],
            "Exact draft, changed file, or checked-out commit mismatch")
    planned, observed = receipt["missionContract"], receipt["observedContract"]
    require(set(planned) == set(observed) == PATH_PINS | set(SUBSTITUTIONS),
            "Rehearsal comparison has missing or unknown fields")
    require("controllerEntrypoint" in current and "rehearsalControllerEntrypoint" in current,
            "Missing deployed controllerEntrypoint or derived rehearsal entrypoint")
    require(planned["controllerEntrypoint"] == current["controllerEntrypoint"] and
            observed["controllerEntrypoint"] == current["rehearsalControllerEntrypoint"],
            "Rehearsal controllerEntrypoint differs beyond the authorization mode")
    scope_pins = {}
    if forward:
        from forward_parity import controller_scope
        check_forward_parity_bindings(packet, forward_decision, independently_observed_parity)
        scope_pins = {**FORWARD_SCOPE_PINS, **controller_scope(current, planned, observed)}
    for field in PATH_PINS:
        if field in scope_pins:
            continue
        require(isinstance(planned[field], str) and planned[field] and observed[field] == planned[field],
                f"Rehearsal path mismatch: {field}")
        if field in current:
            require(planned[field] == current[field], f"Rehearsal deployment changed: {field}")
    require(observed["upstreamVersion"] == "3", "Unreviewed upstream secret version")
    differences = []
    substitutions = {**SUBSTITUTIONS, **scope_pins}
    for field, kind in sorted(substitutions.items()):
        require(isinstance(planned[field], str) and planned[field] and isinstance(observed[field], str)
                and observed[field] and planned[field] != observed[field], f"Disposable scope not isolated: {field}")
        differences.append({"field": field, "kind": kind, "mission": planned[field], "test": observed[field]})
    require(receipt["differences"] == differences, "Unapproved or incomplete rehearsal-to-mission differences")
    issued, expires = evidence_time(receipt["verifiedAt"]), evidence_time(receipt["expiresAt"])
    require(issued <= now < expires, "Rehearsal receipt expired or not yet valid")
    expected = receipt["plannedDeployment"]
    require("controllerRuntimePolicySha256" in expected, "Rehearsal receipt is missing the reviewed controller runtime policy")
    require(set(expected) == set(current), "Rehearsal deployment pins incomplete")
    for field in current:
        require(expected[field] == current[field], f"Rehearsal deployment changed: {field}")
    check_broker_stream_receipt(receipt)
    require(shutdown_digest(receipt.get("workerShutdownProof")) == receipt["checks"]["workerShutdown"]["evidenceSha256"]
            and digest(receipt["workerShutdownProof"]["archive"]) == receipt["checks"]["workerEdit"]["evidenceSha256"],
            "Worker shutdown evidence differs from the reviewed worker archive or disposal digest")
    check_secret_version_retirement(receipt)


FIXTURE_REPO = "sgwalton87/mb03-staging-rehearsal"
FIXTURE_ID = 1481857849
FIXTURE_BASE = "9546f69fc79905f636958fd6f6d96b0a1925bd1a"
CI_FILE = ".github/workflows/verify-disposable-edit.yml"
CI_BLOB = "b2db3c1392c64390930542ee684094765ab73984"


def describe_execution(name):
    try:
        return parse_evidence_json(subprocess.check_output(["gcloud", "run", "jobs", "executions", "describe", name,
            "--project", PROJECT, "--region", REGION, "--format=json"], timeout=20, stderr=subprocess.DEVNULL))
    except HandoffError:
        raise
    except (OSError, ValueError, subprocess.SubprocessError):
        raise HandoffError(f"Cannot read disposable Cloud Run execution {name}") from None


def exact_integer(value, expected):
    return type(value) is int and type(expected) is int and value == expected


def exact_count(value, expected):
    return exact_integer(value, expected) or (isinstance(value, str) and value == str(expected))


def completed_rehearsal_execution(execution, obj):
    require_disposable_execution(execution)
    resource = execution.split("/")
    job_name, name = resource[-3], resource[-1]
    meta, spec, status = obj["metadata"], obj["spec"], obj["status"]
    labels = meta["labels"]
    require(obj["kind"] == "Execution" and meta["namespace"] == "211508256780" and meta["name"] == name
            and labels["cloud.googleapis.com/location"] == REGION and labels["run.googleapis.com/job"] == job_name
            and valid_uid(meta.get("uid")),
            "Disposable execution resource or UID mismatch")
    require(exact_count(spec.get("taskCount"), 1) and exact_count(spec.get("parallelism"), 1)
            and exact_count(status.get("succeededCount"), 1) and exact_count(spec["template"]["spec"].get("maxRetries"), 0)
            and all(exact_count(status.get(k, 0), 0) for k in ("failedCount", "cancelledCount", "retriedCount", "runningCount"))
            and [c["status"] for c in status["conditions"] if c["type"] == "Completed"] == ["True"]
            and evidence_time(status["startTime"]) <= evidence_time(status["completionTime"]),
            "Disposable execution did not complete once")
    return status["startTime"], status["completionTime"]


def require_rehearsal_execution_mode(container, nonce):
    args = container["args"]
    require(isinstance(args, list) and args and args[-1] == REHEARSAL_CONTROLLER_MODE,
            "Executed controller command or arguments changed")
    require(isinstance(nonce, str) and re.fullmatch(ATTEMPT_ID, nonce)
            and literal_env(container, "PBOS_REHEARSAL_STORAGE_ID") == nonce,
            "Executed rehearsal nonce differs from the attested attempt")
    require(literal_env(container, "PBOS_REHEARSAL_EXECUTION_APPROVED") == "true",
            "Disposable execution lacks explicit rehearsal authorization")
    if nonce in (A1_FULL, A1_ATTEMPT):
        flags = [entry for entry in container["env"] if entry["name"] == "PBOS_REHEARSAL_DRAFT_ACK_DRILL"]
        require(flags == ([{"name": "PBOS_REHEARSAL_DRAFT_ACK_DRILL", "value": "withhold-one-create-response"}]
                          if nonce == A1_ATTEMPT else []), "A1 attempt and execution mode differ")
    mission_authority = {"PBOS_SUCCESSOR_OWNER_NONCE", "PBOS_RECOVERY_APPROVAL_JSON",
                         "PBOS_GITHUB_APP_WRITER_GRANT_JSON", "PBOS_GITHUB_APP_INSTALLATION_TOKEN"}
    require(literal_env(container, "PBOS_MISSION_EXECUTION_APPROVED") == "false" and
            all(entry["name"] not in mission_authority for entry in container["env"]),
            "Disposable execution carries Mission 001 execution authority")


def check_controller_image(container, expected, index):
    require(re.fullmatch(r"us-west1-docker\.pkg\.dev/pbos-genesis-staging/pbos-executor/mb03-playbook-controller@sha256:[0-9a-f]{64}", expected),
            "Unpinned staging rehearsal controller image")
    if container["image"] != expected:
        require(isinstance(index, str) and 0 < len(index) <= 1024 * 1024,
                "Missing reviewed registry index for executed controller image")
        try:
            resolver = runpy.run_path(str(Path(__file__).with_name("verify-existing-readiness.py")))["execution_image_from_index"]
            child = resolver(expected, base64.b64decode(index, validate=True))
        except (ValueError, KeyError, TypeError) as exc:
            raise HandoffError("Executed controller image index is invalid or differs from its pin") from exc
        require(container["image"] == child, "Executed controller image differs from verified Linux image")


def full_credential_versions(receipt, obj, container, started, completed):
    summary = receipt.get("a1Retrospective")
    if receipt["attemptNonce"] != A1_FULL:
        require(summary is None and receipt["attemptNonce"] != A1_ATTEMPT,
                "Unexpected A1 evidence on a historical full execution")
        return execution_credential_versions(obj, container)
    resource = receipt["execution"]
    entry, result = rehearsal_stdout_marker(drill_stdout(resource, obj),
        "pbos.mb03.disposable-rehearsal-result.v1", "REHEARSAL_DRAFT_PUBLISHED",
        resource.rsplit("/", 1)[-1], started, completed)
    proof = receipt["brokerStreamProof"]
    require(result.get("execution") == resource and result.get("attemptNonce") == A1_FULL
            and result.get("status") == "REHEARSAL_DRAFT_PUBLISHED"
            and result.get("stopReason") == "INDEPENDENT_VERIFICATION_REQUIRED"
            and result.get("certificationGranted") is False and result.get("missionExecutionAuthorized") is False
            and "draftAckDrill" not in result and digest(result) == proof["controllerResultSha256"]
            and result.get("workerEvidenceSha256") == proof["workerEvidenceSha256"]
            and result.get("executionStartedAt") == proof["executionStartedAt"]
            and evidence_time(started) <= evidence_time(result["executionStartedAt"]) <= evidence_time(entry["timestamp"])
            and controller_publication(result, container) == proof["publication"],
            "A1 full output does not match the reviewed broker and draft evidence")
    check_a1_retrospective(summary, result, obj, started, completed)
    require(evidence_time(summary["originalCollectionAt"]) <= evidence_time(receipt["verifiedAt"]),
            "A1 retrospective collected after independent verification")
    return a1_credential_versions(summary)


def verify_execution(receipt, read=describe_execution):
    # check() has already bound this full resource to the independently reviewed packet.
    execution = receipt["execution"]
    require_disposable_execution(execution)
    resource = execution.split("/")
    job_name, name = resource[-3], resource[-1]
    obj = read(name)
    started, completed = completed_rehearsal_execution(execution, obj)
    meta, spec = obj["metadata"], obj["spec"]
    labels = meta["labels"]
    task = spec["template"]["spec"]
    require(controller_runtime_policy_sha(meta, task) == receipt["plannedDeployment"].get("controllerRuntimePolicySha256"),
            "Executed controller runtime policy differs from the signed staging job")
    require(meta["uid"] == receipt["executionUid"] and labels["run.googleapis.com/jobUid"] == receipt["executionJobUid"]
            and receipt["executionJobUid"] != receipt["plannedDeployment"]["jobUid"]
            and valid_uid(receipt["executionJobUid"]) and valid_generation(receipt["executionJobGeneration"])
            and labels["run.googleapis.com/jobGeneration"] == receipt["executionJobGeneration"],
            "Disposable execution resource, UID or generation mismatch")
    require(evidence_time(completed) <= evidence_time(receipt["verifiedAt"]),
            "Disposable execution did not complete once before attestation")
    require(evidence_time(started) <= evidence_time(receipt["executionStartedAt"]) <= evidence_time(completed),
            "Recorded controller start is outside the provider execution window")
    contract = receipt["observedContract"]
    container, = task["containers"]
    require(reviewed_playbook_source(container) == receipt["plannedDeployment"]["playbookSource"],
            "Executed Playbook source differs from the planned deployment")
    planned_storage = receipt["plannedDeployment"]["storageBindings"]
    observed_storage = storage_bindings(task)
    verify_isolated_storage(planned_storage, observed_storage)
    verify_write_routes(job_name, task, observed_storage)
    for key in ("stateDestination", "evidenceDestination"):
        require(planned_storage[key] == receipt["missionContract"][key] and observed_storage[key] == contract[key],
                f"Rehearsal receipt differs from Cloud Run mount: {key}")
    require(receipt["executionStorageBindings"] == observed_storage, "Attested disposable storage bindings differ")
    require(task["serviceAccountName"] == contract["controllerIdentity"], "Executed controller identity changed")
    args = container["args"]
    require(isinstance(args, list) and args and args[-1] == REHEARSAL_CONTROLLER_MODE and
            digest({"command": container["command"], "args": args}) == contract["controllerEntrypoint"],
            "Executed controller command or arguments changed")
    expected = contract["controllerImage"]
    check_controller_image(container, expected, receipt.get("controllerIndexBase64"))
    require_rehearsal_execution_mode(container, receipt.get("attemptNonce"))
    require(all(entry["name"] != "PBOS_REHEARSAL_DRAFT_ACK_DRILL" for entry in container["env"]),
            "Full-chain execution used the acknowledgment drill override")
    require(literal_env(container, "PBOS_REHEARSAL_STATE_SHA256") == receipt["seedStateSha256"],
            "Executed rehearsal seed state digest differs from the reviewed receipt")
    require(rehearsal_neon_binding(container) == receipt["brokerStreamProof"].get("neonBinding", LEGACY_NEON_BINDING),
            "Executed rehearsal Neon database, branch, endpoint or role differs from the reviewed receipt")
    for field, name in CONTROLLER_ENV_PINS.items():
        require(literal_env(container, name) == contract[field],
                f"Executed rehearsal configuration differs: {field}")
    require_broker_admin_reference(container, receipt["plannedDeployment"]["brokerAdminVersion"], cloud_run_secret_aliases(obj))
    require(evidence_time(receipt["brokerStreamProof"]["executionCompletedAt"]) == evidence_time(completed),
            "Rehearsal broker stream proof differs from provider execution completion")
    require_executed_writer(receipt.get("writerBotId"), container)
    require(literal_env(container, "PBOS_PROVIDER_AUTHORITY_ID") == receipt["brokerStreamProof"]["providerAuthorityId"],
            "Executed provider authority differs from the worker archive proof")
    retired = receipt["secretVersionRetirementProof"]["versions"]
    require({item["environmentVariable"]: item["resource"] for item in retired} ==
            full_credential_versions(receipt, obj, container, started, completed),
            "Rehearsal Secret Manager retirement proof does not match the executed credential versions")

    for field, env in (("providerPublicKeySha256", "PBOS_PROVIDER_PUBLIC_KEY_SHA256"), ("providerId", "PBOS_PROVIDER_ID"),
                       ("providerAuthorityId", "PBOS_PROVIDER_AUTHORITY_ID")):
        require(receipt["plannedDeployment"][field] == literal_env(container, env),
                "Rehearsal worker shutdown provider differs from the signed deployment")
    require(verify_worker_shutdown(receipt["workerShutdownProof"], receipt["brokerStreamProof"], container, completed)
            == receipt["checks"]["workerShutdown"]["evidenceSha256"], "Executed worker shutdown digest mismatch")


# Tree of FIXTURE_BASE with only the reviewed 100644 document replaced.
FIXTURE_OUTPUT_TREE = "02f46083edff6ae70e76b913b5f8b41cc6aaf7e8"
FIXTURE_BRANCH = "pbos/mission-MB03-MISSION-001"
DRILL_BRANCH = "pbos/mission-MB03-MISSION-001-ack-drill"
CI_WORKFLOW_ID = 439358392


class FixtureDestination(NamedTuple):
    branch: str
    base_ref: str
    base_sha: str
    output_tree: str
    workflow_blob: str


V2_FIXTURE = json.loads((Path(__file__).resolve().parents[2] / "pbos/production-runtime/rehearsal-fixture.json").read_text())


def attempt_destination(attempt, ack_drill=False):
    require(isinstance(attempt, str) and re.fullmatch(ATTEMPT_ID, attempt), "Invalid disposable publication attempt")
    require(V2_FIXTURE["repository"] == FIXTURE_REPO and exact_integer(V2_FIXTURE["repositoryId"], FIXTURE_ID),
            "Disposable fixture repository pin mismatch")
    mode = "ack-drill" if ack_drill else "full"
    return FixtureDestination(f"pbos/rehearsal/{attempt}/{mode}", V2_FIXTURE["baseRef"], V2_FIXTURE["baseSha"],
                              V2_FIXTURE["outputTree"], V2_FIXTURE["workflowBlob"])


# Prior receipts retain their original branch, tree and workflow. Never use these pins for new writes.
def recorded_destination(base_sha, attempt, ack_drill=False):
    if base_sha == FIXTURE_BASE:
        return FixtureDestination(DRILL_BRANCH if ack_drill else FIXTURE_BRANCH, "main", FIXTURE_BASE, FIXTURE_OUTPUT_TREE, CI_BLOB)
    destination = attempt_destination(attempt, ack_drill)
    require(base_sha == destination.base_sha, "Unreviewed disposable publication base")
    return destination


def verify_fixture_ref(root, branch, expected, api):
    ref = api(f"{root}/git/ref/heads/{branch}")
    target = ref.get("object") if isinstance(ref, dict) else None
    require(isinstance(target, dict) and ref.get("ref") == f"refs/heads/{branch}"
            and target.get("type") == "commit" and target.get("sha") == expected,
            f"Disposable Git ref changed or is malformed: {branch}")


def read_fixture_draft(execution, worker_digest, bot_id, api, destination):
    branch = destination.branch
    require_disposable_execution(execution)
    require(exact_integer(bot_id, REHEARSAL_WRITER_BOT_ID) and isinstance(worker_digest, str)
            and re.fullmatch(HASH, worker_digest), "Invalid disposable publication identity")
    root = f"repos/{FIXTURE_REPO}"
    repository = api(root)
    require(isinstance(repository, dict) and exact_integer(repository.get("id"), FIXTURE_ID)
            and repository.get("full_name") == FIXTURE_REPO and repository.get("private") is True
            and repository.get("default_branch") == "main", "Disposable repository identity, visibility or default branch changed")
    drafts = api(root + "/pulls?" + urlencode({"state": "all", "head": "sgwalton87:" + branch, "per_page": 2}))
    require(isinstance(drafts, list) and len(drafts) == 1, "Expected exactly one disposable proposal")
    pr, = drafts
    head = pr["head"]["sha"]
    require(type(pr["number"]) is int and pr["number"] > 0 and pr["draft"] is True and pr["state"] == "open"
            and pr["head"]["repo"]["id"] == pr["base"]["repo"]["id"] == FIXTURE_ID
            and pr["base"]["ref"] == destination.base_ref and pr["base"]["sha"] == destination.base_sha
            and pr["head"]["ref"] == branch and re.fullmatch(r"[a-f0-9]{40}", head),
            "Disposable draft lineage changed")
    expected_body = f"Disposable rehearsal execution {execution}\nWorker evidence SHA-256 {worker_digest}"
    author = pr.get("user") or {}
    require(author.get("id") == bot_id and author.get("type") == "Bot" and pr.get("body") == expected_body,
            "Disposable draft writer, execution or worker evidence mismatch")
    commit = api(f"{root}/git/commits/{head}")
    require(commit["sha"] == head and [parent["sha"] for parent in commit["parents"]] == [destination.base_sha]
            and commit["tree"]["sha"] == destination.output_tree, "Disposable head tree or parent differs from reviewed edit")
    verify_fixture_ref(root, destination.base_ref, destination.base_sha, api)
    verify_fixture_ref(root, branch, head, api)
    return pr["number"], head


def verify_fixture_workflow(head, api, destination):
    root = f"repos/{FIXTURE_REPO}"
    workflow = api(f"{root}/actions/workflows/{CI_WORKFLOW_ID}")
    require(isinstance(workflow, dict) and workflow.get("id") == CI_WORKFLOW_ID
            and workflow.get("path") == CI_FILE and workflow.get("state") == "active",
            "Pinned disposable workflow is missing, changed or inactive")
    for commit in (destination.base_sha, head):
        file = api(f"{root}/contents/{CI_FILE}?ref={commit}")
        require(isinstance(file, dict) and file.get("type") == "file"
                and file.get("path") == CI_FILE and file.get("sha") == destination.workflow_blob,
                "Disposable checkout workflow changed")


def find_fixture_ci(head, api, destination):
    root = f"repos/{FIXTURE_REPO}"
    query = urlencode({"head_sha": head, "branch": destination.branch, "event": "workflow_dispatch", "per_page": 2})
    listing = api(f"{root}/actions/workflows/{CI_WORKFLOW_ID}/runs?{query}")
    runs = listing["workflow_runs"]
    require(type(listing["total_count"]) is int and isinstance(runs, list)
            and listing["total_count"] == len(runs) <= 1, "No unique CI candidate in exact-head inventory")
    if not runs:
        return None
    run, = runs
    require(type(run["id"]) is int and run["id"] > 0 and run["repository"]["id"] == FIXTURE_ID
            and run["head_sha"] == head and run["head_branch"] == destination.branch and run["workflow_id"] == CI_WORKFLOW_ID
            and run["event"] == "workflow_dispatch" and run["path"] == CI_FILE, "Unrelated CI candidate")
    return run


def inspect_fixture_ci(execution, worker_digest, bot_id, api=gh_json, *, destination=None):
    """Recover a candidate run ID by reading GitHub when a dispatch acknowledgment is unavailable."""
    execution = canonical_rehearsal_execution(execution)
    if destination is None:
        destination = recorded_destination(FIXTURE_BASE, None)
    number, head = read_fixture_draft(execution, worker_digest, bot_id, api, destination)
    verify_fixture_workflow(head, api, destination)
    run = find_fixture_ci(head, api, destination)
    require(read_fixture_draft(execution, worker_digest, bot_id, api, destination) == (number, head),
            "Disposable draft changed during CI discovery")
    if run is None:
        inputs = {"expected_head": head, "expected_base": destination.base_sha}
        if destination.base_sha != FIXTURE_BASE:
            _, _, attempt, mode = destination.branch.split("/")
            inputs.update(expected_attempt=attempt, rehearsal_mode=mode)
        return {"status": "NO_CI_RUN_VISIBLE", "draftNumber": number, "draftHead": head,
                "workflow": {"repository": FIXTURE_REPO, "id": CI_WORKFLOW_ID, "ref": destination.branch,
                             "inputs": inputs}}
    return {"status": "CI_RUN_LOCATED", "draftNumber": number, "draftHead": head, "ciRunId": run["id"],
            "runStatus": run["status"], "conclusion": run["conclusion"]}


def require_fixture_ci_steps(job):
    # CI_BLOB pins a checkout followed by the shell step which checks HEAD, parent, diff and bytes.
    names = ("Run actions/checkout@11d5960a326750d5838078e36cf38b85af677262", "Run set -euo pipefail")
    steps = job.get("steps")
    message = "Missing or unsuccessful pinned checkout and edit verification steps"
    require(isinstance(steps, list) and all(isinstance(step, dict) for step in steps), message)
    last = 0
    for name in names:
        matches = [step for step in steps if step.get("name") == name]
        require(len(matches) == 1, message)
        step, = matches
        number = step.get("number")
        require(step.get("status") == "completed" and step.get("conclusion") == "success"
                and type(number) is int and number > last, message)
        last = number


def verify_github(receipt, api=gh_json):
    head, run_id = receipt["draftHead"], receipt["ciRunId"]
    require(type(run_id) is int and run_id > 0 and receipt["observedContract"]["repositoryId"] == str(FIXTURE_ID)
            and receipt["missionContract"]["repositoryId"] == "1273877600", "GitHub rehearsal target mismatch")
    identity = (receipt["execution"], receipt["checks"]["workerEdit"]["evidenceSha256"], receipt["writerBotId"])
    base = receipt["brokerStreamProof"]["publication"].get("fixtureBaseSha", FIXTURE_BASE)
    destination = recorded_destination(base, receipt["attemptNonce"])
    published = read_fixture_draft(*identity, api, destination)
    require(exact_integer(receipt["draftNumber"], published[0]) and published[1] == head, "Disposable draft lineage changed")
    verify_fixture_workflow(head, api, destination)
    root = f"repos/{FIXTURE_REPO}"
    endpoint = f"{root}/actions/runs/{run_id}"
    run = api(endpoint)
    require(exact_integer(run["id"], run_id) and exact_integer(run["repository"]["id"], FIXTURE_ID) and run["event"] == "workflow_dispatch"
            and run["workflow_id"] == CI_WORKFLOW_ID and run["path"] == CI_FILE and run["head_sha"] == head
            and run["head_branch"] == destination.branch and run["status"] == "completed" and run["conclusion"] == "success"
            and exact_integer(receipt["ciRunAttempt"], run["run_attempt"]) and run["run_attempt"] > 0, "Disposable exact-head CI mismatch")
    jobs = api(f"{root}/actions/runs/{run_id}/attempts/{run['run_attempt']}/jobs")
    require(exact_integer(jobs["total_count"], 1) and len(jobs["jobs"]) == 1 and jobs["jobs"][0]["name"] == "Verify exact disposable proposal"
            and jobs["jobs"][0]["conclusion"] == "success" and jobs["jobs"][0]["status"] == "completed"
            and exact_integer(jobs["jobs"][0]["run_id"], run_id) and exact_integer(jobs["jobs"][0]["run_attempt"], run["run_attempt"])
            and jobs["jobs"][0]["head_sha"] == head, "Missing exact checkout verification job")
    require_fixture_ci_steps(jobs["jobs"][0])
    created, completed = run.get("created_at"), jobs["jobs"][0].get("completed_at")
    require(isinstance(created, str) and isinstance(completed, str)
            and evidence_time(receipt["executionStartedAt"]) <= evidence_time(created) <= evidence_time(completed) <= evidence_time(receipt["verifiedAt"]),
            "Disposable exact-head CI is outside the rehearsal receipt window")
    fields = ("id", "head_sha", "run_attempt", "status", "conclusion", "created_at")
    discovered = find_fixture_ci(head, api, destination)
    require(discovered is not None and all(type(discovered.get(k)) is type(run[k]) and discovered[k] == run[k] for k in fields),
            "Reviewed CI attempt differs from exact-head inventory")
    latest = api(endpoint)
    require(all(type(latest.get(k)) is type(run[k]) and latest[k] == run[k] for k in fields),
            "Disposable CI attempt changed during verification")
    require(read_fixture_draft(*identity, api, destination) == published, "Disposable draft changed during CI verification")


def drill_stdout(execution, obj, *, timeout=25):
    require_disposable_execution(execution)
    name = execution.rsplit("/", 1)[-1]
    started, completed = completed_rehearsal_execution(execution, obj)
    query = (f'timestamp >= "{started}" AND timestamp <= "{completed}" AND resource.type="cloud_run_job" AND resource.labels.job_name="{REHEARSAL_JOB}" '
             f'AND resource.labels.location="{REGION}" AND labels."run.googleapis.com/execution_name"="{name}" '
             f'AND logName="projects/{PROJECT}/logs/run.googleapis.com%2Fstdout"')
    try:
        return parse_evidence_json(subprocess.check_output(["gcloud", "logging", "read", query,
            "--project=" + PROJECT, "--order=asc", "--limit=1001", "--format=json"],
            timeout=timeout, stderr=subprocess.DEVNULL))
    except (OSError, ValueError, subprocess.SubprocessError):
        raise HandoffError("Cannot read the staging draft acknowledgment drill stdout") from None


def a1_credential_versions(summary):
    resources = []
    for key, secret in (("writerRef", "mb03-rehearsal-writer-grant"), ("sandboxRef", "mb03-rehearsal-vercel-token")):
        ref = summary.get(key)
        require(isinstance(ref, str) and re.fullmatch(rf"projects/{PROJECT}/secrets/{secret}/versions/{SECRET_VERSION}", ref),
                "A1 requires the exact numbered rehearsal credential references")
        resources.append(staging_secret_version(ref))
    return dict(zip(EPHEMERAL_CREDENTIAL_ENV, resources))


def check_a1_retrospective(summary, result, obj, started, completed):
    """Bind the independent reader's summary to first-party controller output.

    A summary supplied to inspection cannot authorize a run. The reviewer must
    acquire it independently and bind the entire drill record in the reviewed hash.
    """
    container, = obj["spec"]["template"]["spec"]["containers"]
    require(not container.get("envFrom") and not any(e["name"] in EPHEMERAL_CREDENTIAL_ENV for e in container["env"]),
            "A1 cannot use mounted rehearsal credentials")
    require(result["draft"].get("baseSha") == attempt_destination(result["attemptNonce"], result["attemptNonce"] == A1_ATTEMPT).base_sha,
            "A1 requires the attempt-scoped draft destination")
    fields = {"schema", "manifestSha256", "packageSha256", "execution", "executionUid", "operation",
              "writerRef", "sandboxRef", "taskSha256", "generation", "image", "correlation", "revoked",
              "nonceConsumed", "leaseActive", "workerEvidenceSha256", "startedAt", "originalCollectionAt", "packageVerified"}
    require(isinstance(summary, dict) and set(summary) == fields
            and summary["schema"] == "pbos.mb03.a1.retrospective-summary.v1",
            "Missing or invalid independent A1 retrospective summary")
    require(summary["correlation"] == "OBSERVED_SUCCEEDED" and summary["revoked"] is False
            and summary["packageVerified"] is True and summary["nonceConsumed"] is True and summary["leaseActive"] is False,
            "A1 admission, completion or lease retirement is unconfirmed")
    require(summary["execution"] == result["execution"] and summary["executionUid"] == obj["metadata"]["uid"]
            and summary["workerEvidenceSha256"] == result["workerEvidenceSha256"]
            and summary["image"] == container["image"] and valid_generation(summary["generation"])
            and summary["generation"] == obj["metadata"]["labels"].get("run.googleapis.com/jobGeneration")
            and isinstance(summary["operation"], str) and re.fullmatch(
                rf"projects/(?:{PROJECT}|{STAGING_PROJECT_NUMBER})/locations/{REGION}/operations/[A-Za-z0-9_-]+", summary["operation"])
            and evidence_time(started) <= evidence_time(summary["startedAt"]) <= evidence_time(completed)
            <= evidence_time(summary["originalCollectionAt"]),
            "A1 retrospective differs from the original Cloud Run execution")
    a1_credential_versions(summary)
    require(all(isinstance(summary[k], str) and re.fullmatch(HASH, summary[k]) and summary[k] != "0" * 64
                for k in ("manifestSha256", "packageSha256", "taskSha256"))
            and result.get("a1Custody") == {"manifestSha256": summary["manifestSha256"],
                                           "packageSha256": summary["packageSha256"],
                                           "credentialRefsSha256": digest([summary["writerRef"], summary["sandboxRef"]])},
            "A1 manifest, signed package or runtime credential source differs from controller output")


def draft_ack_proof(resource, obj, logs, *, a1_summary=None):
    """Derive the public drill record from the executed job and its stdout."""
    started, completed = completed_rehearsal_execution(resource, obj)
    name = resource.rsplit("/", 1)[-1]
    entry, result = rehearsal_stdout_marker(logs, "pbos.mb03.disposable-rehearsal-result.v1",
                                          "REHEARSAL_DRAFT_PUBLISHED", name, started, completed)
    require(evidence_time(started) <= evidence_time(result.get("executionStartedAt")) <= evidence_time(entry["timestamp"])
            and result.get("schema") == "pbos.mb03.disposable-rehearsal-result.v1"
            and result.get("execution") == resource and result.get("status") == "REHEARSAL_DRAFT_PUBLISHED"
            and result.get("stopReason") == "INDEPENDENT_VERIFICATION_REQUIRED"
            and result.get("certificationGranted") is False and result.get("missionExecutionAuthorized") is False,
            "Draft acknowledgment controller result identity, status or time mismatch")
    container, = obj["spec"]["template"]["spec"]["containers"]
    require_rehearsal_execution_mode(container, result.get("attemptNonce"))
    require(literal_env(container, "PBOS_REHEARSAL_DRAFT_ACK_DRILL") == "withhold-one-create-response",
            "Executed configuration did not enable the acknowledgment drill")
    publication = controller_publication(result, container, ack_drill=True)
    trial = result.get("draftAckDrill")
    require(isinstance(trial, dict) and exact_integer(trial.get("createAttempts"), 1)
            and digest(trial.get("recovered")) == digest(result["draft"])
            and result["draft"].get("creationAcknowledgment") == "RECOVERED_BY_READ_BACK",
            "Missing single-create read-back in acknowledgment drill")
    original = trial.get("withheld")
    require(isinstance(original, dict) and exact_integer(original.get("number"), publication["draftNumber"])
            and original.get("head") == publication["draftHead"] and isinstance(original.get("requestId"), str)
            and re.fullmatch(r"[A-Za-z0-9:-]{1,128}", original["requestId"])
            and isinstance(result.get("workerEvidenceSha256"), str) and re.fullmatch(HASH, result["workerEvidenceSha256"]),
            "Withheld GitHub create response differs from the recovered draft")
    if result["attemptNonce"] == A1_ATTEMPT:
        check_a1_retrospective(a1_summary, result, obj, started, completed)
        publication["a1Retrospective"] = a1_summary
    else:
        require(a1_summary is None and "a1Custody" not in result, "A1 evidence cannot substitute for historical credentials")
    return {**publication, "execution": resource, "executionUid": obj["metadata"]["uid"], "attemptNonce": result["attemptNonce"],
            "controllerImage": container["image"], "workerEvidenceSha256": result["workerEvidenceSha256"],
            "createRequestId": original["requestId"], "logInsertId": entry["insertId"], "executionCompletedAt": completed}


def inspect_draft_ack(resource, *, read=describe_execution, logs=drill_stdout, api=gh_json, a1_summary=None):
    resource = canonical_rehearsal_execution(resource)
    obj = read(resource.rsplit("/", 1)[-1])
    proof = draft_ack_proof(resource, obj, logs(resource, obj), a1_summary=a1_summary)
    if "a1Retrospective" in proof:
        for ref in a1_credential_versions(proof["a1Retrospective"]).values():
            require(read_credential_version_metadata(ref)["state"] in ("DISABLED", "DESTROYED"),
                    "A1 credential version remains available")
    destination = recorded_destination(proof.get("fixtureBaseSha", FIXTURE_BASE), proof["attemptNonce"], ack_drill=True)
    number, head = read_fixture_draft(resource, proof["workerEvidenceSha256"], proof["writerBotId"], api, destination)
    require((number, head) == (proof["draftNumber"], proof["draftHead"]),
            "Independent GitHub inventory differs from the recovered draft")
    return proof


def verify_ack_drill(receipt):
    saved = receipt["lostAcknowledgmentProof"]
    resource = saved["execution"]
    # GitHub inventory was captured during independent review. A historical drill's
    # draft may subsequently close. Re-read the immutable execution and original stdout.
    obj = describe_execution(resource.rsplit("/", 1)[-1])
    actual = draft_ack_proof(resource, obj, drill_stdout(resource, obj), a1_summary=saved.get("a1Retrospective"))
    require(digest(actual) == receipt["lostAcknowledgmentEvidenceSha256"]
            and evidence_time(actual["executionCompletedAt"]) <= evidence_time(receipt["verifiedAt"]),
            "Reviewed acknowledgment drill differs from Cloud Run evidence")
    container, = obj["spec"]["template"]["spec"]["containers"]
    contract = receipt["observedContract"]
    task = obj["spec"]["template"]["spec"]
    require(task["serviceAccountName"] == contract["controllerIdentity"]
            and digest({"command": container["command"], "args": container["args"]}) == contract["controllerEntrypoint"],
            "Acknowledgment drill controller identity or command differs from the reviewed rehearsal")
    require(controller_runtime_policy_sha(obj["metadata"], task) == receipt["plannedDeployment"]["controllerRuntimePolicySha256"],
            "Acknowledgment drill controller runtime policy differs from the signed staging job")
    verify_write_routes(REHEARSAL_JOB, task, storage_bindings(task))
    require_separate_ack_drill(actual, receipt)
    check_controller_image(container, contract["controllerImage"], receipt.get("controllerIndexBase64"))
    if "a1Retrospective" in actual:
        summary = actual["a1Retrospective"]
        require(evidence_time(summary["originalCollectionAt"]) <= evidence_time(receipt["verifiedAt"]),
                "A1 retrospective collected after independent verification")
        return a1_credential_versions(summary)
    return execution_credential_versions(obj, container)



def check_forward_decision_binding(decision, packet):
    """Bind an independently verified rehearsal to one external decision.

    This is an evidence-binding check, not execution authority.
    The caller must complete the existing provider verification.
    """
    require(isinstance(decision, dict),
            "Missing external forward decision")
    require(
        decision.get("schema") ==
        "pbos.mb03.forward-deployment-decision.v1",
        "External forward decision schema mismatch")
    require(decision.get("executionAuthorized") is False,
            "Unexpected execution authority")
    require(decision.get("missionId") == "MB03-MISSION-001",
            "External decision mission mismatch")
    require(decision.get("repository") ==
            "sgwalton87/playbook-platform",
            "External decision repository mismatch")

    receipt = packet["receipt"]
    require(receipt["missionId"] == decision["missionId"],
            "Rehearsal mission mismatch")
    require(receipt["status"] == "PASS",
            "Rehearsal has not passed")
    require(
        decision.get("rehearsalReceiptSha256") ==
        digest(receipt),
        "External decision rehearsal digest mismatch")
    require(
        type(decision.get("rehearsalReviewComment")) is int
        and type(packet.get("reviewComment")) is int
        and decision["rehearsalReviewComment"] > 0
        and decision["rehearsalReviewComment"] ==
        packet["reviewComment"],
        "External decision review identity mismatch")
    require(
        decision.get("deployment") ==
        receipt["plannedDeployment"],
        "External decision rehearsal deployment mismatch")




def check_forward_parity_packet(
        packet, independently_observed):
    """Authenticate scope-aware parity without granting authority."""
    from forward_parity import verify_reviewed_forward_parity

    receipt = packet["receipt"]
    parity = receipt.get("forwardParity")
    require(isinstance(parity, dict),
            "Forward rehearsal requires an independently reviewed parity packet")

    require(
        set(parity) == {"record", "reviewComment"},
        "Forward parity packet fields mismatch"
    )

    result = verify_reviewed_forward_parity(
        receipt["missionContract"],
        receipt["observedContract"],
        parity["record"],
        independently_observed,
        parity["reviewComment"],
        deployment=receipt.get("plannedDeployment"),
    )

    require(
        result["missionExecutionAuthorized"] is False
        and result["certificationGranted"] is False,
        "Parity verification granted unexpected authority"
    )

    return result


def check_forward_parity_bindings(packet, decision, independently_observed):
    """Require both authenticated review and independently reconstructed pins."""
    require(isinstance(independently_observed, dict),
            "Forward rehearsal requires independently observed parity evidence")
    check_forward_decision_binding(decision, packet)
    receipt = packet["receipt"]
    require(isinstance(receipt.get("forwardParity"), dict),
            "Forward rehearsal requires an independently reviewed parity packet")
    check_forward_isolation_profiles(receipt, decision)
    check_forward_publication_policies(receipt, decision)
    return check_forward_parity_packet(packet, independently_observed)



def require_passing_rehearsal(
        controller_mode, *, forward_decision=None,
        independently_observed_parity=None):
    try:
        forward = forward_decision is not None
        require((controller_mode == "--forward-continuation") == forward,
                "Forward rehearsal requires its own controller mode and external decision")
        require(not forward or isinstance(independently_observed_parity, dict),
                "Forward rehearsal requires independently observed parity evidence")
        require(forward or independently_observed_parity is None,
                "Forward parity requires external decision")
        packet = load_packet()
        receipt = packet["receipt"]

        if forward_decision is not None:
            check_forward_decision_binding(
                forward_decision, packet)

        number = packet["reviewComment"]
        require(type(number) is int and number > 0, "Missing independent rehearsal review ID")
        review_path = f"repos/{REPO}/issues/comments/{number}"
        check(packet, gh_json(review_path), deployment(controller_mode),
              Decimal(time.time_ns()).scaleb(-9), forward_decision=forward_decision,
              independently_observed_parity=independently_observed_parity)
        verify_execution(receipt)
        verify_github(receipt)
        drill_credentials = verify_ack_drill(receipt)
        check_credential_controls(receipt["plannedDeployment"], receipt["secretVersionRetirementProof"]["versions"],
                                  drill_versions=drill_credentials.values())
        # Recheck both the serving pins and the reviewer’s decision after the provider queries.
        current = deployment(controller_mode)
        check(packet, gh_json(review_path), current,
              Decimal(time.time_ns()).scaleb(-9), forward_decision=forward_decision,
              independently_observed_parity=independently_observed_parity)

        if forward_decision is not None:
            check_forward_decision_binding(
                forward_decision, packet)

    except HandoffError:
        raise
    except (KeyError, TypeError, ValueError, OSError, subprocess.SubprocessError) as exc:
        raise HandoffError("Rehearsal receipt, independent review or live deployment metadata unavailable or malformed") from exc


def public_key_fingerprint(pem):
    match = re.fullmatch(rb"-----BEGIN PUBLIC KEY-----\r?\n([A-Za-z0-9+/=\r\n]+)\r?\n-----END PUBLIC KEY-----", pem.strip())
    require(match is not None, "Expected one Ed25519 SPKI public key only")
    encoded = b"".join(match[1].splitlines())
    try:
        der = base64.b64decode(encoded, validate=True)
    except ValueError:
        raise HandoffError("Invalid public key encoding") from None
    # RFC 8410 Ed25519 SPKI has absent parameters and a 32-byte key in a BIT STRING.
    prefix = bytes.fromhex("302a300506032b6570032100")
    require(der.startswith(prefix) and len(der) == len(prefix) + 32 and base64.b64encode(der) == encoded,
            "Expected canonical Ed25519 SPKI public key")
    return hashlib.sha256(der).hexdigest()


def read_evidence_export(path, maximum):
    require(path.is_file(), "Expected a regular local evidence export")
    with path.open("rb") as source:
        data = source.read(maximum + 1)
    require(0 < len(data) <= maximum, "Local evidence export is empty or too large")
    return data


def read_review_export(path):
    return parse_evidence_json(read_evidence_export(path, 1024 * 1024))


def verify_forward_rehearsal(decision_path, observed_parity_path):
    """Read an external decision wrapper and verify its tracked rehearsal receipt.

    This verifies rehearsal evidence only. It neither authenticates a mission
    signature nor releases the protected controller's execution guard.
    """
    wrapper = read_review_export(decision_path)
    require(isinstance(wrapper, dict) and set(wrapper) == {"decision", "decisionSha256", "status"}
            and wrapper["status"] == "READY_FOR_INDEPENDENT_DECISION_REVIEW",
            "Expected an external forward decision review wrapper")
    decision = wrapper["decision"]
    require(isinstance(decision, dict)
            and decision.get("schema") == "pbos.mb03.forward-deployment-decision.v1"
            and decision.get("executionAuthorized") is False,
            "External forward decision schema or authority mismatch")
    claimed = wrapper["decisionSha256"]
    # Match the TypeScript evidenceJson encoding used by the decision constructor.
    encoded = json.dumps(decision, sort_keys=True, separators=(",", ":"),
                         ensure_ascii=False, allow_nan=False).encode("utf-8")
    require(isinstance(claimed, str) and re.fullmatch(HASH, claimed)
            and hashlib.sha256(encoded).hexdigest() == claimed,
            "External forward decision wrapper digest mismatch")
    require(isinstance(decision.get("coreCommit"), str)
            and re.fullmatch(r"[a-f0-9]{40}", decision["coreCommit"]),
            "External forward decision requires an immutable Core commit")
    observed = read_review_export(observed_parity_path)
    require(isinstance(observed, dict), "Expected independently observed forward parity evidence")
    require_passing_rehearsal("--forward-continuation", forward_decision=decision,
                              independently_observed_parity=observed)
    return {"status": "FORWARD_REHEARSAL_READBACK_VERIFIED", "coreCommit": decision["coreCommit"],
            "decisionSha256": claimed, "rehearsalReceiptSha256": decision["rehearsalReceiptSha256"],
            "missionExecutionAuthorized": False, "certificationGranted": False}


def main(argv=None):
    parser = argparse.ArgumentParser(description="Read-only inspection of disposable rehearsal evidence")
    commands = parser.add_subparsers(dest="operation", required=True)
    inspect = commands.add_parser("inspect-ci", help="Locate the CI run for an existing reviewed disposable draft")
    inspect.add_argument("--execution", required=True)
    inspect.add_argument("--attempt", help="Signed full rehearsal UUID; omit only for the historical fixed branch")
    inspect.add_argument("--worker-sha256", required=True)
    inspect.add_argument("--writer-bot-id", required=True, type=int)
    ack = commands.add_parser("inspect-draft-ack", help="Read an existing disposable loss drill from Cloud Run and GitHub")
    ack.add_argument("--execution", required=True)
    ack.add_argument("--a1-summary", type=Path, help="Independent A1 reader summary only, required for the A1 drill")
    storage = commands.add_parser("inspect-storage", help="Compare deployed GCS mounts and journal before running a rehearsal")
    storage.add_argument("--job", required=True)
    controls = commands.add_parser("inspect-broker-credentials", help="Check the deployed staging broker credential version states without reading payloads")
    controls.add_argument("--controller-mode", choices=("recover-plan-ready", "terminal-successor", "forward-continuation"), required=True)
    deployed = commands.add_parser("verify-deployment-exports", help="Check local Cloud Run controller and serving broker JSON exports")
    deployed.add_argument("--controller-mode", choices=("recover-plan-ready", "terminal-successor", "forward-continuation"), required=True)
    deployed.add_argument("--controller-job", type=Path, required=True)
    deployed.add_argument("--broker-service", type=Path, required=True)
    deployed.add_argument("--broker-revision-export", type=Path, required=True)
    broker = commands.add_parser("verify-broker-stream", help="Prepare a draft proof from local controller, worker archive and broker logs")
    broker.add_argument("--controller-result", type=Path, required=True)
    broker.add_argument("--execution-export", type=Path, required=True)
    broker.add_argument("--worker-archive", type=Path, required=True)
    broker.add_argument("--broker-logs", type=Path, required=True)
    broker.add_argument("--broker-revision", required=True)
    shutdown = commands.add_parser("verify-worker-shutdown", help="Check signed worker lifecycle against local execution exports")
    shutdown.add_argument("--controller-result", type=Path, required=True)
    shutdown.add_argument("--execution-export", type=Path, required=True)
    shutdown.add_argument("--worker-archive", type=Path, required=True)
    shutdown.add_argument("--provider-public-pem", type=Path, required=True)
    retirement = commands.add_parser("verify-secret-version-retirement", help="Prepare proof for local Secret Manager version metadata")
    retirement.add_argument("--a1-summary", type=Path)
    retirement.add_argument("--controller-result", type=Path)
    retirement.add_argument("--execution", required=True)
    retirement.add_argument("--attempt-nonce", required=True)
    retirement.add_argument("--execution-export", type=Path, required=True)
    retirement.add_argument("--secret-version-exports", type=Path, required=True)
    policies = commands.add_parser("inspect-forward-policies", help="Reconstruct forward receipt publication and CI policy pins")
    policies.add_argument("--core-commit", required=True)
    policies.add_argument("--attempt", required=True)
    forward = commands.add_parser("verify-forward-rehearsal", help="Verify the reviewed forward rehearsal against live read-only provider evidence")
    forward.add_argument("--decision", type=Path, required=True)
    forward.add_argument("--observed-parity", type=Path, required=True)
    args = parser.parse_args(argv)
    try:
        if args.operation == "verify-forward-rehearsal":
            print(json.dumps(verify_forward_rehearsal(args.decision, args.observed_parity)))
        elif args.operation == "inspect-forward-policies":
            print(json.dumps({"status": "FORWARD_POLICY_PINS_RECONSTRUCTED",
                              **derive_forward_publication_policies(args.core_commit, args.attempt),
                              "missionExecutionAuthorized": False, "certificationGranted": False}))
        elif args.operation == "inspect-draft-ack":
            proof = inspect_draft_ack(args.execution, a1_summary=read_review_export(args.a1_summary) if args.a1_summary else None)
            print(json.dumps({"lostAcknowledgmentProof": proof, "lostAcknowledgmentEvidenceSha256": digest(proof),
                              "independentReviewRequired": True}))
        elif args.operation == "inspect-storage":
            print(json.dumps(inspect_deployed_storage(args.job)))
        elif args.operation == "inspect-broker-credentials":
            pins = deployment("--" + args.controller_mode)
            versions = check_credential_controls(pins)
            require(deployment("--" + args.controller_mode) == pins, "Staging deployment changed during credential inspection")
            print(json.dumps({"status": "BROKER_SECRET_VERSIONS_ENABLED", "controllerGeneration": pins["jobGeneration"],
                              "brokerRevision": pins["brokerRevision"], "versions": versions, "missionExecutionAuthorized": False}))
        elif args.operation == "verify-deployment-exports":
            print(json.dumps(verify_deployment_exports("--" + args.controller_mode, read_review_export(args.controller_job),
                read_review_export(args.broker_service), read_review_export(args.broker_revision_export))))
        elif args.operation == "inspect-ci":
            destination = attempt_destination(args.attempt) if args.attempt is not None else recorded_destination(FIXTURE_BASE, None)
            print(json.dumps(inspect_fixture_ci(args.execution, args.worker_sha256, args.writer_bot_id, destination=destination)))
        elif args.operation == "verify-broker-stream":
            proof = prepare_broker_stream_proof(read_review_export(args.controller_result),
                read_review_export(args.execution_export), read_evidence_export(args.worker_archive, MAX_WORKER_ARCHIVE),
                read_review_export(args.broker_logs), args.broker_revision)
            print(json.dumps({"status": "BROKER_STREAM_EVIDENCE_PREPARED", "proof": proof, "proofSha256": digest(proof),
                              "independentReviewRequired": True, "missionExecutionAuthorized": False}))
        elif args.operation == "verify-worker-shutdown":
            result = read_review_export(args.controller_result)
            execution = read_review_export(args.execution_export)
            started, completed = completed_rehearsal_execution(result["execution"], execution)
            require(evidence_time(started) <= evidence_time(result["executionStartedAt"]), "Worker start predates execution")
            container, = execution["spec"]["template"]["spec"]["containers"]
            require_rehearsal_execution_mode(container, result["attemptNonce"])
            archive = read_evidence_export(args.worker_archive, MAX_WORKER_ARCHIVE)
            require(hashlib.sha256(archive).hexdigest() == result["workerEvidenceSha256"], "Worker archive byte digest mismatch")
            proof = {"archive": parse_evidence_json(archive), "providerPublicKeyPem": read_evidence_export(args.provider_public_pem, 4096).decode()}
            sha = verify_worker_shutdown(proof, result, container, completed)
            print(json.dumps({"workerShutdownProof": proof, "checks": {"workerShutdown": {"execution": result["execution"],
                              "evidenceSha256": sha}}, "independentReviewRequired": True}))
        elif args.operation == "verify-secret-version-retirement":
            proof = prepare_secret_version_retirement(args.execution, args.attempt_nonce, read_review_export(args.execution_export),
                                                       read_review_export(args.secret_version_exports),
                                                       a1_summary=read_review_export(args.a1_summary) if args.a1_summary else None,
                                                       controller_result=read_review_export(args.controller_result) if args.controller_result else None)
            print(json.dumps({"status": "SECRET_VERSION_RETIREMENT_EVIDENCE_PREPARED", "proof": proof, "proofSha256": digest(proof),
                              "independentReviewRequired": True, "missionExecutionAuthorized": False}))
    except HandoffError as exc:
        parser.exit(1, f"Inspection held: {exc}\n")
    except (KeyError, ValueError, TypeError, IndexError, OSError, subprocess.SubprocessError):
        parser.exit(1, "Inspection held: missing or unreadable provider evidence\n")


if __name__ == "__main__":
    main()
