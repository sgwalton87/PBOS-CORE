/**
 * Separate private processes: launch only in the launcher identity and observe only in
 * the observer identity. Importing this module has no effects. No ambient user ADC.
 */
import { a1Mode } from "../../../pbos/production-runtime/a1-rehearsals";
import { readFile } from "node:fs/promises";
import { setTimeout as pause } from "node:timers/promises";
import { oneShotMutations } from "../../../pbos/master-builder/one-shot-fetch.cjs";
import { evidenceDigest, evidenceJson } from "../../../pbos/master-builder/remote-attestation";
import type { NeonLeaseSql } from "../../../pbos/production-runtime/neon-fenced-lease-provider";
import { boundedJson, googleWorkloadToken, stagingPrincipal, timeLeft } from "./google-identity";
import { privateDb, verifyHostDbRole } from "./host-db";
import { verifyForwardTask, verifyArmedTask } from "./job-contract";
import { verifyVersionMetadata } from "../../../pbos/production-runtime/a1-credentials";
import { checkMutationRelay } from "./mutation-readiness";
import a1Controller from "../../../pbos/production-runtime/mission001-a1-controller.json";
import { controllerIdentity, forwardResource, forwardExecutionName, attempt, resource, operationName, executionName, uuid4, pinsFor, reserveAndStart, observeAndBind,
    type Pins, type Execution, type Operation } from "./observer";

type Actor = "launch" | "observe";
const numericResource = resource.replace("pbos-genesis-staging", "211508256780");
const imagePrefix = "us-west1-docker.pkg.dev/pbos-genesis-staging/pbos-executor/mb03-playbook-controller@";
export type Runtime = Pins & {
    jobUid: string; observer: string; launcherDbRole: string; observerDbRole: string; jobTemplateSha: string;
    // Count BEFORE this one submission. The observer permits exactly one additional execution.
    executionCount: number; stateRevision: string;
    writerRef: string; sandboxRef: string; seedSha: string; custodianKeySha: string;
};

function check(value: unknown, name: string): asserts value {
    if (!value) throw Error("A1_" + name);
}
const roles = /^[a-z][a-z0-9_]{0,62}$/;
const hash = /^(?!0{64})[a-f0-9]{64}$/;

// Gate A can evaluate stable job and identity pins before credentials or clocks exist.
export function staticRuntimePins(doc: Record<string, any>, deployed=true) {
    const rt = doc?.runtime;
    const forward=rt?.job===forwardResource;
    if (forward) check(uuid4.test(doc.attempt) && !a1Mode(doc.attempt) &&
        rt.launcherDbRole==="mb03_a1_launcher" && rt.observerDbRole==="mb03_a1_observer" &&
        rt.launcher===a1Controller.launcher && rt.observer===a1Controller.observer &&
        rt.generation===a1Controller.armedGeneration &&
        rt.jobUid==="573e3868-7259-4621-bae3-329ebbb44079" && rt.executionCount===34, "FORWARD_TARGET");
    check((forward || doc?.attempt === attempt) && doc?.missionId === "MB03-MISSION-001" &&
        rt?.schema === "pbos.mb03.a1.cloud-run.v1" && rt.job === (forward?forwardResource:resource), "MANIFEST_SCOPE");
    const cfg = {
        ...(forward?{forwardNonce:doc.attempt as string}:{}),
        image: rt.image, generation: rt.generation, etag: rt.etag, creator: rt.launcher, observer: rt.observer,
        jobUid: rt.jobUid, taskSha: rt.taskSha, jobTemplateSha: rt.jobTemplateSha, executionCount: rt.executionCount,
        stateRevision: doc.mutationPolicy?.serviceRevision, launcherDbRole: rt.launcherDbRole, observerDbRole: rt.observerDbRole
    };
    check(typeof cfg.image === "string" && cfg.image.startsWith(imagePrefix + "sha256:") &&
        hash.test(cfg.image.slice(imagePrefix.length + 7)) && typeof cfg.generation === "string" &&
        /^[1-9][0-9]*$/.test(cfg.generation) && (deployed ? typeof cfg.etag === "string" && cfg.etag.length > 0 : cfg.etag === undefined) &&
        uuid4.test(cfg.jobUid) && hash.test(cfg.taskSha) && hash.test(cfg.jobTemplateSha) &&
        Number.isSafeInteger(cfg.executionCount) && cfg.executionCount >= 0 &&
        stagingPrincipal.test(cfg.creator) && stagingPrincipal.test(cfg.observer) &&
        new Set([cfg.creator, cfg.observer, controllerIdentity(), a1Controller.serviceAccount,
            ...["pbos-mb03-a1-publisher","pbos-mb03-a1-evidence","pbos-mb03-a1-state","pbos-mb03-a1-issuer","pbos-mb03-a1-reader"]
            .map(name => name + "@pbos-genesis-staging.iam.gserviceaccount.com")]).size === 9 &&
        typeof cfg.launcherDbRole === "string" && roles.test(cfg.launcherDbRole) &&
        typeof cfg.observerDbRole === "string" && roles.test(cfg.observerDbRole) &&
        new Set([cfg.launcherDbRole,cfg.observerDbRole,"mb03_a1_issuer","mb03_a1_publisher",
            "pbos_mb03_a1_state","pbos_mb03_rehearsal_executor","mb03_a1_reader"]).size === 7 &&
        typeof cfg.stateRevision === "string" && cfg.stateRevision.length <= 63 &&
        /^pbos-mb03-a1-state-[a-z0-9][a-z0-9-]*$/.test(cfg.stateRevision), "MANIFEST_PINS");
    return cfg;
}

