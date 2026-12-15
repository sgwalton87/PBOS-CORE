// Private A1 relay. The remote caller cannot select a bucket, path, verb, DB,
// storage credential or generation for lock release. The service reads its own
// release-pinned manifest. Only the independently admitted digest can reserve.
import {attempt} from "./rehearsal-target";
import {createHash} from "node:crypto";
import {oneShotMutations} from "../../../pbos/master-builder/one-shot-fetch.cjs";
import {createServer} from "node:http";
import {readFileSync} from "node:fs";
import {isDeepStrictEqual} from "node:util";
import type {NeonLeaseSql} from "../../../pbos/production-runtime/neon-fenced-lease-provider";
import {googleWorkloadToken, boundedJson, timeLeft} from "./google-identity";
import {archiveMutationSql, privateDb, verifyHostDbRole} from "./host-db";
import {assertProductionTransition} from "../../../pbos/production-runtime/status-machine";
import {verifyDisposableEvidence} from "../../../pbos/genesis-state/genesis-state-repository";
import type {ProductionStatus, DisposableEvidenceRecord} from "../../../pbos/production-runtime/contracts";
import {expectedForwardClaim} from "../../../pbos/production-runtime/mission-forward-claim";
import prior from "../../../infra/mb03/mission-001-continuation-review.json";
import {forwardResource} from "./observer";
import routes from "../../../pbos/genesis-state/mb03-storage-routes.json";
import {rehearsalWorker} from "../../../pbos/master-builder/vercel-remote-provider";


const stateName = "rehearsals/"+attempt+"/state/genesis-state.json";
const journalName = "pbos-dispatch/rehearsals/"+attempt;
const principal = "pbos-mb03-a1-state@pbos-genesis-staging.iam.gserviceaccount.com";
const maxWire = 32 * 1024 * 1024;
const generation = /^[1-9][0-9]{0,19}$/;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const sha = /^(?!0{64})[a-f0-9]{64}$/;
const hash = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");
function check(v: unknown, reason: string): asserts v { if (!v) throw Error(reason); }
type Obj = Record<string,unknown>;
function record(v: unknown): v is Obj {return !!v && typeof v==="object" && !Array.isArray(v);}
function rows(v: unknown): Obj[] {
    check(Array.isArray(v) && v.every(record),"A1_STATE_ROWS");
    return v;
}
function digits(v: unknown) { return typeof v==="string" && generation.test(v); }

export function mutationPolicy(raw: Buffer, packageBytes: Buffer) {
    const file = JSON.parse(raw.toString("utf8"));
    const policy = file.mutationPolicy;
    const forward=file.runtime?.job===forwardResource;
    check((forward?uuid.test(file.attempt) && file.attempt!==attempt:file.attempt===attempt) && record(policy) && digits(policy.seedGeneration) &&
        typeof policy.seedSha256==="string" && sha.test(policy.seedSha256) &&
        Number.isSafeInteger(policy.maxReplacements) && (forward?policy.maxReplacements===0:Number(policy.maxReplacements)>0) &&
        Number(policy.maxReplacements)<=2147483647 && policy.sourceSha===rehearsalWorker.source &&
        typeof policy.serviceRevision==="string" && /^pbos-mb03-a1-state-[a-z0-9-]+$/.test(policy.serviceRevision) &&
        policy.serviceRevision.length<=63 && Number.isSafeInteger(policy.deadline) && policy.deadline===file.runtime.expires, "A1_MUTATION_POLICY");
    check(packageBytes.length>0 && packageBytes.length<=1048576,"A1_MUTATION_PACKAGE");
    const parsed=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(packageBytes));
    const signed=forward?parsed:parsed?.approval;
    check(record(signed) && record(signed.payload) && signed.payload.nonce===file.attempt &&
        signed.payload.a1ManifestSha256===hash(raw) && typeof signed.payload.scopeDigest==="string" &&
        sha.test(signed.payload.scopeDigest) && typeof signed.signatureBase64==="string" &&
        /^[A-Za-z0-9+/]{86}==$/.test(signed.signatureBase64),"A1_MUTATION_PACKAGE");
    const forwardBody=forward?JSON.stringify(expectedForwardClaim(file.attempt,signed.payload.scopeDigest)):undefined;
    return {forwardBody,manifest:hash(raw),seed:String(policy.seedGeneration),seedSha:policy.seedSha256,
        packageSha:hash(packageBytes),scope:signed.payload.scopeDigest,approval:hash(signed.signatureBase64),
        limit:Number(policy.maxReplacements),deadline:Number(policy.deadline),revision:policy.serviceRevision};
}
type Policy = ReturnType<typeof mutationPolicy>;

