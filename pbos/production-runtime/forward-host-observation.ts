/** Read-only provider observations for a protected forward continuation.
 * No expected deployment is accepted as an observed deployment. Every invocation
 * reads the current Cloud Run resources and the independently reviewed receipt.
 * This module neither issues authority nor starts or changes an execution.
 */
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { inflateRawSync } from "node:zlib";
import a1Controller from "./mission001-a1-controller.json";
import candidate from "../../infra/mb03/mission-001-forward-candidate.json";
import fixture from "./rehearsal-fixture.json";
import lineage from "../../infra/mb03/mission-001-continuation-review.json";
import { evidenceDigest, evidenceJson, evidenceSha256 } from "../master-builder/remote-attestation";
import { expectedForwardClaim } from "./mission-forward-claim";
import { constructForwardDeploymentDecision, type ForwardDecisionInputs } from "./mission-forward-decision";

type Json = Record<string, any>;
const PROJECT = "pbos-genesis-staging";
const NUMBER = "211508256780";
const REGION = "us-west1";
const JOB = "pbos-mb03-playbook-codex";
const BROKER = "pbos-mb03-model-broker";
const CORE = "sgwalton87/PBOS-CORE";
const CORE_ID = 1321290119;
const OWNER = 294628948;
const REVIEWER = 359396399;
const WORKFLOW = ".github/workflows/mb03-playbook-controller-image.yml";
const IMAGE = "us-west1-docker.pkg.dev/pbos-genesis-staging/pbos-executor/mb03-playbook-controller@sha256:";
const IMAGE_RE = /^us-west1-docker\.pkg\.dev\/pbos-genesis-staging\/pbos-executor\/mb03-playbook-controller@sha256:[a-f0-9]{64}$/;
const RUN_BASE = `https://${REGION}-run.googleapis.com/apis/run.googleapis.com/v1/namespaces/${PROJECT}`;
const SERVICE_BASE = `https://${REGION}-run.googleapis.com/apis/serving.knative.dev/v1/namespaces/${PROJECT}`;
const GH_BASE = `https://api.github.com/repos/${CORE}`;
const MAX_JSON = 8 * 1024 * 1024;
const MAX_ARTIFACT = 1024 * 1024;
const ENV_PINS = {
    workerImage: "PBOS_PLAYBOOK_IMAGE", codexBinary: "PBOS_CODEX_BINARY_SHA256", model: "PBOS_WORKER_MODEL",
    modelOrigin: "PBOS_MODEL_ORIGIN", modelAdminOrigin: "PBOS_MODEL_ADMIN_ORIGIN",
    sandboxProject: "PBOS_VERCEL_SANDBOX_PROJECT_ID", sandboxTeam: "PBOS_VERCEL_SANDBOX_TEAM_ID",
    providerPublicKeySha256: "PBOS_PROVIDER_PUBLIC_KEY_SHA256", providerId: "PBOS_PROVIDER_ID",
    providerAuthorityId: "PBOS_PROVIDER_AUTHORITY_ID", playbookSource: "PBOS_PLAYBOOK_SOURCE_SHA"
} as const;

function same(actual: unknown, expected: unknown, label: string): void {
    assert.ok(isDeepStrictEqual(actual, expected), label);
}
function record(value: unknown, label: string): Json {
    assert.ok(value && typeof value === "object" && !Array.isArray(value), label);
    return value as Json;
}
function one<T>(values: T[], label: string): T {
    assert.ok(Array.isArray(values) && values.length === 1, label);
    return values[0];
}
function positive(value: unknown): string {
    assert.ok((typeof value === "number" && Number.isSafeInteger(value) || typeof value === "string") && /^[1-9][0-9]*$/.test(String(value)), "FORWARD_GENERATION");
    return String(value);
}
function literal(container: Json, name: string): string {
    const entry = one<Json>(container.env.filter((e: Json) => e.name === name), "FORWARD_ENV:" + name);
    same(Object.keys(entry).sort(), ["name", "value"], "FORWARD_ENV:" + name);
    assert.ok(typeof entry.value === "string" && entry.value && entry.value === entry.value.trim(), "FORWARD_ENV:" + name);
    return entry.value;
}
function forwardArgs(value: unknown): string[] {
    assert.ok(Array.isArray(value) && value.length >= 2 && value.every((arg: unknown) => typeof arg === "string" && arg) &&
        ["--recover-plan-ready", "--forward-continuation"].includes(value.at(-1)), "FORWARD_CONTROLLER_MODE");
    // Match writer_handoff.recovery_controller_args. The effective execution
    // mode may be overridden while the stored Job.spec remains independently pinned.
    return [...value.slice(0, -1), "--forward-continuation"];
}
// Match rehearsal_gate.digest's Python ensure_ascii=True serialization.
function digest(value: unknown): string {
    return evidenceDigest(evidenceJson(value).replace(/[\u007f-\uffff]/g,
        character => "\\u" + character.charCodeAt(0).toString(16).padStart(4, "0")));
}
function resource(value: unknown, kind: string, name: string, ready = true): Json {
    const valueRecord = record(value, "FORWARD_RESOURCE");
    const meta = record(valueRecord.metadata, "FORWARD_RESOURCE_METADATA");
    assert.equal(valueRecord.kind, kind, "FORWARD_RESOURCE_KIND");
    assert.equal(meta.name, name, "FORWARD_RESOURCE_NAME");
    assert.equal(meta.namespace, NUMBER, "FORWARD_RESOURCE_PROJECT");
    assert.ok(typeof meta.uid === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(meta.uid), "FORWARD_RESOURCE_UID");
    assert.ok(meta.labels?.["cloud.googleapis.com/location"] === REGION ||
        kind === "Revision" && meta.labels?.["cloud.googleapis.com/location"] === undefined, "FORWARD_RESOURCE_REGION");
    if (ready) {
        same(valueRecord.status.conditions.filter((c: Json) => c.type === "Ready").map((c: Json) => c.status), ["True"], "FORWARD_RESOURCE_NOT_READY");
        if (kind !== "Revision") assert.equal(String(valueRecord.status.observedGeneration), positive(meta.generation), "FORWARD_RESOURCE_RECONCILING");
    }
    return valueRecord;
}
function aliases(obj: Json): Map<string, string> {
    const out = new Map<string, string>();
    for (const meta of [obj.metadata, obj.spec?.template?.metadata ?? {}]) {
        const raw = record(meta.annotations ?? {}, "FORWARD_SECRET_ANNOTATIONS")["run.googleapis.com/secrets"];
        if (raw === undefined) continue;
        assert.ok(typeof raw === "string" && raw.length > 0 && raw.length <= 65536, "FORWARD_SECRET_ALIASES");
        for (const entry of raw.split(",")) {
            const parts = /^([a-zA-Z0-9_-]{1,255}):(projects\/[a-zA-Z0-9-]+\/secrets\/[a-zA-Z0-9_-]{1,255})$/.exec(entry);
            assert.ok(parts, "FORWARD_SECRET_ALIAS");
            const path = parts[2].replace(`projects/${PROJECT}/`, `projects/${NUMBER}/`);
            assert.ok(!out.has(parts[1]) || out.get(parts[1]) === path, "FORWARD_SECRET_ALIAS_CONFLICT");
            out.set(parts[1], path);
        }
    }
    return out;
}
function secret(name: unknown, version: unknown, names: Map<string, string>): string {
    assert.ok(typeof name === "string" && /^[a-zA-Z0-9_-]{1,255}$/.test(name) &&
        typeof version === "string" && /^[1-9][0-9]{0,18}$/.test(version), "FORWARD_SECRET_VERSION");
    const resolved = (names.get(name) ?? `projects/${NUMBER}/secrets/${name}`) + "/versions/" + version;
    assert.match(resolved, /^projects\/211508256780\/secrets\/[a-zA-Z0-9_-]{1,255}\/versions\/[1-9][0-9]{0,18}$/, "FORWARD_SECRET_PROJECT");
    return resolved;
}
function mountedSecret(spec: Json, container: Json, env: string, name: string, names: Map<string, string>): string {
    const path = literal(container, env);
    const refs: {name: string; version: string}[] = [];
    for (const mount of container.volumeMounts) for (const volume of spec.volumes) {
        if (mount.name !== volume.name || !volume.secret) continue;
        for (const item of volume.secret.items) if (mount.mountPath.replace(/\/$/, "") + "/" + item.path === path)
            refs.push({name: volume.secret.secretName, version: item.key});
    }
    const ref = one(refs, "FORWARD_SECRET_MOUNT");
    assert.equal(secret(ref.name, ref.version, names), `projects/${NUMBER}/secrets/${name}/versions/${ref.version}`, "FORWARD_SECRET_NAME");
    return ref.version;
}
function storage(task: Json, container: Json) {
    const out: Json = {};
    for (const [field, path] of [["stateDestination", "/var/lib/pbos-missions"], ["evidenceDestination", "/var/lib/pbos-evidence"]]) {
        const mount = one<Json>(container.volumeMounts.filter((m: Json) => m.mountPath === path), "FORWARD_STORAGE_MOUNT");
        assert.ok(!mount.subPath && !mount.subPathExpr && !container.volumeMounts.some((m: Json) => m.mountPath.startsWith(path + "/")), "FORWARD_STORAGE_SHADOW");
        const volume = one<Json>(task.volumes.filter((v: Json) => v.name === mount.name), "FORWARD_STORAGE_VOLUME").csi;
        assert.equal(volume?.driver, "gcsfuse.run.googleapis.com", "FORWARD_STORAGE_DRIVER");
        const attrs = volume.volumeAttributes;
        assert.match(attrs.bucketName, /^[a-z0-9][a-z0-9.-]+[a-z0-9]$/, "FORWARD_STORAGE_BUCKET");
        const prefixes = (attrs.mountOptions ?? "").split(",").filter((s: string) => s.startsWith("only-dir=")).map((s: string) => s.slice(9));
        assert.ok(prefixes.length <= 1 && prefixes.every((s: string) => /^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/.test(s)), "FORWARD_STORAGE_PREFIX");
        out[field] = "gs://" + attrs.bucketName + (prefixes.length ? "/" + prefixes[0] : "");
    }
    const journal = literal(container, "PBOS_DISPATCH_JOURNAL_BUCKET");
    assert.match(journal, /^[a-z0-9][a-z0-9.-]+[a-z0-9]$/, "FORWARD_JOURNAL_BUCKET");
    out.dispatchJournal = "gs://" + journal;
    same(out, candidate.deployment.storageBindings, "FORWARD_STORAGE_ROUTES");
    return out as typeof candidate.deployment.storageBindings;
}

