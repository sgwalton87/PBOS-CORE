// Inspect the v2 *read-back*. Both the immutable template digest and this
// executable contract must match before the launcher can reserve a dispatch.
import {ackDrill} from "./rehearsal-target";
import { isDeepStrictEqual } from "node:util";
import { rehearsalWorker } from "../../../pbos/master-builder/vercel-remote-provider";
import {expectedForwardClaim} from "../../../pbos/production-runtime/mission-forward-claim";
import { attempt, controllerIdentity, uuid4 } from "./observer";

import candidate from "../../../infra/mb03/mission-001-forward-candidate.json";
const rehearsalRoutes = require("../../../pbos/genesis-state/mb03-storage-routes.cjs").storageRoutes({
    CLOUD_RUN_JOB:"pbos-mb03-playbook-rehearsal",PBOS_REHEARSAL_STORAGE_ID:attempt
});
type Obj = Record<string,any>;
function need(ok:unknown): asserts ok { if(!ok) throw Error("A1_ARMED_JOB_CONTRACT"); }
function keyed(list:unknown,key:string):Map<string,Obj> {
    const result = new Map<string,Obj>();
    need(Array.isArray(list));
    for (const record of list) {
        need(record && typeof record==="object" && typeof record[key]==="string" && !result.has(record[key]));
        result.set(record[key],record);
    }
    return result;
}
export function verifyForwardTask(task:Obj,nonce:string) {
    expectedForwardClaim(nonce);
    need(uuid4.test(nonce) && nonce!==attempt && nonce!==candidate.spentNonce);
    checkTask(task,{seedSha:"",custodianKeySha:"44f5ac7bb1e41e9f979ca0733a3eae1b73bf4745151f1071c7dfda630da0e99a"},nonce);
}
export function verifyArmedTask(task:Obj, cfg:{seedSha:string;custodianKeySha:string}) {
    checkTask(task,cfg);
}
function checkTask(task:Obj,cfg:{seedSha:string;custodianKeySha:string},forward?:string) {
    const service = controllerIdentity(forward);
    need(task.serviceAccount === service);
    const routes=forward ? require("../../../pbos/genesis-state/mb03-storage-routes.cjs").storageRoutes({
        CLOUD_RUN_JOB:"pbos-mb03-playbook-codex"}) : rehearsalRoutes;
    const [c]=task.containers;
    need(c && !c.envFrom && isDeepStrictEqual(c.command,["/usr/local/bin/mb03-stage-secrets"]) &&
        isDeepStrictEqual(c.args,["./node_modules/.bin/tsx","pbos/tools/mb03-protected-playbook-codex.ts",forward?"--forward-continuation":"--disposable-rehearsal"]));
    const env=keyed(c.env,"name");
    const allowedNames=new Set<string>();
    const literal=(name:string,pattern:RegExp)=>{
        allowedNames.add(name);
        const value=env.get(name)?.value;
        need(typeof value==="string" && pattern.test(value) && isDeepStrictEqual(env.get(name),{name,value}));
        return value;
    };
    const digest=/^(?!0{64})[a-f0-9]{64}$/;
    const snapshot=literal("PBOS_EXPECTED_STATE_SET_SHA256",digest);
    literal("PBOS_PPS_MANIFEST_SHA256",digest);
    need(literal("PBOS_PROVIDER_PUBLIC_KEY_SHA256",digest)!==cfg.custodianKeySha);
    literal("PBOS_DISPOSABLE_AUTHORITY_ID",uuid4);
    literal("PBOS_PROVIDER_AUTHORITY_ID",/^[A-Za-z0-9._-]+$/);
    literal("PBOS_PROVIDER_ID",/^[A-Za-z0-9._-]+$/);
    const expected:Record<string,string>={
        PBOS_REHEARSAL_EXECUTION_APPROVED:"true", PBOS_MISSION_EXECUTION_APPROVED:"false",
        ...(ackDrill ? {PBOS_REHEARSAL_DRAFT_ACK_DRILL:"withhold-one-create-response"} : {}), PBOS_REHEARSAL_WRITER_BOT_ID:"365019426",
        PBOS_REHEARSAL_STORAGE_ID:attempt, PBOS_STATE_NAMESPACE:"mb03-rehearsal-"+attempt,
        PBOS_REHEARSAL_STATE_SHA256:cfg.seedSha, PBOS_APPROVAL_PUBLIC_KEY_SHA256:cfg.custodianKeySha,
        PBOS_PLAYBOOK_SOURCE_SHA:rehearsalWorker.source, PBOS_PLAYBOOK_IMAGE:rehearsalWorker.image,
        PBOS_CODEX_BINARY_SHA256:rehearsalWorker.binary, PBOS_WORKER_MODEL:"gpt-4.1-mini", PBOS_WORKER_ID:"vercel-pbos-canary-01",
        PBOS_VERCEL_SANDBOX_TEAM_ID:rehearsalWorker.teamId,PBOS_VERCEL_SANDBOX_PROJECT_ID:rehearsalWorker.projectId,
        PBOS_DISPATCH_JOURNAL_BUCKET:routes.journalBucket, PBOS_EXPECTED_RUNTIME_SERVICE_ACCOUNT:service,
        PBOS_EXPECTED_NEON_ROLE:"pbos_mb03_rehearsal_executor", PBOS_EXPECTED_NEON_DATABASE:"mb03_rehearsal_clean",
        PBOS_EXPECTED_NEON_BRANCH:"br-blue-thunder-arwow6zx", PBOS_MODEL_ORIGIN:"https://mb03-model-ingress.playbookseriesinc.org",
        PBOS_MODEL_ADMIN_ORIGIN:"https://mb03-model-admin.playbookseriesinc.org",
        PBOS_EVIDENCE_DIRECTORY:"/var/lib/pbos-evidence",PBOS_MISSION_INPUT_FILE:"/var/lib/pbos-missions/mission.json",
        PBOS_DISPOSABLE_STATE_FILE:"/var/lib/pbos-missions/genesis-state.json",
        PBOS_OBSERVATION_HOME:"/var/lib/pbos-observation",PBOS_PPS_DIRECTORY:"/var/run/pbos-canon",
        PBOS_OBSERVATION_KEY_FILE:"/var/lib/pbos-private/observation-key",
        PBOS_APPROVAL_PUBLIC_KEY_FILE:"/var/lib/pbos-private/operator-public.pem",
        PBOS_PROVIDER_PUBLIC_KEY_FILE:"/var/lib/pbos-private/provider-public.pem",
        PBOS_PROVIDER_SIGNING_KEY_FILE:"/var/lib/pbos-private/provider-private.pem"
    };
    if(forward) {
        for (const name of Object.keys(expected)) if(name.startsWith("PBOS_REHEARSAL_") ||
            ["PBOS_EXPECTED_NEON_DATABASE","PBOS_EXPECTED_NEON_BRANCH"].includes(name)) delete expected[name];
        const d=candidate.deployment;
        Object.assign(expected,{
            PBOS_STATE_NAMESPACE:"mb03-stage4-synthetic-20261125", PBOS_EXPECTED_NEON_ROLE:"pbos_mb03_staging_executor",
            PBOS_MISSION_EXECUTION_APPROVED:"true",PBOS_SUCCESSOR_OWNER_NONCE:forward,
            PBOS_PLAYBOOK_SOURCE_SHA:d.playbookSource,PBOS_PLAYBOOK_IMAGE:d.workerImage,
            PBOS_CODEX_BINARY_SHA256:d.codexBinary,PBOS_WORKER_MODEL:d.model,
            PBOS_PROVIDER_PUBLIC_KEY_SHA256:d.providerPublicKeySha256,PBOS_PROVIDER_ID:d.providerId,
            PBOS_PROVIDER_AUTHORITY_ID:d.providerAuthorityId,
            PBOS_FORWARD_DECISION_FILE:"/var/lib/pbos-missions/forward-decision.json",
            PBOS_FORWARD_REHEARSAL_FILE:"/var/lib/pbos-missions/forward-rehearsal.json"
        });
        // Keep the retired slots and execution DB version aligned with a1_disabled_rollout.py.
        const approval=literal("PBOS_FORWARD_APPROVAL_REF",/^projects\/pbos-genesis-staging\/secrets\/mb03-mission-001-recovery-approval\/versions\/[1-9][0-9]{0,18}$/);
        need(!/\/[1-5]$/.test(approval));
        literal("PBOS_FORWARD_IMAGE_BUILD_RUN_ID",/^[1-9][0-9]*$/);
    }
    for(const [name,value] of Object.entries(expected)) {
        allowedNames.add(name);
        need(isDeepStrictEqual(env.get(name),{name,value}));
    }
    literal("PBOS_EXPECTED_NEON_HOST",forward?/^ep-silent-lab-ar43qcr3(?:-pooler)?\.(?:[a-z0-9-]+\.)*neon\.tech$/:/^ep-crimson-hall-arwa9ba2(?:-pooler)?\.(?:[a-z0-9-]+\.)*neon\.tech$/);
    for(const name of ["PBOS_REHEARSAL_WRITER_GRANT_JSON","PBOS_VERCEL_SANDBOX_TOKEN","PBOS_RECOVERY_APPROVAL_JSON",
        "PBOS_SUCCESSOR_OWNER_NONCE","PBOS_GITHUB_APP_WRITER_GRANT_JSON","PBOS_GITHUB_APP_INSTALLATION_TOKEN",
        "PBOS_PROVIDER_SIGNING_KEY_PEM","PBOS_PROVIDER_PUBLIC_KEY_PEM","PBOS_APPROVAL_PUBLIC_KEY_PEM"]) if(!forward || name!=="PBOS_SUCCESSOR_OWNER_NONCE") need(!env.has(name));
    // The A1 grant pair is resolved only after the authorized execution is bound.
    const seen=new Set<string>();
    function numberedSecret(secret:unknown,version:unknown) {
        need(typeof secret==="string" &&
            /^(?:projects\/(?:211508256780|pbos-genesis-staging)\/secrets\/)?[A-Za-z0-9_-]+$/.test(secret) &&
            typeof version==="string" && /^[1-9][0-9]*$/.test(version));
        const id=secret.split("/").pop()!;
        need(!seen.has(id) && !["mb03-rehearsal-writer-grant","mb03-rehearsal-vercel-token","mb03-staging-writer-grant","mb03-vercel-sandbox-token"].includes(id));
        seen.add(id);
        return id;
    }
    for(const [name,allowed] of [["PBOS_MODEL_ADMIN_CREDENTIAL","mb03-model-broker-admin-credential"],
        ...(forward?[
            ["PBOS_A1_HOST_DATABASE_URL","mb03-a1-controller-neon"],
            ["PBOS_FORWARD_GITHUB_READ_TOKEN","mb03-forward-github-read-token"]
        ] as const:[]),["PBOS_DATABASE_URL",forward?"mb03-execution-neon":undefined],
        ["PBOS_CHECKPOINT_KEY_BASE64",forward?"mb03-checkpoint-key":undefined]] as const) {
        allowedNames.add(name);
        const entry=env.get(name), ref=entry?.valueSource?.secretKeyRef;
        need(entry && entry.value===undefined && ref);
        const id=numberedSecret(ref.secret,ref.version);
        need(!allowed || id===allowed);
        if(forward && name==="PBOS_DATABASE_URL") need(ref.version==="1");
    }
    // Never permit a reviewed image to be reconfigured with ambient credentials,
    // alternate endpoints or command injection via extra environment variables.
    need(env.size===allowedNames.size && [...env.keys()].every(name=>allowedNames.has(name)));
    const mounts=keyed(c.volumeMounts,"mountPath"), volumes=keyed(task.volumes,"name");
    // Match the staging wrapper's four secret inputs and the controller's four read-only GCS mounts.
    need(mounts.size===8 && volumes.size===8 && new Set([...mounts.values()].map(m=>m.name)).size===8);
    for(const [dir,bucket,prefix] of [
        [expected.PBOS_OBSERVATION_HOME,"pbos-genesis-staging-mb03-observation-state","mb03-admission/"+snapshot],
        [expected.PBOS_PPS_DIRECTORY,"pbos-genesis-staging-mb03-pps","PPS"],
        ["/var/lib/pbos-missions",routes.bucket,routes.statePrefix],
        ["/var/lib/pbos-evidence",routes.bucket,routes.evidencePrefix]]) {
        const gcs=volumes.get(mounts.get(dir)?.name)?.gcs;
        need(gcs?.bucket===bucket && gcs.readOnly===true && Array.isArray(gcs.mountOptions) &&
            isDeepStrictEqual(gcs.mountOptions.filter((x:unknown)=>typeof x==="string"&&x.startsWith("only-dir=")),["only-dir="+prefix]));
    }
    // Forward mounts inherit the signed job bindings. Rehearsal uses a separate set.
    for(const [dir,path,secret] of [
        ["operator","public.pem","mb03-operator-public-key"],
        ["provider-public","public.pem","mb03-provider-public-key"],
        ["provider","private.pem","mb03-provider-signing-key"],
        ["observation","key","mb03-observation-seal-key"]
    ] as const) {
        const ref=volumes.get(mounts.get("/var/run/secrets/mb03/"+dir)?.name)?.secret;
        need(ref && Array.isArray(ref.items) && ref.items.length===1 && ref.items[0]?.path===path);
        const id=numberedSecret(ref.secret,ref.items[0].version);
        if(forward) need(id===secret);
    }
}