// The seed is pinned independently. Only state for this one disposable run may
// evolve. Credentials, trust, grants, canonical state and neighboring entries
// are never accepted as new fields or mutable collections on this route.
export function checkStateTransition(before: string, after: string) {
    const previous = JSON.parse(before), next = JSON.parse(after);
    const ns = "mb03-rehearsal-"+attempt;
    check(record(previous) && record(next) && previous.disposableNamespace===ns &&
        next.disposableNamespace===ns, "A1_STATE_NAMESPACE");
    const mutable = ["productionRuns","productionStages","productionEvents","executionLeases","disposableEvidence","missionQueue"];
    for (const key of new Set([...Object.keys(previous),...Object.keys(next)])) {
        if (!mutable.includes(key)) check(isDeepStrictEqual(previous[key],next[key]),"A1_STATE_PROTECTED_FIELD");
    }
    const queue = rows(next.missionQueue), originalQueue = rows(previous.missionQueue);
    check(queue.length===1 && originalQueue.length===1 && queue[0].missionId==="MB03-MISSION-001" &&
        queue[0].systemId==="PLAYBOOK-SYSTEM-001" && queue[0].approvalRequired===true, "A1_STATE_QUEUE");
    // A status change may attach evidence, a blocking run or the completion time.
    for (const key of new Set([...Object.keys(queue[0]),...Object.keys(originalQueue[0])]))
        if (!["status","evidenceIds","blockedRunId","executionBlocker"].includes(key))
            check(isDeepStrictEqual(originalQueue[0][key],queue[0][key]),"A1_STATE_QUEUE");
    const runs = rows(next.productionRuns), prior = rows(previous.productionRuns ?? []);
    check(runs.length===1 && prior.length<=1,"A1_STATE_RUN");
    const run = runs[0], lineage = run.disposableAttempt;
    check(typeof run.runId==="string" && uuid.test(run.runId) && (!prior.length || prior[0].runId===run.runId) &&
        run.authorizationArtifactId==="hosted-approval:"+attempt && run.repository==="sgwalton87/playbook-platform" &&
        run.startingCommit===rehearsalWorker.source && run.systemId==="PLAYBOOK-SYSTEM-001" &&
        run.autonomousContinuation===false && record(lineage) && lineage.attemptId===attempt &&
        lineage.namespace===ns && lineage.missionId==="MB03-MISSION-001","A1_STATE_LINEAGE");
    check(typeof lineage.approvalDigest==="string" && sha.test(lineage.approvalDigest) &&
        typeof lineage.scopeDigest==="string" && sha.test(lineage.scopeDigest) &&
        ["AUTHORIZED","QUEUED","STARTING","RUNNING","VALIDATING","PAUSED","BLOCKED","FAILED","CANCELLED"].includes(String(run.status)),
        "A1_STATE_MISSION_STATUS");
    if (!prior.length) check(run.status==="AUTHORIZED","A1_STATE_FIRST_CLAIM");
    else {
        const old = prior[0], oldLineage=old.disposableAttempt;
        check(record(oldLineage) && lineage.approvalDigest===oldLineage.approvalDigest &&
            lineage.scopeDigest===oldLineage.scopeDigest && run.actorId===old.actorId &&
            run.startedAt===old.startedAt && run.startingBranch===old.startingBranch,"A1_STATE_LINEAGE");
        assertProductionTransition(old.status as ProductionStatus,run.status as ProductionStatus);
    }
    check(verifyDisposableEvidence((next.disposableEvidence ?? []) as DisposableEvidenceRecord[]),"A1_STATE_EVIDENCE_CHAIN");
    for (const key of ["productionStages","productionEvents","executionLeases","disposableEvidence"]) {
        const old = rows(previous[key] ?? []), values = rows(next[key] ?? []);
        check(values.length>=old.length && values.every(item=>item.runId===run.runId),"A1_STATE_SCOPE");
        if (key==="productionStages") {
            check(new Set(values.map(item=>item.stageId)).size===values.length &&
                old.every(item=>values.some(row=>row.stageId===item.stageId && row.type===item.type &&
                row.startedAt===item.startedAt)),"A1_STATE_STAGE");
        }
        if (key==="executionLeases") check(values.length===1 && values[0].repository===run.repository &&
            (!old.length || values[0].leaseId===old[0].leaseId),"A1_STATE_LEASE");
        if (key==="productionEvents" || key==="disposableEvidence")
            check(isDeepStrictEqual(old,values.slice(0,old.length)),"A1_STATE_HISTORY");
    }
}