/** Independently derive the same deployment fields as rehearsal_gate.deployment. */
export function deriveForwardHostDeployment(jobValue: unknown, serviceValue: unknown, revisionValue: unknown): typeof candidate.deployment {
    const job = resource(jobValue, "Job", JOB);
    const service = resource(serviceValue, "Service", BROKER);
    const traffic = one<Json>(service.status.traffic, "FORWARD_BROKER_TRAFFIC");
    assert.equal(traffic.percent, 100, "FORWARD_BROKER_TRAFFIC");
    assert.match(traffic.revisionName, /^pbos-mb03-model-broker-[a-z0-9-]+$/, "FORWARD_BROKER_REVISION");
    const revision = resource(revisionValue, "Revision", traffic.revisionName);
    const task = job.spec.template.spec.template.spec;
    const container = one<Json>(task.containers, "FORWARD_CONTROLLER_CONTAINER");
    assert.ok(Array.isArray(container.command) && container.command.length > 0 && container.command.every((x: unknown) => typeof x === "string" && x), "FORWARD_CONTROLLER_COMMAND");
    const args = forwardArgs(container.args);
    assert.match(container.image, IMAGE_RE, "FORWARD_CONTROLLER_IMAGE");
    const broker = revision.spec;
    const brokerContainer = one<Json>(broker.containers, "FORWARD_BROKER_CONTAINER");
    const brokerAliases = aliases(revision);
    const upstreamVersion = mountedSecret(broker, brokerContainer, "PBOS_MODEL_UPSTREAM_KEY_FILE", "mb03-model-upstream-api-key", brokerAliases);
    const brokerAdminVersion = mountedSecret(broker, brokerContainer, "PBOS_MODEL_BROKER_ADMIN_FILE", "mb03-model-broker-admin-credential", brokerAliases);
    const admin = one<Json>(container.env.filter((entry: Json) => entry.name === "PBOS_MODEL_ADMIN_CREDENTIAL"), "FORWARD_ADMIN_REFERENCE");
    same(Object.keys(admin).sort(), ["name", "valueFrom"], "FORWARD_ADMIN_REFERENCE");
    same(Object.keys(admin.valueFrom), ["secretKeyRef"], "FORWARD_ADMIN_REFERENCE");
    same(Object.keys(admin.valueFrom.secretKeyRef).sort(), ["key", "name"], "FORWARD_ADMIN_REFERENCE");
    assert.equal(secret(admin.valueFrom.secretKeyRef.name, admin.valueFrom.secretKeyRef.key, aliases(job)),
        `projects/${NUMBER}/secrets/mb03-model-broker-admin-credential/versions/${brokerAdminVersion}`, "FORWARD_ADMIN_REFERENCE");
    const pins = Object.fromEntries(Object.entries(ENV_PINS).map(([field, name]) => [field, literal(container, name)]));
    for (const field of ["model", "modelOrigin", "modelAdminOrigin"] as const)
        assert.equal(literal(brokerContainer, ENV_PINS[field]), pins[field], "FORWARD_BROKER_MODEL");
    assert.equal(pins.playbookSource, candidate.originalSource, "FORWARD_SOURCE");
    const annotations = record(job.spec.template.metadata?.annotations, "FORWARD_RUNTIME_ANNOTATIONS");
    assert.equal(annotations["run.googleapis.com/execution-environment"], "gen2", "FORWARD_RUNTIME_ENVIRONMENT");
    const runtime: Json = {};
    for (const key of ["run.googleapis.com/execution-environment", "run.googleapis.com/vpc-access-connector", "run.googleapis.com/vpc-access-egress", "run.googleapis.com/network-interfaces"]) {
        if (!(key in annotations)) continue;
        assert.ok(typeof annotations[key] === "string" && annotations[key].trim(), "FORWARD_RUNTIME_ANNOTATION");
        runtime[key] = annotations[key];
    }
    if ("run.googleapis.com/network-interfaces" in runtime) {
        runtime["run.googleapis.com/network-interfaces"] = JSON.parse(runtime["run.googleapis.com/network-interfaces"]);
        const interfaces = runtime["run.googleapis.com/network-interfaces"];
        assert.ok(Array.isArray(interfaces) && interfaces.length && interfaces.every((v: unknown) => Object.keys(record(v, "FORWARD_NETWORK_INTERFACES")).length), "FORWARD_NETWORK_INTERFACES");
    }
    const settings = Object.fromEntries(["resources", "workingDir", "securityContext"].filter(key => key in container).map(key => [key, container[key]]));
    const sa = service.metadata.annotations ?? {}, ra = revision.metadata.annotations ?? {};
    const mode = sa["run.googleapis.com/scalingMode"] ?? "automatic";
    const serviceMax = sa["run.googleapis.com/maxScale"] ?? null;
    const revisionMax = ra["autoscaling.knative.dev/maxScale"] ?? null;
    const manualCount = sa["run.googleapis.com/manualInstanceCount"] ?? null;
    assert.ok(["automatic", "manual"].includes(mode) && [serviceMax, revisionMax].every(v => v === null || typeof v === "string" && /^[1-9][0-9]*$/.test(v)) &&
        (manualCount === null || typeof manualCount === "string" && /^(0|[1-9][0-9]*)$/.test(manualCount)), "FORWARD_BROKER_SCALING");
    assert.ok(mode === "manual" ? manualCount === "1" : [serviceMax, revisionMax].includes("1"), "FORWARD_BROKER_SINGLE_INSTANCE");
    return {
        ...pins, storageBindings: storage(task, container),
        controllerEntrypoint: digest({command: container.command, args}),
        rehearsalControllerEntrypoint: digest({command: container.command, args: [...args.slice(0, -1), "--disposable-rehearsal"]}),
        controllerImage: container.image, controllerIdentity: task.serviceAccountName,
        brokerIdentity: broker.serviceAccountName, upstreamVersion, brokerAdminVersion,
        jobUid: job.metadata.uid, jobGeneration: positive(job.metadata.generation),
        controllerRuntimePolicySha256: digest({annotations: runtime, timeoutSeconds: positive(task.timeoutSeconds), container: settings}),
        jobSpecSha256: digest(job.spec), brokerUid: service.metadata.uid, brokerRevision: traffic.revisionName,
        brokerImage: revision.status.imageDigest, brokerSpecSha256: digest(revision.spec), brokerTrafficSha256: digest(service.status.traffic),
        brokerScalingSha256: digest({mode, serviceMax, revisionMax, manualCount})
    } as typeof candidate.deployment;
}

