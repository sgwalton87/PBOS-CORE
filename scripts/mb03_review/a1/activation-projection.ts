// Read-only projection. This module has no Cloud SDK, client or update method.
import a1Controller from "../../../pbos/production-runtime/mission001-a1-controller.json";
import {ackDrill} from "./rehearsal-target";
import {verifyArmedTask,verifyForwardTask} from "./job-contract";
import {readFileSync} from "node:fs";
import {isDeepStrictEqual} from "node:util";
import {evidenceDigest,evidenceJson} from "../../../pbos/master-builder/remote-attestation";
import {attempt,controllerIdentity,forwardResource,resource as rehearsalResource,uuid4} from "./observer";

const schema = "pbos.mb03.a1.activation-projection.v1";
const hash = (value: unknown) => evidenceDigest(evidenceJson(value));
const sha = /^(?!0{64})[a-f0-9]{64}$/;
const generation = /^[1-9][0-9]{0,18}$/;
const inertArgs = ["./node_modules/.bin/tsx","pbos/tools/mb03-protected-playbook-codex.ts","--verify-rehearsal-bindings"];
const drill = "PBOS_REHEARSAL_DRAFT_ACK_DRILL";
const transient = ["PBOS_REHEARSAL_WRITER_GRANT_JSON","PBOS_VERCEL_SANDBOX_TOKEN"];
type Obj = Record<string,any>;
function obj(value:unknown): value is Obj { return !!value && typeof value==="object" && !Array.isArray(value); }
function check(ok:unknown): asserts ok { if (!ok) throw Error("A1_ACTIVATION_PROJECTION"); }
function validGen(value:unknown):value is string {return typeof value==="string" && generation.test(value);}
function validTag(value:unknown):value is string {return typeof value==="string" && value.length>0 && value.length<=256 && !/[\x00-\x1f\x7f]/.test(value);}

// Capture the inert template from the Cloud Run v2 representation. Byte-hash the
// entire canonical objects, including volumes, IDs, entrypoint and any unknown fields.
export function projectActivation(job:unknown,forwardNonce?:string) {
    const resource=forwardNonce?forwardResource:rehearsalResource;
    check(obj(job) && [resource,resource.replace("pbos-genesis-staging","211508256780")].includes(job.name) &&
        uuid4.test(job.uid) && validTag(job.etag) && validGen(job.generation) && job.observedGeneration===job.generation &&
        !job.deleteTime && !job.reconciling && job.terminalCondition?.type==="Ready" &&
        job.terminalCondition.state==="CONDITION_SUCCEEDED");
    const count=job.executionCount??0;
    check(Number.isSafeInteger(count) && count>=0);
    const original=job.template;
    check(obj(original) && original.taskCount===1 && original.parallelism===1 && obj(original.template));
    const desired=structuredClone(original), task=desired.template;
    check(task.maxRetries===0 && task.serviceAccount===controllerIdentity(forwardNonce) &&
        Array.isArray(task.containers) && task.containers.length===1);
    const c=task.containers[0];
    check(obj(c) && isDeepStrictEqual(c.command,["/usr/local/bin/mb03-stage-secrets"]) && isDeepStrictEqual(c.args,forwardNonce?[...inertArgs.slice(0,-1),"--recover-plan-ready"]:inertArgs) && Array.isArray(c.env));
    const env=new Map<string,Obj>();
    for (const value of c.env) {
        check(obj(value) && typeof value.name==="string" && !env.has(value.name));
        env.set(value.name,value);
    }
    const literal=(name:string,value:string)=>isDeepStrictEqual(env.get(name),{name,value});
    if(forwardNonce){
        check(literal("PBOS_MISSION_EXECUTION_APPROVED","false") && literal("PBOS_SUCCESSOR_OWNER_NONCE",forwardNonce)
            && !env.has(drill) && transient.every(name=>!env.has(name)));
        c.args[2]="--forward-continuation";
        env.get("PBOS_MISSION_EXECUTION_APPROVED")!.value="true";
    } else {
        check(literal("PBOS_MISSION_EXECUTION_APPROVED","false") && literal("PBOS_REHEARSAL_EXECUTION_APPROVED","false") &&
            literal("PBOS_REHEARSAL_STORAGE_ID",attempt) && literal("PBOS_STATE_NAMESPACE","mb03-rehearsal-"+attempt) &&
            literal("PBOS_REHEARSAL_WRITER_BOT_ID","365019426") && !env.has(drill) && transient.every(name=>!env.has(name)));
        c.args[2]="--disposable-rehearsal";
        env.get("PBOS_REHEARSAL_EXECUTION_APPROVED")!.value="true";
        if (ackDrill) c.env.push({name:drill,value:"withhold-one-create-response"});
    }
    const seedSha=env.get("PBOS_REHEARSAL_STATE_SHA256")?.value;
    const custodianKeySha=env.get("PBOS_APPROVAL_PUBLIC_KEY_SHA256")?.value;
    check((forwardNonce || typeof seedSha==="string" && sha.test(seedSha)) && typeof custodianKeySha==="string" && sha.test(custodianKeySha));
    const prefix="us-west1-docker.pkg.dev/pbos-genesis-staging/pbos-executor/mb03-playbook-controller@sha256:";
    check(typeof c.image==="string" && c.image.startsWith(prefix) && sha.test(c.image.slice(prefix.length)));
    try { if(forwardNonce) verifyForwardTask(task,forwardNonce); else verifyArmedTask(task,{seedSha,custodianKeySha}); }
    catch { throw Error("A1_ACTIVATION_PROJECTION"); }
    return {schema,job:resource,jobUid:job.uid,inertGeneration:job.generation,inertEtag:job.etag,executionCount:count,
        inertTaskSha:hash(original.template),inertJobTemplateSha:hash(original),
        armedTaskSha:hash(task),armedJobTemplateSha:hash(desired)};
}