type StorageCredential = {value:string;expires:number};
export async function applyMutation(input: unknown, policy: Policy, db: NeonLeaseSql,
    credential: () => Promise<StorageCredential>, http: typeof fetch = oneShotMutations, stopped?: AbortSignal) {
    check(record(input) && record(input.proof),"A1_MUTATION_REQUEST");
    const {kind,expected,body,proof} = input;
    check((kind==="state" || kind==="journal") && typeof expected==="string" &&
        (kind==="state"?digits(expected):expected==="0") && typeof body==="string" &&
        Buffer.byteLength(body)>0 && Buffer.byteLength(body)<maxWire && proof.manifest===policy.manifest &&
        typeof proof.entry==="string" && uuid.test(proof.entry) && typeof proof.owner==="string" && uuid.test(proof.owner) &&
        digits(proof.fence) && typeof proof.execution==="string" && proof.execution.length<=63 &&
        (policy.forwardBody?/^pbos-mb03-playbook-codex-[a-z0-9]+$/:/^pbos-mb03-playbook-rehearsal-[a-z0-9]+$/).test(proof.execution) && Number.isSafeInteger(proof.expires),"A1_MUTATION_REQUEST");
    const deadline = Math.min(Number(proof.expires),policy.deadline);
    timeLeft(deadline);
    if (policy.forwardBody) {
        check(kind==="journal" && expected==="0" && body===policy.forwardBody,"A1_FORWARD_JOURNAL_SCOPE");
    } else if (kind==="journal") {
        const detail = JSON.parse(body);
        check(record(detail) && Object.keys(detail).sort().join(",")==="bindingDigest,sourceSha" &&
            typeof detail.bindingDigest==="string" && sha.test(detail.bindingDigest) &&
            detail.sourceSha===rehearsalWorker.source,"A1_JOURNAL_SCOPE");
    }
    const digest=hash(body);
    const {rows:claims}=await db.query("SELECT mb03_a1.reserve_mutation($1::uuid,$2,$3,$4::uuid,$5::bigint,$6,$7,$8,$9,$10::integer,$11) AS ticket",
        [proof.entry,policy.manifest,proof.execution,proof.owner,proof.fence,kind,expected,digest,policy.seed,policy.limit,policy.packageSha]);
    const ticket=claims[0]?.ticket;
    check(claims.length===1 && typeof ticket==="string" && uuid.test(ticket),"A1_MUTATION_OCCUPIED");
    const auth=await credential();
    const expires=Math.min(auth.expires,deadline);
    const signal=()=>{
        const timeout=AbortSignal.timeout(timeLeft(expires,5000));
        return stopped ? AbortSignal.any([timeout,stopped]) : timeout;
    };
    const headers={authorization:"Bearer "+auth.value};
    async function advance(phase:string, observed:string|null=null) {
        stopped?.throwIfAborted();
        timeLeft(expires);
        const {rows:r}=await db.query("SELECT mb03_a1.advance_mutation($1::uuid,$2,$3,$4) AS ok",[ticket,digest,phase,observed]);
        check(r.length===1 && r[0].ok===true,"A1_MUTATION_WITHDRAWN");
        timeLeft(expires);
    }
    const bucket=policy.forwardBody?routes.missionJournalBucket:kind==="state"?routes.rehearsalBucket:routes.rehearsalJournalBucket;
    const media=(name:string)=>new URL("https://storage.googleapis.com/storage/v1/b/"+bucket+"/o/"+encodeURIComponent(name));
    async function retain(phase:string,name:string,match:string,response:Response) {
        // Preserve the provider's bytes before parsing. Only approved response
        // headers are private-record fields; request Authorization is never copied.
        const chunks:Buffer[]=[];
        const reader=response.body?.getReader();
        let length=0, complete=true;
        try {
            while(reader) {
                const part=await reader.read(); if(part.done) break;
                const available=8192-length;
                chunks.push(Buffer.from(part.value.subarray(0,available)));
                length+=Math.min(available,part.value.length);
                if(part.value.length>available){complete=false;await reader.cancel();break;}
            }
        } catch {complete=false;} finally {reader?.releaseLock();}
        const bytes=Buffer.concat(chunks), selected:Record<string,string>={};
        for(const h of ["date","x-guploader-uploadid","x-goog-request-id","x-goog-generation","etag","content-type"]) {
            const value=response.headers.get(h); if(value!==null && value.length<=2048) selected[h]=value;
        }
        const wire=JSON.stringify({principal,bucket,name,ifGenerationMatch:match,method:phase==="release-sent"?"DELETE":"POST",
            status:response.status,headers:selected,bodyBase64:bytes.toString("base64"),complete});
        const saved=await db.query(archiveMutationSql,[ticket,digest,phase,wire]);
        check(saved.rows.length===1 && saved.rows[0].ok===true && complete,"A1_STORAGE_ARCHIVE");
        return bytes;
    }
    async function put(phase:string,name:string,version:string,bytes:string) {
        const target=new URL("https://storage.googleapis.com/upload/storage/v1/b/"+bucket+"/o");
        target.search=new URLSearchParams({uploadType:"media",name,ifGenerationMatch:version,fields:"bucket,name,generation,size,md5Hash"}).toString();
        const md5=createHash("md5").update(bytes).digest("base64");
        const res=await http(target,{method:"POST",redirect:"error",signal:signal(),body:bytes,
            headers:{...headers,"content-type":"application/json","content-md5":md5}});
        const raw=await retain(phase,name,version,res);
        check(res.status===200,"A1_STORAGE_HTTP_"+res.status);
        const meta=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(raw));
        check(record(meta) && meta.bucket===bucket && meta.name===name && digits(meta.generation) &&
            meta.md5Hash===md5 && meta.size===String(Buffer.byteLength(bytes)),"A1_STORAGE_RECEIPT");
        return String(meta.generation);
    }
    let stored:string;
    if (kind==="journal") {
        // Re-read retention under the actual writer identity too.
        const url=new URL("https://storage.googleapis.com/storage/v1/b/"+bucket);
        url.searchParams.set("fields","retentionPolicy,lifecycle,iamConfiguration");
        const rsp=await http(url,{headers,redirect:"error",signal:signal()});
        check(rsp.status===200,"A1_JOURNAL_METADATA");
        const retention=await boundedJson(rsp,16384) as {
            retentionPolicy?:{isLocked?:boolean;retentionPeriod?:string};
            lifecycle?:{rule?:unknown[]};iamConfiguration?:{publicAccessPrevention?:string;uniformBucketLevelAccess?:{enabled?:boolean}}
        };
        check(retention.retentionPolicy?.isLocked===true && Number(retention.retentionPolicy.retentionPeriod)>=31536000 &&
            retention.iamConfiguration?.publicAccessPrevention==="enforced" && retention.iamConfiguration.uniformBucketLevelAccess?.enabled===true &&
            !retention.lifecycle?.rule?.length,"A1_JOURNAL_RETENTION");
        await advance("journal-sent");
        const name=policy.forwardBody ? prior.decision.reservation.slice(("gs://"+bucket+"/").length)+".successor-3":journalName;
        if(policy.forwardBody) check(prior.decision.reservation+".successor-3"==="gs://"+bucket+"/"+name &&
            /^pbos-dispatch\/[a-f0-9]{64}\.successor-3$/.test(name),"A1_FORWARD_JOURNAL_PATH");
        stored=await put("journal-sent",name,"0",body);
        await advance("done",stored);
    } else {
        const source=media(stateName);
        source.search=new URLSearchParams({alt:"media",ifGenerationMatch:expected}).toString();
        const orig=await http(source,{headers,redirect:"error",signal:signal()});
        const size=Number(orig.headers.get("content-length"));
        check(orig.status===200 && orig.headers.get("x-goog-generation")===expected &&
            Number.isSafeInteger(size) && size>0 && size<maxWire && !orig.headers.get("content-encoding"),"A1_STATE_PREDECESSOR");
        const before=await orig.text();
        check(Buffer.byteLength(before)===size && (expected!==policy.seed || hash(before)===policy.seedSha),"A1_STATE_SEED");
        checkStateTransition(before,body);
        const lineage=JSON.parse(body).productionRuns[0].disposableAttempt;
        check(lineage.approvalDigest===policy.approval && lineage.scopeDigest===policy.scope,"A1_STATE_SIGNED_SCOPE");
        const lock=stateName+".lock";
        await advance("lock-sent");
        const held=await put("lock-sent",lock,"0",JSON.stringify({expectedGeneration:expected}));
        await advance("state-sent",held);
        stored=await put("state-sent",stateName,expected,body);
        await advance("release-sent",stored);
        const release=media(lock);
        release.searchParams.set("ifGenerationMatch",held);
        const result=await http(release,{method:"DELETE",headers,redirect:"error",signal:signal()});
        await retain("release-sent",lock,held,result);
        check(result.status===204,"A1_LOCK_RELEASE_HTTP_"+result.status);
        await advance("done",held);
    }
    return {kind,expected,execution:proof.execution,digest,generation:stored};
}