/** The active controller consumes one execution. Prove that it is the sole new
 * execution before reconstructing the independently observed predecessor state. */
export function deriveForwardPredecessorHistory(job: Json, listing: Json, current: Json, executionName: string, ownerNonce: string, controllerManifest?: Uint8Array) {
    assert.match(executionName, /^pbos-mb03-playbook-codex-[a-z0-9]+$/, "FORWARD_EXECUTION_IDENTITY");
    assert.notEqual(executionName, candidate.latestExecution, "FORWARD_EXECUTION_IDENTITY");
    assert.equal(job.status.executionCount, candidate.baselineCount + 1, "FORWARD_EXECUTION_COUNT");
    assert.equal(job.status.latestCreatedExecution.name, executionName, "FORWARD_EXECUTION_LATEST");
    assert.ok(!listing.metadata?.continue, "FORWARD_EXECUTION_PAGINATION");
    const items: Json[] = listing.items;
    assert.ok(Array.isArray(items) && items.length >= 2 && items.length <= job.status.executionCount, "FORWARD_EXECUTION_INVENTORY");
    assert.equal(new Set(items.map(item => item.metadata?.name)).size, items.length, "FORWARD_EXECUTION_DUPLICATES");
    for (const item of items) {
        resource(item, "Execution", item.metadata.name, false);
        assert.equal(item.metadata.labels["run.googleapis.com/job"], JOB, "FORWARD_EXECUTION_JOB");
        assert.equal(item.metadata.labels["run.googleapis.com/jobUid"], job.metadata.uid, "FORWARD_EXECUTION_JOB_UID");
        assert.ok(Number.isFinite(Date.parse(item.metadata.creationTimestamp)), "FORWARD_EXECUTION_TIME");
        if (item.metadata.name !== executionName) {
            assert.ok(item.status.completionTime && !item.status.runningCount &&
                item.status.conditions.filter((c: Json) => c.type === "Completed").length === 1 &&
                item.status.conditions.filter((c: Json) => c.type === "Completed").every((c: Json) => ["True", "False"].includes(c.status)), "FORWARD_PRIOR_EXECUTION_ACTIVE");
        }
    }
    const sorted = [...items].sort((a, b) => Date.parse(b.metadata.creationTimestamp) - Date.parse(a.metadata.creationTimestamp));
    assert.equal(sorted[0].metadata.name, executionName, "FORWARD_EXECUTION_ORDER");
    assert.equal(sorted[1].metadata.name, candidate.latestExecution, "FORWARD_PREDECESSOR_DRIFT");
    assert.ok(Date.parse(sorted[0].metadata.creationTimestamp) > Date.parse(sorted[1].metadata.creationTimestamp), "FORWARD_EXECUTION_ORDER");
    resource(current, "Execution", executionName, false);
    assert.equal(current.metadata.uid, sorted[0].metadata.uid, "FORWARD_EXECUTION_UID");
    assert.equal(current.metadata.labels["run.googleapis.com/job"], JOB, "FORWARD_EXECUTION_JOB");
    assert.equal(current.metadata.labels["run.googleapis.com/jobUid"], job.metadata.uid, "FORWARD_EXECUTION_JOB_UID");
    assert.equal(current.metadata.labels["run.googleapis.com/jobGeneration"], String(job.metadata.generation), "FORWARD_EXECUTION_GENERATION");
    assert.equal(current.spec.taskCount, 1, "FORWARD_TASK_COUNT");
    assert.equal(current.spec.parallelism, 1, "FORWARD_PARALLELISM");
    const task = current.spec.template.spec;
    assert.equal(task.maxRetries, 0, "FORWARD_RETRY_POLICY");
    assert.ok(!current.status.completionTime && ["failedCount", "cancelledCount", "retriedCount", "succeededCount"].every(key => !current.status[key]), "FORWARD_EXECUTION_NOT_ACTIVE");
    const actual = one<Json>(task.containers, "FORWARD_EXECUTION_CONTAINER");
    const expected = one<Json>(job.spec.template.spec.template.spec.containers, "FORWARD_CONTROLLER_CONTAINER");
    // Cloud Run may retain the pinned index reference or report its platform
    // manifest. A supplied publication proof is validated in both cases.
    const executionImage = resolveForwardControllerExecutionImage(expected.image, controllerManifest);
    assert.ok(actual.image === expected.image || actual.image === executionImage, "FORWARD_EXECUTION_IMAGE");
    same(actual.command, expected.command, "FORWARD_EXECUTION_COMMAND");
    same(actual.args, forwardArgs(expected.args), "FORWARD_EXECUTION_ARGUMENTS");
    assert.equal(task.serviceAccountName, job.spec.template.spec.template.spec.serviceAccountName, "FORWARD_EXECUTION_SERVICE_ACCOUNT");
    for (const name of Object.values(ENV_PINS)) assert.equal(literal(actual, name), literal(expected, name), "FORWARD_EXECUTION_ENV");
    assert.equal(literal(actual, "PBOS_SUCCESSOR_OWNER_NONCE"), ownerNonce, "FORWARD_EXECUTION_NONCE");
    const ephemeral = new Set(["PBOS_RECOVERY_APPROVAL_JSON", "PBOS_SUCCESSOR_OWNER_NONCE"]);
    const projectTask = (value: Json, planned = false) => {
        const projected = structuredClone(value);
        const primary = one<Json>(projected.containers, "FORWARD_EXECUTION_CONTAINER");
        if (planned) {
            primary.args = forwardArgs(primary.args);
            primary.image = actual.image;
        }
        assert.equal(new Set(primary.env.map((entry: Json) => entry.name)).size, primary.env.length, "FORWARD_EXECUTION_DUPLICATE_ENV");
        primary.env = primary.env.filter((entry: Json) => !ephemeral.has(entry.name)).sort((a: Json, b: Json) => a.name.localeCompare(b.name));
        return projected;
    };
    same(projectTask(task), projectTask(job.spec.template.spec.template.spec, true), "FORWARD_EXECUTION_TASK_DRIFT");
    const runtime = (meta: Json) => Object.fromEntries(["run.googleapis.com/execution-environment", "run.googleapis.com/vpc-access-connector", "run.googleapis.com/vpc-access-egress", "run.googleapis.com/network-interfaces"]
        .filter(key => key in (meta.annotations ?? {})).map(key => [key, meta.annotations[key]]));
    same(runtime(current.metadata), runtime(job.spec.template.metadata), "FORWARD_EXECUTION_NETWORK_DRIFT");
    const effectiveAliases = (obj: Json, primary: Json) => {
        const ignored = new Set(primary.env.filter((entry: Json) => ephemeral.has(entry.name)).map((entry: Json) => entry.valueFrom?.secretKeyRef?.name));
        return Object.fromEntries([...aliases(obj)].filter(([name]) => !ignored.has(name)).sort(([a], [b]) => a.localeCompare(b)));
    };
    same(effectiveAliases(current, actual), effectiveAliases(job, expected), "FORWARD_EXECUTION_SECRET_ALIAS_DRIFT");
    // The provider counter includes executions pruned from its retained inventory.
    return {executionCount: job.status.executionCount - 1, latestExecution: sorted[1].metadata.name as string};
}