export function assertActivation(projection:unknown,runtime:unknown,afterActivation:boolean,forward=false) {
    const resource=forward?forwardResource:rehearsalResource;
    check(obj(projection) && obj(runtime));
    const p=projection;
    check(isDeepStrictEqual(Object.keys(p).sort(),["armedJobTemplateSha","armedTaskSha","executionCount","inertEtag",
        "inertGeneration","inertJobTemplateSha","inertTaskSha","job","jobUid","schema"].sort()) &&
        p.schema===schema && p.job===resource && (!forward || p.inertGeneration===a1Controller.inertGeneration) &&
        uuid4.test(p.jobUid) && validGen(p.inertGeneration) &&
        validTag(p.inertEtag) && Number.isSafeInteger(p.executionCount) && p.executionCount>=0 &&
        [p.inertTaskSha,p.inertJobTemplateSha,p.armedTaskSha,p.armedJobTemplateSha].every(v=>typeof v==="string" && sha.test(v)) &&
        p.inertTaskSha!==p.armedTaskSha && p.inertJobTemplateSha!==p.armedJobTemplateSha &&
        runtime.job===p.job && runtime.jobUid===p.jobUid && runtime.executionCount===p.executionCount &&
        runtime.generation===(BigInt(p.inertGeneration)+1n).toString() &&
        runtime.taskSha===p.armedTaskSha && runtime.jobTemplateSha===p.armedJobTemplateSha &&
        (afterActivation ? validTag(runtime.etag) && runtime.etag!==p.inertEtag : runtime.etag===undefined));
}

if(require.main===module){
    if(process.argv.length!==3 && !(process.argv.length===5 && process.argv[3]==="--forward" && uuid4.test(process.argv[4]))) throw Error("A1_INERT_JOB_JSON_REQUIRED");
    const raw=readFileSync(process.argv[2]);
    check(raw.length>0 && raw.length<=1048576);
    process.stdout.write(evidenceJson(projectActivation(JSON.parse(raw.toString("utf8")),process.argv[4]))+"\n");
}
