/** Private, read-only evidence collection. No admission, dispatch or binding methods.
 * The verifier may collect a spent attempt after its execution authority has expired. */
import {readFileSync, openSync, closeSync, fsyncSync, writeFileSync, lstatSync, realpathSync} from "node:fs";
import {dirname,resolve} from "node:path";
import {evidenceDigest, evidenceJson} from "../../../pbos/master-builder/remote-attestation";
import type {NeonLeaseSql} from "../../../pbos/production-runtime/neon-fenced-lease-provider";
import {boundedText} from "../../../pbos/production-runtime/a1-response";
import {googleWorkloadToken,timeLeft} from "./google-identity";
import {privateDb,verifyHostDbRole} from "./host-db";
import {attempt,resource as rehearsalResource,executionName as rehearsalExecutionName,forwardResource,forwardExecutionName,operationName,uuid4} from "./observer";
import {readArchivedPackage} from "./issuer";
import {readRuntime} from "./cloud-run-host";
import {verifyArmedTask,verifyForwardTask} from "./job-contract";

const principal="pbos-mb03-a1-reader@pbos-genesis-staging.iam.gserviceaccount.com";
const readerRole="mb03_a1_reader";

const executionType="type.googleapis.com/google.cloud.run.v2.Execution";
const zeroCounters=["runningCount","failedCount","cancelledCount","retriedCount"];
const sha=/^(?!0{64})[a-f0-9]{64}$/;
type ProviderRead={resource:string;collectedAt:string;status:number;bodyBase64:string;requestId:string|null};
type Snapshot={admission:Record<string,any>;evidence:Record<string,any>|null;mutations:Record<string,any>[]};
function check(value:unknown): asserts value {if(!value) throw Error("A1_RETROSPECTIVE_MISMATCH");}

// Obtain the partial or complete ledger at one database statement snapshot.
// No bearer, ticket, reservation or entry capability is selected.
export async function snapshot(db:NeonLeaseSql, manifest:string,nonce:string=attempt):Promise<Snapshot> {
    check(sha.test(manifest));
    await verifyHostDbRole(db,["review_admission","review_evidence","review_mutation_responses"]);
    const {rows}=await db.query<Snapshot>(`SELECT to_jsonb(a) AS admission,
        (SELECT to_jsonb(e) FROM mb03_a1.review_evidence(a.manifest,a.evidence_digest) e) AS evidence,
        coalesce((SELECT jsonb_agg(to_jsonb(m) ORDER BY m.kind,m.expected)
            FROM mb03_a1.review_mutation_responses(a.manifest,a.execution) m),'[]'::jsonb) AS mutations
        FROM mb03_a1.review_admission($1::text) a`,[manifest]);
    check(rows.length===1 && rows[0].admission?.manifest===manifest &&
        rows[0].admission.attempt===nonce && Array.isArray(rows[0].mutations));
    return rows[0];
}

function iso(value:unknown) {
    check(typeof value==="string" && Number.isFinite(Date.parse(value)));
    return new Date(value).toISOString();
}
function decode(record:ProviderRead|null) {
    check(record?.status===200);
    return JSON.parse(Buffer.from(record.bodyBase64,"base64").toString("utf8"));
}