export function verifyForwardHostParity(receipt: Json): {record: Json; reviewComment: number} {
    const parity = record(receipt.forwardParity, "FORWARD_PARITY_REQUIRED");
    same(Object.keys(parity).sort(), ["record", "reviewComment"], "FORWARD_PARITY_FIELDS");
    assert.ok(Number.isSafeInteger(parity.reviewComment) && parity.reviewComment > 0, "FORWARD_PARITY_REVIEW");
    const reviewed = record(parity.record, "FORWARD_PARITY_RECORD");
    assert.equal(reviewed.schema, "pbos.mb03.scope-aware-parity.v1", "FORWARD_PARITY_SCHEMA");
    assert.equal(reviewed.missionExecutionAuthorized, false, "FORWARD_PARITY_AUTHORITY");
    const mission = record(receipt.missionContract, "FORWARD_PARITY_MISSION_CONTRACT");
    const rehearsal = record(receipt.observedContract, "FORWARD_PARITY_REHEARSAL_CONTRACT");
    same(Object.keys(mission).sort(), Object.keys(rehearsal).sort(), "FORWARD_PARITY_CONTRACT_FIELDS");
    const allowed = new Set(["authorization", "credentialReferences", "controllerEntrypoint", "inputData", "repositoryId", "stateDestination", "evidenceDestination", "isolationPolicy", "publisherPath", "verifierPath"]);
    const deployment = receipt.plannedDeployment;
    if (deployment?.jobGeneration === a1Controller.armedGeneration) {
        // Only this ordered pair can be submitted for independent parity review.
        assert.ok(deployment.jobUid === candidate.deployment.jobUid &&
            deployment.controllerIdentity === a1Controller.serviceAccount &&
            mission.controllerIdentity === a1Controller.serviceAccount &&
            rehearsal.controllerIdentity === candidate.deployment.controllerIdentity,
            "FORWARD_PARITY_CONTROLLER_IDENTITY");
        allowed.add("controllerIdentity");
    }
    const differences: Json = {};
    for (const key of Object.keys(mission)) {
        assert.ok(typeof mission[key] === "string" && mission[key].trim() && typeof rehearsal[key] === "string" && rehearsal[key].trim(), "FORWARD_PARITY_CONTRACT_VALUE");
        if (mission[key] === rehearsal[key]) continue;
        assert.ok(allowed.has(key), "FORWARD_PARITY_UNAPPROVED_DIFFERENCE:" + key);
        differences[key] = {mission: mission[key], rehearsal: rehearsal[key]};
    }
    same(reviewed.differences, differences, "FORWARD_PARITY_DIFFERENCES");
    same(Object.keys(record(reviewed.isolationProfiles, "FORWARD_PARITY_PROFILES")).sort(), ["mission", "rehearsal"], "FORWARD_PARITY_PROFILES");
    for (const [name, contract] of [["mission", mission], ["rehearsal", rehearsal]] as const) {
        assert.ok(evidenceSha256(reviewed.isolationProfiles[name]), "FORWARD_PARITY_PROFILE");
        assert.equal(reviewed.isolationProfiles[name], contract.isolationPolicy, "FORWARD_PARITY_PROFILE_BINDING");
    }
    assert.equal(mission.isolationPolicy, candidate.missionIsolationProfile, "FORWARD_PARITY_MISSION_PROFILE");
    assert.notEqual(rehearsal.isolationPolicy, mission.isolationPolicy, "FORWARD_PARITY_DISTINCT_PROFILES");
    assert.equal(receipt.workerShutdownProof?.archive?.value?.provision?.payload?.isolationProfile, rehearsal.isolationPolicy, "FORWARD_PARITY_SIGNED_PROFILE");
    assert.equal(reviewed.missionContractSha256, digest(mission), "FORWARD_PARITY_MISSION_DIGEST");
    assert.equal(reviewed.rehearsalContractSha256, digest(rehearsal), "FORWARD_PARITY_REHEARSAL_DIGEST");
    return parity as {record: Json; reviewComment: number};
}

type GithubRead = (url: string, github: boolean) => Promise<Json>;

async function sourceFile(get: GithubRead, repository: string, path: string, sha: string) {
    const item = await get(`https://api.github.com/repos/${repository}/contents/${path}?ref=${sha}`, true);
    assert.equal(item.type, "file", "FORWARD_SOURCE_FILE_TYPE");
    assert.equal(item.path, path, "FORWARD_SOURCE_FILE_PATH");
    assert.equal(item.encoding, "base64", "FORWARD_SOURCE_FILE_ENCODING");
    assert.ok(typeof item.content === "string" && item.content.length > 0 && item.content.length <= 2 * 1024 * 1024, "FORWARD_SOURCE_FILE_SIZE");
    const encoded = item.content.replace(/[\r\n]/g, "");
    const raw = Buffer.from(encoded, "base64");
    assert.equal(raw.toString("base64"), encoded, "FORWARD_SOURCE_FILE_BASE64");
    const blob = createHash("sha1").update(`blob ${raw.length}\0`).update(raw).digest("hex");
    assert.equal(item.sha, blob, "FORWARD_SOURCE_FILE_BLOB");
    return {raw, blob};
}

// The issuer and controller check the same Playbook target. This function can
// run before issuing credentials or asking for a signature. It grants no authority.
export async function verifyForwardTarget(get: GithubRead) {
    const {repository, publication, originalSource} = candidate;
    const {path, candidatePublicationBase: base} = publication;
    const root = `https://api.github.com/repos/${repository}`;
    const metadata = await get(root, true);
    same([metadata.id, metadata.full_name, metadata.default_branch, metadata.archived, metadata.disabled,
        metadata.has_pull_requests], [1273877600, repository, "main", false, false, true], "FORWARD_MISSION_REPOSITORY");
    const workflowPath = ".github/workflows/ci.yml";
    const [ref, commit, source, destination, ci, workflow] = await Promise.all([
        get(root + "/git/ref/heads/main", true), get(root + "/git/commits/" + base, true),
        sourceFile(get, repository, path, originalSource), sourceFile(get, repository, path, base),
        sourceFile(get, repository, workflowPath, base), get(root + "/actions/workflows/327448423", true)
    ]);
    same([ref.ref, ref.object?.type, ref.object?.sha], ["refs/heads/main", "commit", base], "FORWARD_PUBLICATION_BASE_DRIFT");
    same([commit.sha, commit.tree?.sha], [base, lineage.decision.baseTree], "FORWARD_BASE_TREE");
    assert.ok(source.blob === lineage.decision.beforeBlob && source.raw.equals(destination.raw), "FORWARD_PREIMAGE_DRIFT");
    const workflowSha256 = evidenceDigest(ci.raw);
    assert.equal(workflowSha256, "d48ef5d104a49e2a50d6357214c81c8295390d747ba36890bcc8304839777215", "FORWARD_MISSION_CI_POLICY");
    same([workflow.id, workflow.path, workflow.state], [327448423, workflowPath, "active"], "FORWARD_CI_WORKFLOW");
    return {
        scope: {repository, repositoryId: 1273877600, baseRef: "main", ...publication},
        originalSource, beforeBlob: source.blob, baseTree: commit.tree.sha,
        ci: {workflowId: 327448423, workflowPath, workflowSha256, event: "workflow_dispatch", requiredJobs: ["Dependency security audit", "validate"]}
    };
}

