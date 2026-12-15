/** Single-shot dispatch state transitions shared by the protected host and the fixture. */
import a1Controller from "../../../pbos/production-runtime/mission001-a1-controller.json";
import candidate from "../../../infra/mb03/mission-001-forward-candidate.json";
import { a1Mode } from "../../../pbos/production-runtime/a1-rehearsals";
import {attempt} from "./rehearsal-target";
import type { NeonLeaseSql } from "../../../pbos/production-runtime/neon-fenced-lease-provider";
import { evidenceDigest, evidenceJson } from "../../../pbos/master-builder/remote-attestation";

export {attempt};
export function controllerIdentity(forwardNonce?: string): string {
    return forwardNonce ? a1Controller.serviceAccount : candidate.deployment.controllerIdentity;
}
const job = "pbos-mb03-playbook-rehearsal";
const region = "projects/pbos-genesis-staging/locations/us-west1";
export const resource = region + "/jobs/" + job;
export const forwardJob="pbos-mb03-playbook-codex";
export const forwardResource=region+"/jobs/"+forwardJob;
export const forwardExecutionName=/^projects\/(pbos-genesis-staging|211508256780)\/locations\/us-west1\/jobs\/pbos-mb03-playbook-codex\/executions\/(pbos-mb03-playbook-codex-[a-z0-9]+)$/;
export const archiveOperationSql = "SELECT mb03_a1.attach_operation($1::uuid,$2::text) AS ok";
export const uuid4 = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const sha = /^(?!0{64})[a-f0-9]{64}$/;
export const operationName = /^projects\/(pbos-genesis-staging|211508256780)\/locations\/us-west1\/operations\/[a-zA-Z0-9_-]+$/;
export const executionName = /^projects\/(pbos-genesis-staging|211508256780)\/locations\/us-west1\/jobs\/pbos-mb03-playbook-rehearsal\/executions\/(pbos-mb03-playbook-rehearsal-[a-z0-9]+)$/;
export type Pins = Readonly<{
    forwardNonce?: string; manifest: string; image: string; generation: string; etag: string; creator: string;
    taskSha: string; validFrom: number; expires: number;
}>;
interface Host {
    db: NeonLeaseSql;
    // Must independently resolve the approved pins and live job, identity, funding and decisions.
    approved(): Promise<Pins>;
}
function requireOk(ok: unknown): asserts ok {
    if (!ok) throw Error("A1_DISPATCH_BINDING");
}
export function pinsFor(p: Pins, observedAt=Date.now()) {
    if (p.forwardNonce!==undefined) requireOk(uuid4.test(p.forwardNonce) && !a1Mode(p.forwardNonce) &&
        p.generation===a1Controller.armedGeneration && p.creator===a1Controller.launcher);
    requireOk(typeof p.image === "string");
    const digest = p.image.split("@")[1];
    requireOk(sha.test(p.manifest) && sha.test(p.taskSha) && /^[1-9][0-9]*$/.test(p.generation) &&
        /^[^@\s]+@sha256:[a-f0-9]{64}$/.test(p.image) && sha.test(digest.slice(7)) &&
        typeof p.etag === "string" && p.etag.length > 0 && typeof p.creator === "string" && p.creator.length > 0 &&
        Number.isSafeInteger(p.validFrom) && Number.isSafeInteger(p.expires) &&
        p.validFrom <= observedAt && observedAt < p.expires && p.expires-p.validFrom <= 900_000);
    return digest;
}

/** Exactly one call on a committed reservation. The injected transport must never retry.
 * Deliver the private result to the observer independently of job completion. */