// The private service has one independently deployed GCP identity, one database
// role and one bounded manifest. Launcher readiness does not confer the controller entry required for mutation.
if (require.main===module) {
    // Mount a private directory in the inert release. The issued file may arrive
    // later. Never use its mere existence as authority for a storage operation.
    const server=createServer(async(req,res)=>{
        try {
            const policy=mutationPolicy(readFileSync("/var/run/mb03-a1/manifest.json"),readFileSync("/var/run/mb03-a1/package.json"));
            check(process.env.K_REVISION===policy.revision,"A1_STATE_REVISION");
            const abort=new AbortController();
            res.once("close",()=>{ if (!res.writableEnded) abort.abort(); });
            const db=await privateDb(process.env.PBOS_A1_HOST_DATABASE_URL ?? "",
                policy.forwardBody ? "pbos_mb03_a1_state" : "mb03_a1_rehearsal_state",policy.deadline,!!policy.forwardBody);
            await verifyHostDbRole(db,["reserve_mutation","advance_mutation","retain_mutation_response"]);
            if (req.method==="GET" && req.url==="/v1/ready") {
                await googleWorkloadToken(principal,policy.deadline);
                res.writeHead(200,{"content-type":"application/json","cache-control":"no-store"}).end(
                    JSON.stringify({manifest:policy.manifest,revision:policy.revision,status:"STATE_RELAY_READY"}));
                return;
            }
            check(req.method==="POST" && req.url==="/v1/mutation" &&
                req.headers["content-type"]==="application/json","A1_INGRESS");
            const size=Number(req.headers["content-length"]);
            check(Number.isSafeInteger(size) && size>0 && size<=maxWire,"A1_INGRESS_SIZE");
            const parts:Buffer[]=[]; let received=0;
            for await (const chunk of req) {
                received+=chunk.length; check(received<=size,"A1_INGRESS_SIZE");parts.push(chunk);
            }
            check(received===size,"A1_INGRESS_SIZE");
            const receipt=await applyMutation(JSON.parse(Buffer.concat(parts).toString("utf8")),policy,db,
                ()=>googleWorkloadToken(principal,policy.deadline),oneShotMutations,abort.signal);
            res.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify(receipt));
        } catch (err) {
            const code=err instanceof Error && /^A1_[A-Z0-9_]+$/.test(err.message)?err.message:"A1_MUTATION_UNCONFIRMED";
            console.error(code);
            res.writeHead(409,{"content-type":"application/json"}).end(JSON.stringify({code}));
        }
    });
    server.requestTimeout=20000;
    server.listen(Number(process.env.PORT ?? 8080));
}