async function verifySourcePolicies(receipt: Json, commit: string, get: (url: string, github: boolean) => Promise<Json>) {
    assert.match(receipt.attemptNonce, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/, "FORWARD_REHEARSAL_ATTEMPT");
    const publisherPaths = ["pbos/production-runtime/fenced-playbook-pr-executor.ts", "pbos/production-runtime/github-app-playbook-pr-api.ts",
        "pbos/production-runtime/hosted-forward-continuation.ts", "pbos/production-runtime/hosted-playbook-codex-composition.ts", "pbos/production-runtime/rehearsal-destination.ts"];
    const verifierPaths = ["pbos/master-builder/independent-disposable-verifier.ts", "pbos/tools/mb03-verify-terminal-delivery.ts", "containers/mb03-controller/rehearsal_gate.py",
        "pbos/production-runtime/rehearsal-fixture.json", "infra/mb03/mission-001-forward-candidate.json", "pbos/production-runtime/forward-host-observation.ts", "pbos/tools/mb03-protected-playbook-codex.ts"];
    const pin = async (paths: string[]) => Object.fromEntries(await Promise.all(paths.map(async path => {
        const {raw, blob} = await sourceFile(get, CORE, path, commit);
        if (path === "infra/mb03/mission-001-forward-candidate.json") same(JSON.parse(raw.toString("utf8")), candidate, "FORWARD_SOURCE_CANDIDATE");
        if (path === "pbos/production-runtime/rehearsal-fixture.json") same(JSON.parse(raw.toString("utf8")), fixture, "FORWARD_SOURCE_FIXTURE");
        return [path, {blob, sha256: evidenceDigest(raw)}];
    })));
    const [publisher, verifier] = await Promise.all([pin(publisherPaths), pin(verifierPaths)]);
    const {scope: missionScope, ci: missionCi} = await verifyForwardTarget(get);
    const fixtureRoot = `https://api.github.com/repos/${fixture.repository}`;
    const fixtureRepo = await get(fixtureRoot, true);
    assert.equal(fixtureRepo.id, fixture.repositoryId, "FORWARD_REHEARSAL_REPOSITORY");
    assert.equal(fixtureRepo.private, true, "FORWARD_REHEARSAL_PRIVACY");
    const ref = await get(`${fixtureRoot}/git/ref/heads/${fixture.baseRef}`, true);
    assert.equal(ref.ref, "refs/heads/" + fixture.baseRef, "FORWARD_PUBLICATION_REF");
    assert.equal(ref.object?.type, "commit", "FORWARD_PUBLICATION_REF_TYPE");
    assert.equal(ref.object?.sha, fixture.baseSha, "FORWARD_PUBLICATION_BASE_DRIFT");
    const fixtureWorkflowPath = ".github/workflows/verify-disposable-edit.yml";
    const fixtureWorkflow = await sourceFile(get, fixture.repository, fixtureWorkflowPath, fixture.baseSha);
    assert.equal(fixtureWorkflow.blob, fixture.workflowBlob, "FORWARD_REHEARSAL_CI_POLICY");
    const workflow = await get(fixtureRoot + "/actions/workflows/439358392", true);
    same([workflow.id, workflow.path, workflow.state], [439358392, fixtureWorkflowPath, "active"], "FORWARD_CI_WORKFLOW");
    const rehearsalScope = {repository: fixture.repository, repositoryId: fixture.repositoryId, baseRef: fixture.baseRef, candidatePublicationBase: fixture.baseSha,
        branch: `pbos/rehearsal/${receipt.attemptNonce}/full`, expectedHeadTree: fixture.outputTree, path: candidate.publication.path, contentSha256: evidenceDigest("# Disposable MB-03 worker edit verified\n")};
    const rehearsalCi = {workflowId: 439358392, workflowPath: fixtureWorkflowPath, workflowSha256: evidenceDigest(fixtureWorkflow.raw), event: "workflow_dispatch", requiredJobs: ["Verify exact disposable proposal"]};
    for (const [contract, scope, ci] of [[receipt.missionContract, missionScope, missionCi], [receipt.observedContract, rehearsalScope, rehearsalCi]]) {
        assert.equal(contract.publisherPath, digest({schema: "pbos.mb03.publisher-policy.v1", implementation: publisher, scope}), "FORWARD_PUBLICATION_POLICY_BINDING");
        assert.equal(contract.verifierPath, digest({schema: "pbos.mb03.verifier-policy.v1", implementation: verifier, scope, ci}), "FORWARD_VERIFICATION_POLICY_BINDING");
    }
}

async function bytes(response: Response, maximum: number, signal: AbortSignal): Promise<Buffer> {
    assert.ok(response.body, "FORWARD_READBACK_BODY");
    const length = response.headers.get("content-length");
    assert.ok(length === null || /^\d+$/.test(length) && Number(length) <= maximum, "FORWARD_READBACK_SIZE");
    const reader = response.body.getReader();
    const chunks: Buffer[] = [];
    let size = 0;
    try {
        for (;;) {
            signal.throwIfAborted();
            const next = await reader.read();
            if (next.done) break;
            size += next.value.length;
            assert.ok(size <= maximum, "FORWARD_READBACK_SIZE");
            chunks.push(Buffer.from(next.value));
        }
        return Buffer.concat(chunks);
    } finally { await reader.cancel(); }
}

/** Match the existing Python execution_image_from_index proof: the published
 * root digest authenticates the original index bytes and its unique Linux/amd64
 * image descriptor. A direct manifest continues to use the root digest itself.
 */
export function resolveForwardControllerExecutionImage(image: string, raw?: Uint8Array): string {
    assert.match(image, IMAGE_RE, "FORWARD_CONTROLLER_IMAGE");
    if (raw === undefined) return image;
    assert.ok(raw.byteLength > 0 && raw.byteLength <= MAX_ARTIFACT, "FORWARD_CONTROLLER_MANIFEST_SIZE");
    const bytes = Buffer.from(raw);
    assert.equal(image.slice(image.lastIndexOf("@") + 1), "sha256:" + evidenceDigest(bytes), "FORWARD_CONTROLLER_MANIFEST_DIGEST");
    const manifest = record(JSON.parse(bytes.toString("utf8")), "FORWARD_CONTROLLER_MANIFEST");
    assert.equal(manifest.schemaVersion, 2, "FORWARD_CONTROLLER_MANIFEST_VERSION");
    if (manifest.mediaType === "application/vnd.oci.image.index.v1+json") {
        assert.ok(Array.isArray(manifest.manifests), "FORWARD_CONTROLLER_MANIFEST_CHILDREN");
        const child = one<Json>(manifest.manifests.filter((entry: Json) =>
            entry?.platform?.os === "linux" && entry?.platform?.architecture === "amd64"), "FORWARD_CONTROLLER_AMD64_CHILD");
        assert.equal(child.mediaType, "application/vnd.oci.image.manifest.v1+json", "FORWARD_CONTROLLER_CHILD_TYPE");
        assert.match(child.digest, /^sha256:[a-f0-9]{64}$/, "FORWARD_CONTROLLER_CHILD_DIGEST");
        return image.slice(0, image.lastIndexOf("@") + 1) + child.digest;
    }
    assert.ok(["application/vnd.oci.image.manifest.v1+json", "application/vnd.docker.distribution.manifest.v2+json"].includes(manifest.mediaType) &&
        !Object.hasOwn(manifest, "manifests"), "FORWARD_CONTROLLER_MANIFEST_TYPE");
    return image;
}

/** Parse the existing readiness artifact in memory; never extract paths to disk.
 * Older artifacts contain only the YAML. New publications additionally preserve
 * the raw registry manifest/index needed to verify Cloud Run's resolved image.
 */