export function readRuntime(bytes: Buffer, observedAt=Date.now()): Runtime {
    check(bytes.length > 0 && bytes.length <= 262144, "MANIFEST_SIZE");
    const doc = JSON.parse(new TextDecoder("utf-8", {fatal:true}).decode(bytes));
    const stable = staticRuntimePins(doc);
    const cfg = Object.freeze({...stable, manifest:evidenceDigest(bytes), validFrom:doc.runtime.validFrom, expires:doc.runtime.expires,
        writerRef:doc.credentials?.writer,sandboxRef:doc.credentials?.sandbox,seedSha:doc.mutationPolicy?.seedSha256,
        custodianKeySha:doc.release?.custodianKeySha256});
    if (cfg.forwardNonce) {
        check(/^projects\/pbos-genesis-staging\/secrets\/mb03-staging-writer-grant\/versions\/[1-9][0-9]*$/.test(cfg.writerRef) &&
            /^projects\/pbos-genesis-staging\/secrets\/mb03-vercel-sandbox-token\/versions\/[1-9][0-9]*$/.test(cfg.sandboxRef) &&
            hash.test(cfg.seedSha) && hash.test(cfg.custodianKeySha),"FORWARD_CREDENTIALS");
    } else check(/^projects\/pbos-genesis-staging\/secrets\/mb03-rehearsal-writer-grant\/versions\/[1-9][0-9]*$/.test(cfg.writerRef) &&
        /^projects\/pbos-genesis-staging\/secrets\/mb03-rehearsal-vercel-token\/versions\/[1-9][0-9]*$/.test(cfg.sandboxRef) &&
        hash.test(cfg.seedSha) && hash.test(cfg.custodianKeySha),"MANIFEST_RELEASE_INPUTS");
    pinsFor(cfg,observedAt);
    return cfg;
}

type Job = {
    name: string; uid: string; generation: string; observedGeneration: string; etag: string;
    deleteTime?: string; reconciling?: boolean; terminalCondition?: {type: string; state: string};
    executionCount?: number;
    template: {taskCount: number; parallelism: number; template: Execution["template"]};
};

export function verifyJob(job: Job, cfg: Runtime, actor: Actor) {
    check((cfg.forwardNonce?[forwardResource,forwardResource.replace("pbos-genesis-staging","211508256780")]:[resource,numericResource]).includes(job.name) && job.uid === cfg.jobUid &&
        job.deleteTime === undefined && (job.reconciling === undefined || job.reconciling === false) &&
        job.generation === cfg.generation && job.observedGeneration === cfg.generation &&
        job.terminalCondition?.type === "Ready" && job.terminalCondition.state === "CONDITION_SUCCEEDED", "JOB_DRIFT");
    // After RunJob, output-only job status (and potentially etag) can change. Pin
    // the actual config by the same UID, generation and full execution template.
    const count = job.executionCount === undefined ? 0 : job.executionCount;
    check(count === cfg.executionCount || (actor === "observe" && count === cfg.executionCount + 1), "JOB_COUNT");
    if (actor === "launch") check(job.etag === cfg.etag, "JOB_ETAG");
    const t = job.template;
    check(t.taskCount === 1 && t.parallelism === 1 && t.template.maxRetries === 0 &&
        t.template.serviceAccount === controllerIdentity(cfg.forwardNonce) && t.template.containers.length === 1 &&
        t.template.containers[0].image === cfg.image && evidenceDigest(evidenceJson(t)) === cfg.jobTemplateSha &&
        evidenceDigest(evidenceJson(t.template)) === cfg.taskSha, "JOB_TEMPLATE");
    if (cfg.forwardNonce) verifyForwardTask(t.template,cfg.forwardNonce);
    else verifyArmedTask(t.template,cfg);
}

