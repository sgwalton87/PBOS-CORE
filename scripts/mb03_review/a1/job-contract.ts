// Inspect the v2 *read-back*. Both the immutable template digest and this
// executable contract must match before the launcher can reserve a dispatch.
import { isDeepStrictEqual } from "node:util";
import { rehearsalWorker } from "../../../pbos/master-builder/vercel-remote-provider";
import { attempt } from "./observer";

const service = "pbos-mb03-playbook-codex@pbos-genesis-staging.iam.gserviceaccount.com";
const routes = require("../../../pbos/genesis-state/mb03-storage-routes.cjs").storageRoutes({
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
export function verifyArmedTask(task:Obj, cfg:{seedSha:string;custodianKeySha:string}) {
    const [c]=task.containers;
    need(c && !c.envFrom && (!c.command || isDeepStrictEqual(c.command,[]) ||
        isDeepStrictEqual(c.command,["/usr/local/bin/mb03-stage-secrets"])) &&
        isDeepStrictEqual(c.args,["./node_modules/.bin/tsx","pbos/tools/mb03-protected-playbook-codex.ts","--disposable-rehearsal"]));
    const env=keyed(c.env,"name");
    const expected={
        PBOS_REHEARSAL_EXECUTION_APPROVED:"true", PBOS_MISSION_EXECUTION_APPROVED:"false",
        PBOS_REHEARSAL_DRAFT_ACK_DRILL:"withhold-one-create-response", PBOS_REHEARSAL_WRITER_BOT_ID:"365019426",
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
        PBOS_PROVIDER_SIGNING_KEY_FILE:"/var/lib/pbos-private/provider-private.pem"
    };
    for(const [name,value] of Object.entries(expected)) need(isDeepStrictEqual(env.get(name),{name,value}));
    need(/^ep-crimson-hall-arwa9ba2(?:-pooler)?\.(?:[a-z0-9-]+\.)*neon\.tech$/.test(env.get("PBOS_EXPECTED_NEON_HOST")?.value??""));
    for(const name of ["PBOS_REHEARSAL_WRITER_GRANT_JSON","PBOS_VERCEL_SANDBOX_TOKEN","PBOS_RECOVERY_APPROVAL_JSON",
        "PBOS_SUCCESSOR_OWNER_NONCE","PBOS_GITHUB_APP_WRITER_GRANT_JSON","PBOS_GITHUB_APP_INSTALLATION_TOKEN"]) need(!env.has(name));
    for(const [name,allowed] of [["PBOS_MODEL_ADMIN_CREDENTIAL","mb03-model-broker-admin-credential"],
        ["PBOS_DATABASE_URL",undefined],["PBOS_CHECKPOINT_KEY_BASE64",undefined]] as const) {
        const entry=env.get(name), ref=entry?.valueSource?.secretKeyRef;
        need(entry && entry.value===undefined && ref && typeof ref.secret==="string" &&
            /^(?:projects\/(?:211508256780|pbos-genesis-staging)\/secrets\/)?[A-Za-z0-9_-]+$/.test(ref.secret) &&
            (!allowed || ref.secret.split("/").pop()===allowed) && /^[1-9][0-9]*$/.test(ref.version));
    }
    const mounts=keyed(c.volumeMounts,"mountPath"), volumes=keyed(task.volumes,"name");
    for(const [dir,prefix] of [["/var/lib/pbos-missions",routes.statePrefix],["/var/lib/pbos-evidence",routes.evidencePrefix]]) {
        const gcs=volumes.get(mounts.get(dir)?.name)?.gcs;
        need(gcs?.bucket===routes.bucket && gcs.readOnly===true && Array.isArray(gcs.mountOptions) &&
            isDeepStrictEqual(gcs.mountOptions.filter((x:unknown)=>typeof x==="string"&&x.startsWith("only-dir=")),["only-dir="+prefix]));
    }
}