export function readForwardImagePublication(zip: Buffer): {image: string; controllerManifest?: Buffer} {
    assert.ok(zip.length >= 22 && zip.length <= MAX_ARTIFACT, "FORWARD_IMAGE_ARTIFACT_SIZE");
    const end = zip.length - 22;
    assert.equal(zip.readUInt32LE(end), 0x06054b50, "FORWARD_IMAGE_ARTIFACT_ZIP");
    assert.equal(zip.readUInt16LE(end + 4), 0, "FORWARD_IMAGE_ARTIFACT_DISK");
    assert.equal(zip.readUInt16LE(end + 6), 0, "FORWARD_IMAGE_ARTIFACT_DISK");
    const count = zip.readUInt16LE(end + 10);
    assert.ok(count === 1 || count === 2, "FORWARD_IMAGE_ARTIFACT_MEMBERS");
    assert.equal(zip.readUInt16LE(end + 8), count, "FORWARD_IMAGE_ARTIFACT_MEMBERS");
    assert.equal(zip.readUInt16LE(end + 20), 0, "FORWARD_IMAGE_ARTIFACT_COMMENT");
    const centralSize = zip.readUInt32LE(end + 12), central = zip.readUInt32LE(end + 16);
    assert.ok(central + centralSize === end && central + 46 <= end, "FORWARD_IMAGE_ARTIFACT_DIRECTORY");
    const members = new Map<string, Buffer>();
    const ranges: [number, number][] = [];
    let offset = central, totalSize = 0;
    for (let index = 0; index < count; index++) {
        assert.ok(offset + 46 <= end, "FORWARD_IMAGE_ARTIFACT_DIRECTORY");
        assert.equal(zip.readUInt32LE(offset), 0x02014b50, "FORWARD_IMAGE_ARTIFACT_DIRECTORY");
        const flags = zip.readUInt16LE(offset + 8), method = zip.readUInt16LE(offset + 10);
        const compressed = zip.readUInt32LE(offset + 20), uncompressed = zip.readUInt32LE(offset + 24);
        const nameLength = zip.readUInt16LE(offset + 28), extraLength = zip.readUInt16LE(offset + 30), commentLength = zip.readUInt16LE(offset + 32);
        assert.ok(!(flags & 1) && [0, 8].includes(method) && uncompressed > 0 && uncompressed < MAX_ARTIFACT, "FORWARD_IMAGE_ARTIFACT_ENCODING");
        const next = offset + 46 + nameLength + extraLength + commentLength;
        assert.ok(next <= end, "FORWARD_IMAGE_ARTIFACT_DIRECTORY");
        const name = zip.subarray(offset + 46, offset + 46 + nameLength).toString("utf8");
        assert.ok(["mb03-readiness-pinned.yaml", "mb03-controller-manifest.json"].includes(name) && !members.has(name), "FORWARD_IMAGE_ARTIFACT_NAME");
        const local = zip.readUInt32LE(offset + 42);
        assert.ok(local + 30 < central, "FORWARD_IMAGE_ARTIFACT_OFFSET");
        assert.equal(zip.readUInt32LE(local), 0x04034b50, "FORWARD_IMAGE_ARTIFACT_HEADER");
        assert.equal(zip.readUInt16LE(local + 6), flags, "FORWARD_IMAGE_ARTIFACT_HEADER");
        assert.equal(zip.readUInt16LE(local + 8), method, "FORWARD_IMAGE_ARTIFACT_HEADER");
        const localName = zip.readUInt16LE(local + 26), localExtra = zip.readUInt16LE(local + 28);
        assert.equal(localName, nameLength, "FORWARD_IMAGE_ARTIFACT_HEADER");
        assert.equal(zip.subarray(local + 30, local + 30 + localName).toString("utf8"), name, "FORWARD_IMAGE_ARTIFACT_NAME");
        const start = local + 30 + localName + localExtra;
        assert.ok(start + compressed <= central && ranges.every(([left, right]) => start + compressed <= left || local >= right), "FORWARD_IMAGE_ARTIFACT_DATA");
        ranges.push([local, start + compressed]);
        totalSize += uncompressed;
        assert.ok(totalSize <= MAX_ARTIFACT, "FORWARD_IMAGE_ARTIFACT_SIZE");
        const content = method === 8 ? inflateRawSync(zip.subarray(start, start + compressed), {maxOutputLength: MAX_ARTIFACT}) : zip.subarray(start, start + compressed);
        assert.equal(content.length, uncompressed, "FORWARD_IMAGE_ARTIFACT_SIZE");
        members.set(name, content);
        offset = next;
    }
    assert.equal(offset, end, "FORWARD_IMAGE_ARTIFACT_DIRECTORY");
    assert.ok(members.has("mb03-readiness-pinned.yaml"), "FORWARD_IMAGE_ARTIFACT_NAME");
    const images = members.get("mb03-readiness-pinned.yaml")!.toString("utf8").split(/\r?\n/).filter(line => /^\s*(?:-\s+)?image\s*:/.test(line));
    const line = one(images, "FORWARD_IMAGE_ARTIFACT_IMAGE");
    const image = /^\s*(?:-\s+)?image: (\S+)\s*$/.exec(line)?.[1];
    assert.ok(image && IMAGE_RE.test(image), "FORWARD_IMAGE_ARTIFACT_IMAGE");
    const controllerManifest = members.get("mb03-controller-manifest.json");
    if (controllerManifest) resolveForwardControllerExecutionImage(image, controllerManifest);
    return {image, ...(controllerManifest ? {controllerManifest} : {})};
}

/** Compatibility accessor for callers which need only the published root image. */
export function readForwardImageArtifact(zip: Buffer): string {
    return readForwardImagePublication(zip).image;
}

interface ImagePublicationReadOptions {
    imageBuildRunId: string;
    githubReadToken: string;
    signal: AbortSignal;
    request?: typeof fetch;
    expectedSourceCommit?: string;
}

export interface ForwardImagePublicationOptions extends ImagePublicationReadOptions {
    expectedSourceCommit: string;
}

/** Shared publication proof for active execution and deployment preparation.
 * The latter supplies an independently selected source commit; neither path
 * treats a mutable registry tag or a local proof document as publication evidence.
 */