export function runClient(actor: Actor, cfg: Runtime, request: typeof fetch = oneShotMutations) {
    const target = cfg.forwardNonce?forwardResource:resource;
    const principal = actor === "launch" ? cfg.creator : cfg.observer;
    let token: Awaited<ReturnType<typeof googleWorkloadToken>>;
    async function call(path: string, init: RequestInit = {}) {
        const response = await request("https://run.googleapis.com/v2/" + path, {
            ...init, redirect: "error", signal: AbortSignal.timeout(timeLeft(Math.min(cfg.expires, token.expires))),
            headers: {"Authorization": "Bearer " + token.value, "Content-Type": "application/json"}
        });
        if (response.status !== 200) {
            await response.body?.cancel();
            throw Error("A1_RUN_HTTP_" + response.status);
        }
        return boundedJson(response, 1048576);
    }
    return {
        async verify() {
            token = await googleWorkloadToken(principal, cfg.expires, request);
            verifyJob(await call(target) as Job, cfg, actor);
            if (actor === "launch") await Promise.all([cfg.writerRef,cfg.sandboxRef].map(ref=>
                verifyVersionMetadata(ref,token.value,Math.min(cfg.expires,token.expires),request,!!cfg.forwardNonce)));
        },
        async start(name: string, body: {etag: string}) {
            check(actor === "launch" && name === target && body.etag === cfg.etag, "RUN_SCOPE");
            // No CLI, polling POST, redirects, overrides or transport retry. Any error spends the send.
            return await call(target + ":run", {method: "POST", body: JSON.stringify({etag: cfg.etag})}) as {name:string};
        },
        async operation(name: string) {
            check(actor === "observe" && operationName.test(name), "OPERATION_SCOPE");
            return await call(name) as Operation;
        },
        async execution(name: string) {
            check(actor === "observe" && (cfg.forwardNonce?forwardExecutionName:executionName).test(name), "EXECUTION_SCOPE");
            return await call(name) as Execution;
        }
    };
}

const sharedFunction = "host_current";
const actorFunctions = {
    launch: [sharedFunction, "reserve", "begin_launch", "attach_operation"],
    observe: [sharedFunction, "observer_ready", "observation_target", "bind_execution"]
};
export async function runHost(actor: Actor, cfg: Runtime, db: NeonLeaseSql, request: typeof fetch = oneShotMutations) {
    const api = runClient(actor, cfg, request);
    const approved = async () => {
        pinsFor(cfg);
        await api.verify();
        if (actor === "launch") {
            const revision = await checkMutationRelay(cfg.manifest, cfg.expires, request);
            check(revision === cfg.stateRevision, "STATE_RELAY_REVISION");
        }
        const result = await db.query("SELECT mb03_a1.host_current($1::uuid,$2,$3,$4::bigint,$5::timestamptz,$6::timestamptz) AS ok",
            [cfg.forwardNonce??attempt, cfg.manifest, cfg.image.split("@")[1], cfg.generation, new Date(cfg.validFrom).toISOString(), new Date(cfg.expires).toISOString()]);
        check(result.rows.length === 1 && result.rows[0].ok === true, "ADMISSION_INACTIVE");
        return cfg;
    };
    await verifyHostDbRole(db, actorFunctions[actor]);
    const host = {db, approved};
    if (actor === "launch") {
        await reserveAndStart(host, api.start);
        return "operation-persisted";
    }
    // A restarted observer reads only the original stored operation. Never starts a job.
    for (;;) {
        await approved();
        const r = await db.query("SELECT * FROM mb03_a1.observation_target($1::uuid,$2)", [cfg.forwardNonce??attempt, cfg.manifest]);
        check(r.rows.length === 1, "NO_OBSERVATION_TARGET");
        const ref = r.rows[0];
        if (ref.operation === null) {
            // A concurrent send may already be in flight. Only pulse the pre-send marker.
            await db.query("SELECT mb03_a1.observer_ready($1)", [cfg.manifest]);
        } else {
            check(typeof ref.reservation === "string" && typeof ref.operation === "string" &&
                uuid4.test(ref.reservation) && operationName.test(ref.operation), "OBSERVATION_TARGET");
            if (ref.bound_name !== null || ref.bound_uid !== null) {
                check(typeof ref.bound_name === "string" && (cfg.forwardNonce?forwardExecutionName:executionName).test((cfg.forwardNonce?forwardResource:resource) + "/executions/" + ref.bound_name) &&
                    typeof ref.bound_uid === "string" && uuid4.test(ref.bound_uid), "BOUND_RECORD");
                return "binding-already-recorded";
            }
            const outcome = await observeAndBind(host, {reservation: ref.reservation, operation: ref.operation}, api);
            if (outcome === "bound") return outcome;
        }
        await pause(timeLeft(cfg.expires, 500));
    }
}

async function main() {
    const [actor, manifestFile, ...extra] = process.argv.slice(2);
    check((actor === "launch" || actor === "observe") && manifestFile && extra.length === 0, "HOST_ARGUMENTS");
    const cfg = readRuntime(await readFile(manifestFile));
    if (!cfg.forwardNonce) check(cfg.launcherDbRole==="mb03_a1_rehearsal_launcher" &&
        cfg.observerDbRole==="mb03_a1_rehearsal_observer", "REHEARSAL_TARGET");
    const db = await privateDb(process.env.PBOS_A1_HOST_DATABASE_URL ?? "",
        actor === "launch" ? cfg.launcherDbRole : cfg.observerDbRole, cfg.expires, !!cfg.forwardNonce);
    console.log(await runHost(actor, cfg, db));
}

if (require.main === module) main().catch(error => {
    // Provider bodies, operation names, SQL parameters, env and tokens are private.
    const code = error instanceof Error && /^A1_[A-Z_0-9]+$/.test(error.message) ? error.message : "A1_HOST_INCONCLUSIVE";
    console.error(code, "Reconcile the existing admission and provider records before any further action.");
    process.exitCode = 1;
});
