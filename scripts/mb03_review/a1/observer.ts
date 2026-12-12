/** Separate launcher and observer adapters. No default credentials or CLI entrypoint. */
import type { NeonLeaseSql } from "../../../pbos/production-runtime/neon-fenced-lease-provider";
import { evidenceDigest, evidenceJson } from "../../../pbos/master-builder/remote-attestation";

const attempt = "1de355a4-a25a-44bd-8086-ba546b5613b0";
const job = "pbos-mb03-playbook-rehearsal";
const region = "projects/pbos-genesis-staging/locations/us-west1";
const resource = region + "/jobs/" + job;
const sha = /^(?!0{64})[a-f0-9]{64}$/;
const operationName = /^projects\/(pbos-genesis-staging|211508256780)\/locations\/us-west1\/operations\/[a-zA-Z0-9_-]+$/;
const executionName = /^projects\/(pbos-genesis-staging|211508256780)\/locations\/us-west1\/jobs\/pbos-mb03-playbook-rehearsal\/executions\/(pbos-mb03-playbook-rehearsal-[a-z0-9]+)$/;
type Pins = Readonly<{
    manifest: string; image: string; generation: string; etag: string; creator: string;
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
function pinsFor(p: Pins) {
    const digest = p.image.split("@")[1];
    requireOk(sha.test(p.manifest) && sha.test(p.taskSha) && /^[1-9][0-9]*$/.test(p.generation) &&
        /^[^@\s]+@sha256:[a-f0-9]{64}$/.test(p.image) && sha.test(digest.slice(7)) &&
        p.etag && p.creator && Number.isSafeInteger(p.validFrom) && Number.isSafeInteger(p.expires) &&
        p.validFrom <= Date.now() && Date.now() < p.expires && p.expires-p.validFrom <= 900_000);
    return digest;
}

/** Exactly one call on a committed reservation. The injected transport must never retry.
 * Deliver the private result to the observer independently of job completion. */
export async function reserveAndStart(host: Host, start: (job: string, body: {etag:string}) => Promise<{name:string}>) {
    const pins = Object.freeze({...await host.approved()});
    const digest = pinsFor(pins);
    const result = await host.db.query("SELECT mb03_a1.reserve($1::uuid,$2::text,$3::text,$4::bigint) AS id",
        [attempt,pins.manifest,digest,pins.generation]);
    const reservation = result.rows[0]?.id;
    requireOk(result.rows.length === 1 && typeof reservation === "string" && reservation.length === 36);
    requireOk(evidenceJson(await host.approved()) === evidenceJson(pins));
    pinsFor(pins);
    const sending = await host.db.query("SELECT mb03_a1.begin_launch($1::uuid) AS ok",[reservation]);
    requireOk(sending.rows.length === 1 && sending.rows[0].ok === true);
    pinsFor(pins);
    const {name} = await start(resource,{etag:pins.etag});
    requireOk(typeof name === "string" && operationName.test(name));
    const attached = await host.db.query("SELECT mb03_a1.attach_operation($1::uuid,$2::text) AS ok",[reservation,name]);
    requireOk(attached.rows.length === 1 && attached.rows[0].ok === true);
    return {reservation, operation:name};
}

type Execution = {
    name:string; uid:string; job:string; creator:string; createTime:string; taskCount:number; parallelism:number;
    deleteTime?:string; completionTime?:string; retriedCount?:number; cancelledCount?:number; failedCount?:number;
    template:{serviceAccount:string;maxRetries:number;containers:{image:string}[]};
};
type Operation = {name:string;done?:boolean;error?:unknown;metadata?:Execution & {"@type":string}};

/** A pending result permits a bounded read of the same operation only. */
export async function observeAndBind(host: Host, ref: Readonly<{reservation:string;operation:string}>,
    read: {operation(name:string):Promise<Operation>; execution(name:string):Promise<Execution>}) {
    const {reservation,operation} = ref;
    requireOk(operationName.test(operation));
    const pins = Object.freeze({...await host.approved()});
    const digest = pinsFor(pins);
    const op = await read.operation(operation);
    requireOk(op.name === operation && !op.error && (op.done === undefined || op.done === false));
    if (!op.metadata?.name) return "pending";
    const meta = op.metadata;
    const match = executionName.exec(meta.name);
    requireOk(match && match[2].length <= 63 && meta["@type"] === "type.googleapis.com/google.cloud.run.v2.Execution");
    const live = await read.execution(meta.name);
    const created = Date.parse(live.createTime);
    requireOk(live.name === meta.name && live.uid && live.uid === meta.uid && live.creator === pins.creator &&
        [job,resource,resource.replace("pbos-genesis-staging","211508256780")].includes(live.job) &&
        created >= pins.validFrom && created <= Date.now() && !live.deleteTime && !live.completionTime &&
        !live.retriedCount && !live.cancelledCount && !live.failedCount && live.taskCount === 1 && live.parallelism === 1 &&
        live.template.maxRetries === 0 && live.template.containers.length === 1 &&
        live.template.containers[0].image === pins.image &&
        live.template.serviceAccount === "pbos-mb03-playbook-codex@pbos-genesis-staging.iam.gserviceaccount.com" &&
        evidenceDigest(evidenceJson(live.template)) === pins.taskSha);
    requireOk(evidenceJson(await host.approved()) === evidenceJson(pins));
    pinsFor(pins);
    const bound = await host.db.query(
        "SELECT mb03_a1.bind_execution($1::uuid,$2::text,$3::text,$4::text,$5::text,$6::bigint) AS ok",
        [reservation,operation,pins.manifest,live.name,digest,pins.generation]);
    requireOk(bound.rows.length === 1 && bound.rows[0].ok === true);
    return "bound";
}