async function readAuthenticatedImagePublication(options: ImagePublicationReadOptions, get: (url: string) => Promise<Json>) {
    const {signal} = options;
    signal.throwIfAborted();
    assert.match(options.imageBuildRunId, /^[1-9][0-9]*$/, "FORWARD_IMAGE_BUILD_RUN");
    assert.ok(options.githubReadToken && !/[\r\n]/.test(options.githubReadToken), "FORWARD_GITHUB_READ_CREDENTIAL");
    if (options.expectedSourceCommit !== undefined)
        assert.match(options.expectedSourceCommit, /^[a-f0-9]{40}$/, "FORWARD_IMAGE_SOURCE_COMMIT");
    const request = options.request ?? fetch;
    const runUrl = `${GH_BASE}/actions/runs/${options.imageBuildRunId}`;
    const run = await get(runUrl);
    assert.equal(String(run.id), options.imageBuildRunId, "FORWARD_IMAGE_RUN_ID");
    assert.equal(run.repository?.id, CORE_ID, "FORWARD_IMAGE_RUN_REPOSITORY");
    assert.equal(run.head_repository?.id, CORE_ID, "FORWARD_IMAGE_RUN_SOURCE_REPOSITORY");
    assert.equal(run.path, WORKFLOW, "FORWARD_IMAGE_RUN_WORKFLOW");
    assert.equal(run.event, "workflow_dispatch", "FORWARD_IMAGE_RUN_EVENT");
    assert.equal(run.head_branch, "main", "FORWARD_IMAGE_RUN_BRANCH");
    assert.equal(run.actor?.id, OWNER, "FORWARD_IMAGE_RUN_ACTOR");
    assert.equal(run.run_attempt, 1, "FORWARD_IMAGE_RUN_RETRY");
    assert.equal(run.status, "completed", "FORWARD_IMAGE_RUN_STATUS");
    assert.equal(run.conclusion, "success", "FORWARD_IMAGE_RUN_OUTCOME");
    assert.match(run.head_sha, /^[a-f0-9]{40}$/, "FORWARD_IMAGE_RUN_COMMIT");
    if (options.expectedSourceCommit !== undefined)
        assert.equal(run.head_sha, options.expectedSourceCommit, "FORWARD_IMAGE_SOURCE_COMMIT");
    const workflow = await get(`${GH_BASE}/actions/workflows/mb03-playbook-controller-image.yml`);
    assert.equal(run.workflow_id, workflow.id, "FORWARD_IMAGE_RUN_WORKFLOW_ID");
    assert.equal(workflow.path, WORKFLOW, "FORWARD_IMAGE_WORKFLOW_PATH");
    const jobs = await get(runUrl + "/attempts/1/jobs?per_page=100");
    assert.equal(jobs.total_count, jobs.jobs?.length, "FORWARD_IMAGE_RUN_JOB_PAGINATION");
    const publication = one<Json>(jobs.jobs.filter((job: Json) => job.name === "Publish controller image to existing pbos-executor — no Cloud Run deploy"), "FORWARD_IMAGE_PUBLICATION_JOB");
    assert.equal(publication.conclusion, "success", "FORWARD_IMAGE_PUBLICATION_JOB");
    assert.equal(publication.head_sha, run.head_sha, "FORWARD_IMAGE_PUBLICATION_SOURCE");
    assert.equal(publication.run_attempt, 1, "FORWARD_IMAGE_PUBLICATION_ATTEMPT");
    for (const name of ["Build and publish controller only", "Validate image-pinned readiness manifest offline", "Preserve digest-pinned non-mission readiness manifest for separate review"])
        assert.equal(one<Json>(publication.steps.filter((step: Json) => step.name === name), "FORWARD_IMAGE_PUBLICATION_STEP").conclusion, "success", "FORWARD_IMAGE_PUBLICATION_STEP");
    const artifacts = await get(runUrl + "/artifacts?per_page=100");
    assert.equal(artifacts.total_count, artifacts.artifacts?.length, "FORWARD_IMAGE_ARTIFACT_PAGINATION");
    const artifact = one<Json>(artifacts.artifacts.filter((item: Json) => item.name === "mb03-readiness-pinned-" + run.head_sha), "FORWARD_IMAGE_ARTIFACT");
    assert.ok(Number.isSafeInteger(artifact.id) && artifact.id > 0 && artifact.expired === false &&
        Number.isSafeInteger(artifact.size_in_bytes) && artifact.size_in_bytes > 0 && artifact.size_in_bytes <= MAX_ARTIFACT, "FORWARD_IMAGE_ARTIFACT_METADATA");
    assert.match(artifact.digest, /^sha256:[a-f0-9]{64}$/, "FORWARD_IMAGE_ARTIFACT_DIGEST");
    assert.equal(artifact.workflow_run?.id, run.id, "FORWARD_IMAGE_ARTIFACT_RUN");
    assert.equal(artifact.workflow_run?.head_sha, run.head_sha, "FORWARD_IMAGE_ARTIFACT_COMMIT");
    const download = await request(`${GH_BASE}/actions/artifacts/${artifact.id}/zip`, {method: "GET", headers: {Authorization: `Bearer ${options.githubReadToken}`}, redirect: "manual", signal});
    assert.equal(download.status, 302, "FORWARD_IMAGE_ARTIFACT_REDIRECT");
    const location = new URL(download.headers.get("location") ?? "");
    assert.ok(location.protocol === "https:" && !location.username && !location.password && !location.port &&
        (/^[a-z0-9-]+\.blob\.core\.windows\.net$/.test(location.hostname) || /^[a-z0-9.-]+\.actions\.githubusercontent\.com$/.test(location.hostname)), "FORWARD_IMAGE_ARTIFACT_HOST");
    // Never forward the GitHub credential to the signed artifact URL.
    const body = await request(location, {method: "GET", redirect: "error", signal});
    assert.equal(body.status, 200, "FORWARD_IMAGE_ARTIFACT_DOWNLOAD");
    const archive = await bytes(body, MAX_ARTIFACT, signal);
    assert.equal("sha256:" + evidenceDigest(archive), artifact.digest, "FORWARD_IMAGE_ARTIFACT_INTEGRITY");
    const {image, controllerManifest} = readForwardImagePublication(archive);
    assert.ok(image.startsWith(IMAGE), "FORWARD_IMAGE_ARTIFACT_IMAGE");

    return {runUrl, run, artifact, image, controllerManifest};
}

/** Authenticate a published controller before any deployment or execution.
 * This requires the retained raw manifest and has no Cloud Run, rehearsal,
 * nonce, reservation, signing or execution dependency.
 */
export async function observeForwardImagePublication(options: ForwardImagePublicationOptions): Promise<{
    runId: string; sourceCommit: string; artifactId: number; artifactSha256: string;
    image: string; controllerAmd64Image: string; controllerManifest: Buffer;
}> {
    assert.match(options.expectedSourceCommit, /^[a-f0-9]{40}$/, "FORWARD_IMAGE_SOURCE_COMMIT");
    const {signal} = options;
    const request = options.request ?? fetch;
    const get = async (url: string): Promise<Json> => {
        signal.throwIfAborted();
        assert.ok(url.startsWith(GH_BASE + "/"), "FORWARD_READBACK_ORIGIN");
        const response = await request(url, {method: "GET", headers: {
            Authorization: `Bearer ${options.githubReadToken}`, Accept: "application/json"
        }, redirect: "error", signal});
        assert.equal(response.status, 200, "FORWARD_READBACK_HTTP");
        return record(JSON.parse((await bytes(response, MAX_JSON, signal)).toString("utf8")), "FORWARD_READBACK_JSON");
    };
    const {runUrl, run, artifact, image, controllerManifest} = await readAuthenticatedImagePublication(options, get);
    assert.ok(controllerManifest, "FORWARD_CONTROLLER_MANIFEST_REQUIRED");
    const controllerAmd64Image = resolveForwardControllerExecutionImage(image, controllerManifest);
    const runAgain = await get(runUrl);
    same([runAgain.id, runAgain.head_sha, runAgain.run_attempt, runAgain.status, runAgain.conclusion],
        [run.id, run.head_sha, run.run_attempt, run.status, run.conclusion], "FORWARD_IMAGE_BUILD_CHANGED");
    signal.throwIfAborted();
    return {runId: options.imageBuildRunId, sourceCommit: run.head_sha, artifactId: artifact.id,
        artifactSha256: artifact.digest, image, controllerAmd64Image, controllerManifest};
}

export interface ForwardHostObservationOptions {
    executionName: string;
    ownerNonce: string;
    rehearsalPacket: unknown;
    imageBuildRunId: string;
    googleAccessToken: (signal: AbortSignal) => Promise<string>;
    githubReadToken: string;
    signal: AbortSignal;
    request?: typeof fetch;
    now?: () => Date;
}

/** Local packet validation. GitHub reviews and provider evidence are checked again by the observer. */
export function inspectForwardRehearsal(rehearsalPacket: unknown, now = () => new Date()) {
    const packet = structuredClone(record(rehearsalPacket, "FORWARD_REHEARSAL_PACKET"));
    const receipt = record(packet.receipt, "FORWARD_REHEARSAL_RECEIPT");
    assert.equal(receipt.schema, "pbos.mb03.disposable-rehearsal.forward.v2", "FORWARD_REHEARSAL_SCHEMA");
    assert.equal(receipt.status, "PASS", "FORWARD_REHEARSAL_STATUS");
    assert.equal(receipt.missionId, candidate.missionId, "FORWARD_REHEARSAL_MISSION");
    assert.ok(Number.isSafeInteger(packet.reviewComment) && packet.reviewComment > 0, "FORWARD_REHEARSAL_REVIEW");
    assert.ok(Date.parse(receipt.verifiedAt) <= now().getTime() && now().getTime() < Date.parse(receipt.expiresAt), "FORWARD_REHEARSAL_EXPIRED");
    const checks = ["workerEdit", "brokerStream", "exactDiff", "draftPublication", "exactHeadCI", "workerShutdown", "credentialRetirement", "independentExecutionReceipt"];
    same(Object.keys(record(receipt.checks, "FORWARD_REHEARSAL_CHECKS")).sort(), [...checks].sort(), "FORWARD_REHEARSAL_CHECKS");
    for (const name of checks) assert.ok(receipt.checks[name].execution === receipt.execution && evidenceSha256(receipt.checks[name].evidenceSha256), "FORWARD_REHEARSAL_CHECK:" + name);
    const parity = verifyForwardHostParity(receipt);
    const receiptSha256 = digest(receipt);
    return {packet, receipt, parity, receiptSha256};
}