export async function reserveAndStart(host: Host, start: (job: string, body: {etag:string}) => Promise<Operation>) {
    const pins = Object.freeze({...await host.approved()});
    const digest = pinsFor(pins);
    const result = await host.db.query("SELECT mb03_a1.reserve($1::uuid,$2::text,$3::text,$4::bigint) AS id",
        [pins.forwardNonce??attempt,pins.manifest,digest,pins.generation]);
    const reservation = result.rows[0]?.id;
    requireOk(result.rows.length === 1 && typeof reservation === "string" && uuid4.test(reservation));
    requireOk(evidenceJson(await host.approved()) === evidenceJson(pins));
    pinsFor(pins);
    const sending = await host.db.query("SELECT mb03_a1.begin_launch($1::uuid) AS ok",[reservation]);
    requireOk(sending.rows.length === 1 && sending.rows[0].ok === true);
    pinsFor(pins);
    const resultOp = await start(pins.forwardNonce?forwardResource:resource,{etag:pins.etag});
    const {name} = resultOp;
    requireOk(typeof name === "string" && operationName.test(name));
    const attached = await host.db.query(archiveOperationSql,[reservation,name]);
    requireOk(attached.rows.length === 1 && attached.rows[0].ok === true);
    // Keep the original reference even if the provider already failed the job.
    if (resultOp.error !== undefined || resultOp.response !== undefined ||
        (resultOp.done !== undefined && resultOp.done !== false)) throw Error("A1_RUN_TERMINAL_RESPONSE");
    return {reservation, operation:name};
}

export type Execution = {
    name:string; uid:string; job:string; creator:string; createTime:string; taskCount:number; parallelism:number;
    deleteTime?:string; completionTime?:string; retriedCount?:number; cancelledCount?:number; failedCount?:number;
    template:{serviceAccount:string;maxRetries:number;containers:{image:string}[]};
};
export type Operation = {name:string;done?:boolean;error?:unknown;response?:unknown;metadata?:Execution & {"@type":string}};

/** A pending result permits a bounded read of the same operation only. */
export async function observeAndBind(host: Host, ref: Readonly<{reservation:string;operation:string}>,
    read: {operation(name:string):Promise<Operation>; execution(name:string):Promise<Execution>}) {
    const {reservation,operation} = ref;
    requireOk(uuid4.test(reservation) && operationName.test(operation));
    const pins = Object.freeze({...await host.approved()});
    const digest = pinsFor(pins);
    const op = await read.operation(operation);
    requireOk(op.name === operation && op.error === undefined && op.response === undefined && (op.done === undefined || op.done === false));
    if (op.metadata === undefined) return "pending";
    const meta = op.metadata;
    requireOk(meta && meta["@type"] === "type.googleapis.com/google.cloud.run.v2.Execution");
    if (meta.name === undefined && meta.uid === undefined) return "pending";
    const target=pins.forwardNonce?forwardResource:resource;
    const match = typeof meta.name === "string" && (pins.forwardNonce?forwardExecutionName:executionName).exec(meta.name);
    requireOk(match && match[2].length <= 63);
    if (meta.uid === undefined) return "pending";
    requireOk(typeof meta.uid === "string" && uuid4.test(meta.uid));
    const live = await read.execution(meta.name);
    const created = Date.parse(live.createTime);
    requireOk(live.name === meta.name && typeof live.uid === "string" && uuid4.test(live.uid) && live.uid === meta.uid && live.creator === pins.creator &&
        [pins.forwardNonce?forwardJob:job,target,target.replace("pbos-genesis-staging","211508256780")].includes(live.job) &&
        created >= pins.validFrom && created <= Date.now() && live.deleteTime === undefined && live.completionTime === undefined &&
        [live.retriedCount,live.cancelledCount,live.failedCount].every(n => n === undefined || n === 0) && live.taskCount === 1 && live.parallelism === 1 &&
        live.template.maxRetries === 0 && live.template.containers.length === 1 &&
        live.template.containers[0].image === pins.image &&
        live.template.serviceAccount === controllerIdentity(pins.forwardNonce) &&
        evidenceDigest(evidenceJson(live.template)) === pins.taskSha);
    requireOk(evidenceJson(await host.approved()) === evidenceJson(pins));
    pinsFor(pins);
    const bound = await host.db.query(
        "SELECT mb03_a1.bind_execution($1::uuid,$2::text,$3::text,$4::text,$5::text,$6::bigint,$7::uuid,$8::timestamptz) AS ok",
        [reservation,operation,pins.manifest,live.name,digest,pins.generation,live.uid,live.createTime]);
    requireOk(bound.rows.length === 1 && bound.rows[0].ok === true);
    return "bound";
}