export async function collect(db:NeonLeaseSql, bytes:Buffer, deadline:number, http:typeof fetch=fetch) {
    const manifest=evidenceDigest(bytes);
    const doc=JSON.parse(bytes.toString("utf8"));
    const nonce=doc.runtime?.job===forwardResource?doc.attempt:attempt;
    check(uuid4.test(nonce));
    const data=await snapshot(db,manifest,nonce);
    const a=data.admission;
    // Historical parsing uses the DB's original admission clock. The new private
    // read deadline grants no runtime extension, even for a historical success.
    const cfg=readRuntime(bytes,Date.parse(iso(a.valid_from)));
    const resource=cfg.forwardNonce?forwardResource:rehearsalResource;
    const executionName=cfg.forwardNonce?forwardExecutionName:rehearsalExecutionName;
    const fullJobName=resource.replace("pbos-genesis-staging","211508256780");
    check(a.job_generation===cfg.generation && a.release_digest===cfg.image.split("@")[1] &&
        a.writer_ref===cfg.writerRef && a.sandbox_ref===cfg.sandboxRef && sha.test(a.package_sha) &&
        a.policy_sha===JSON.parse(bytes.toString("utf8")).policySha && cfg.expires===Date.parse(iso(a.expires)) &&
        cfg.validFrom===Date.parse(iso(a.valid_from)) && typeof a.lease_active==="boolean" &&
        typeof a.nonce_matches==="boolean" && [cfg.creator,cfg.observer].every(p=>p!==principal) &&
        [cfg.launcherDbRole,cfg.observerDbRole].every(role=>role!==readerRole));
    const canonical=a.execution===null?null:resource+"/executions/"+a.execution;
    check(a.operation===null || (typeof a.operation==="string" && operationName.test(a.operation)));
    check(canonical===null || (typeof a.execution==="string" && a.execution.length<=63 &&
        executionName.test(canonical) && uuid4.test(a.execution_uid)));
    const identity=await googleWorkloadToken(principal,deadline,http);
    const read=async (name:string):Promise<ProviderRead|null>=>{
        try {
            const response=await http("https://run.googleapis.com/v2/"+name,{
                method:"GET",redirect:"error",cache:"no-store",headers:{authorization:"Bearer "+identity.value},
                signal:AbortSignal.timeout(timeLeft(Math.min(identity.expires,deadline)))});
            const raw=await boundedText(response,1048576);
            return {resource:name,collectedAt:new Date().toISOString(),status:response.status,
                requestId:response.headers.get("x-goog-request-id"),bodyBase64:Buffer.from(raw).toString("base64")};
        } catch {return null;}
    };
    // Read independently. A missing operation cannot erase a known execution.
    const operation=a.operation ? await read(a.operation) : null;
    let execution=canonical ? await read(canonical) : null;
    let correlation="INCONCLUSIVE";
    try {
        const op=decode(operation);
        check(op.name===a.operation);
        const ref=op.response??op.metadata;
        check(ref?.["@type"]===executionType && typeof ref.name==="string" && uuid4.test(ref.uid));
        const parsed=executionName.exec(ref.name);
        check(parsed && parsed[2].length<=63);
        // A terminal operation may arrive before the observer records a binding.
        // Retain that exact resource for investigation, but never infer a binding.
        if (!canonical) execution=await read(ref.name);
        check(canonical && parsed[2]===a.execution && ref.uid===a.execution_uid);
        for(const link of [op.metadata,op.response]) if(link!==undefined){
            check(link?.["@type"]===executionType && link.uid===ref.uid && link.name===ref.name);
        }
        const actual=decode(execution);
        check(executionName.exec(actual.name)?.[2]===a.execution && actual.uid===a.execution_uid &&
            [resource,fullJobName,resource.split("/").pop()].includes(actual.job) && actual.creator===cfg.creator &&
            iso(actual.createTime)===iso(a.execution_created_at) && Date.parse(actual.createTime)>=Date.parse(iso(a.sending_at)) &&
            Date.parse(actual.createTime)>=cfg.validFrom && Date.parse(actual.createTime)<cfg.expires &&
            actual.taskCount===1 && actual.parallelism===1 && actual.template?.maxRetries===0 &&
            actual.template.containers.length===1 && actual.template.containers[0].image===cfg.image &&
            actual.template.serviceAccount==="pbos-mb03-playbook-codex@pbos-genesis-staging.iam.gserviceaccount.com" &&
            evidenceDigest(evidenceJson(actual.template))===cfg.taskSha);
        if(cfg.forwardNonce) verifyForwardTask(actual.template,cfg.forwardNonce);
        else verifyArmedTask(actual.template,cfg);
        const conditions=actual.conditions?.filter((c:{type:string})=>c.type==="Completed");
        check(op.done===true && conditions?.length===1 && !actual.deleteTime && !actual.reconciling &&
            Date.parse(iso(actual.completionTime))>=Date.parse(actual.createTime) && Date.parse(actual.completionTime)<=Date.now());
        if(conditions[0].state==="CONDITION_FAILED" && op.error && !op.response) correlation="OBSERVED_FAILED";
        if(conditions[0].state==="CONDITION_SUCCEEDED" && op.response && op.error===undefined &&
            actual.succeededCount===1 && zeroCounters.every(n=>actual[n]===undefined||actual[n]===0)) {
            correlation="OBSERVED_SUCCEEDED";
        }
    } catch { /* Unavailable, malformed, incomplete or conflicting observations are inconclusive. */ }
    const summary={schema:"pbos.mb03.a1.retrospective-summary.v1",manifestSha256:manifest,
        packageSha256:a.package_sha,execution:canonical,executionUid:a.execution_uid,operation:a.operation,
        writerRef:a.writer_ref,sandboxRef:a.sandbox_ref,taskSha256:cfg.taskSha,generation:cfg.generation,image:cfg.image,
        correlation,packageVerified:false,revoked:a.revoked_at!==null,nonceConsumed:a.consumed_at!==null && a.nonce_matches===true,
        leaseActive:a.lease_active,workerEvidenceSha256:a.evidence_digest,startedAt:a.started_at===null?null:iso(a.started_at),
        originalCollectionAt:iso(a.collected_at)};
    return {schema:"pbos.mb03.a1.retrospective.v1",collectedAt:new Date().toISOString(),manifest,...data,operation,execution,summary};
}

export function savePrivate(path:string, packet:unknown){
    const dir=dirname(resolve(path));
    const info=lstatSync(dir);
    check(dir===realpathSync(dir) && info.isDirectory() && info.uid===process.getuid?.() && (info.mode&0o077)===0);
    const fd=openSync(resolve(path),"wx",0o600);
    try {writeFileSync(fd,JSON.stringify(packet));fsyncSync(fd);} finally {closeSync(fd);}
}

async function main(){
    const [manifest,output,signedFile,publicFile,...extra]=process.argv.slice(2);
    check(manifest && output && extra.length===0 && Boolean(signedFile)===Boolean(publicFile));
    const bytes=readFileSync(manifest);
    check(bytes.length>0 && bytes.length<=262144);
    const deadline=Date.now()+30000;
    const forward=JSON.parse(bytes.toString("utf8")).runtime?.job===forwardResource;
    const db=await privateDb(process.env.PBOS_A1_HOST_DATABASE_URL??"",
        forward ? readerRole : "mb03_a1_rehearsal_reader",deadline,forward);
    const packet=await collect(db,bytes,deadline);
    if (signedFile && publicFile && packet.summary.startedAt) {
        try {
            const signed=readFileSync(signedFile);
            check(evidenceDigest(signed)===packet.summary.packageSha256);
            readArchivedPackage(bytes,signed,readFileSync(publicFile,"utf8"),Date.parse(packet.summary.startedAt));
            packet.summary.packageVerified=true;
        } catch { /* Preserve contradictory evidence with packageVerified=false. */ }
    }
    savePrivate(output,packet);
    console.log(JSON.stringify(packet.summary));
    if(packet.summary.correlation!=="OBSERVED_SUCCEEDED" || !packet.summary.packageVerified) process.exitCode=2;
}
if(require.main===module) main().catch(()=>{console.error("A1_RETROSPECTIVE_INCONCLUSIVE");process.exitCode=1;});