export async function observeForwardHost(options: ForwardHostObservationOptions): Promise<{inputs: ForwardDecisionInputs; observation: unknown}> {
    const {signal} = options;
    expectedForwardClaim(options.ownerNonce);
    assert.match(options.executionName, /^pbos-mb03-playbook-codex-[a-z0-9]+$/, "FORWARD_EXECUTION_IDENTITY");
    assert.notEqual(options.executionName, candidate.latestExecution, "FORWARD_EXECUTION_IDENTITY");
    assert.match(options.imageBuildRunId, /^[1-9][0-9]*$/, "FORWARD_IMAGE_BUILD_RUN");
    assert.ok(options.githubReadToken && !/[\r\n]/.test(options.githubReadToken), "FORWARD_GITHUB_READ_CREDENTIAL");
    const request = options.request ?? fetch;
    const now = options.now ?? (() => new Date());
    const {packet, receipt, parity, receiptSha256} = inspectForwardRehearsal(options.rehearsalPacket, now);
    const get = async (url: string, github: boolean): Promise<Json> => {
        signal.throwIfAborted();
        assert.ok(github ? [CORE, candidate.repository, fixture.repository].some(repo => url === `https://api.github.com/repos/${repo}` || url.startsWith(`https://api.github.com/repos/${repo}/`)) : url.startsWith(RUN_BASE + "/") || url.startsWith(SERVICE_BASE + "/"), "FORWARD_READBACK_ORIGIN");
        const token = github ? options.githubReadToken : await options.googleAccessToken(signal);
        assert.ok(token && !/[\r\n]/.test(token), "FORWARD_READBACK_CREDENTIAL");
        const response = await request(url, {method: "GET", headers: {Authorization: `Bearer ${token}`, Accept: "application/json"}, redirect: "error", signal});
        assert.equal(response.status, 200, "FORWARD_READBACK_HTTP");
        return record(JSON.parse((await bytes(response, MAX_JSON, signal)).toString("utf8")), "FORWARD_READBACK_JSON");
    };
    const reviewUrl = `${GH_BASE}/issues/comments/${packet.reviewComment}`;
    const review = await get(reviewUrl, true);
    assert.equal(review.id, packet.reviewComment, "FORWARD_REHEARSAL_REVIEW_ID");
    assert.equal(review.user?.id, REVIEWER, "FORWARD_REHEARSAL_REVIEWER");
    assert.equal(review.user?.login, "PlaybookNoReply", "FORWARD_REHEARSAL_REVIEWER");
    assert.equal(review.issue_url, `${GH_BASE}/issues/95`, "FORWARD_REHEARSAL_REVIEW_ISSUE");
    assert.equal(review.body?.trim(), "Independently verified MB-03 rehearsal PASS " + receiptSha256, "FORWARD_REHEARSAL_REVIEW_DIGEST");

    const parityReviewUrl = `${GH_BASE}/issues/comments/${parity.reviewComment}`;
    const parityReview = await get(parityReviewUrl, true);
    same([parityReview.id, parityReview.user?.id, parityReview.user?.login, parityReview.issue_url, parityReview.body?.trim()],
        [parity.reviewComment, REVIEWER, "PlaybookNoReply", `${GH_BASE}/issues/95`, "Independently verified MB-03 forward parity PASS " + digest(parity.record)], "FORWARD_PARITY_REVIEW_REJECTED");
    const {runUrl, run, image, controllerManifest} = await readAuthenticatedImagePublication(options, url => get(url, true));

    await verifySourcePolicies(receipt, run.head_sha, get);
    const job = await get(RUN_BASE + "/jobs/" + JOB, false);
    const service = await get(SERVICE_BASE + "/services/" + BROKER, false);
    const serving = one<Json>(service.status?.traffic, "FORWARD_BROKER_TRAFFIC").revisionName;
    assert.match(serving, /^pbos-mb03-model-broker-[a-z0-9-]+$/, "FORWARD_BROKER_REVISION");
    const revision = await get(SERVICE_BASE + "/revisions/" + serving, false);
    const deployment = deriveForwardHostDeployment(job, service, revision);
    assert.equal(deployment.controllerImage, image, "FORWARD_IMAGE_SOURCE_BINDING");
    same(deployment, receipt.plannedDeployment, "FORWARD_REHEARSAL_DEPLOYMENT_DRIFT");
    for (const [field, value] of Object.entries(deployment)) {
        if (field in receipt.missionContract && typeof value === "string")
            assert.equal(receipt.missionContract[field], value, "FORWARD_MISSION_CONTRACT_DEPLOYMENT:" + field);
    }
    assert.equal(receipt.missionContract.controllerEntrypoint, deployment.controllerEntrypoint, "FORWARD_MISSION_CONTRACT_ENTRYPOINT");
    assert.equal(receipt.observedContract.controllerEntrypoint, deployment.rehearsalControllerEntrypoint, "FORWARD_REHEARSAL_CONTRACT_ENTRYPOINT");
    const listing = await get(RUN_BASE + "/executions?labelSelector=run.googleapis.com%2Fjob%3D" + JOB + "&limit=1000", false);
    const current = await get(RUN_BASE + "/executions/" + options.executionName, false);
    const history = deriveForwardPredecessorHistory(job, listing, current, options.executionName, options.ownerNonce, controllerManifest);
    const inputs: ForwardDecisionInputs = {coreCommit: run.head_sha, deployment, observedDeployment: structuredClone(deployment),
        ...history, nonce: options.ownerNonce, rehearsalReceiptSha256: receiptSha256, rehearsalReviewComment: packet.reviewComment};
    // Validate unchanged pins, allowed controller transition and baseline lineage.
    constructForwardDeploymentDecision(inputs);
    const jobAgain = await get(RUN_BASE + "/jobs/" + JOB, false);
    const serviceAgain = await get(SERVICE_BASE + "/services/" + BROKER, false);
    assert.equal(digest(jobAgain), digest(job), "FORWARD_JOB_CHANGED_DURING_OBSERVATION");
    assert.equal(digest(serviceAgain), digest(service), "FORWARD_BROKER_CHANGED_DURING_OBSERVATION");
    const reviewAgain = await get(reviewUrl, true);
    same([reviewAgain.id, reviewAgain.user?.id, reviewAgain.user?.login, reviewAgain.issue_url, reviewAgain.body, reviewAgain.updated_at],
        [review.id, review.user?.id, review.user?.login, review.issue_url, review.body, review.updated_at], "FORWARD_REHEARSAL_REVIEW_CHANGED");
    const parityReviewAgain = await get(parityReviewUrl, true);
    same([parityReviewAgain.id, parityReviewAgain.user?.id, parityReviewAgain.user?.login, parityReviewAgain.issue_url, parityReviewAgain.body, parityReviewAgain.updated_at],
        [parityReview.id, parityReview.user?.id, parityReview.user?.login, parityReview.issue_url, parityReview.body, parityReview.updated_at], "FORWARD_PARITY_REVIEW_CHANGED");
    const runAgain = await get(runUrl, true);
    same([runAgain.id, runAgain.head_sha, runAgain.run_attempt, runAgain.status, runAgain.conclusion],
        [run.id, run.head_sha, run.run_attempt, run.status, run.conclusion], "FORWARD_IMAGE_BUILD_CHANGED");
    signal.throwIfAborted();
    assert.ok(now().getTime() < Date.parse(receipt.expiresAt), "FORWARD_REHEARSAL_EXPIRED");
    return {inputs, observation: {deployment, publication: structuredClone(candidate.publication), originalSource: deployment.playbookSource,
        missionIsolationProfile: receipt.missionContract.isolationPolicy, ...history, executionAuthorized: false}};
}
