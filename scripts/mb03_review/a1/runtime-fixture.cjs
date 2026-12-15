// Provider-shaped metadata only. Never included in a deployed role's input.
const service="pbos-mb03-playbook-codex@pbos-genesis-staging.iam.gserviceaccount.com";
const writer="projects/pbos-genesis-staging/secrets/mb03-rehearsal-writer-grant/versions/12",
    sandbox="projects/pbos-genesis-staging/secrets/mb03-rehearsal-vercel-token/versions/12";
function makeArmedFixtureTask(image,seedSha,custodianKeySha,pins) {
    const {rehearsalWorker,attempt}=pins??{
        rehearsalWorker:require("../../../pbos/master-builder/vercel-remote-provider.ts").rehearsalWorker,
        attempt:require("./observer.ts").attempt
    };
    const env=Object.entries({
        PBOS_MISSION_EXECUTION_APPROVED:"false",PBOS_REHEARSAL_EXECUTION_APPROVED:"true",
        PBOS_REHEARSAL_WRITER_BOT_ID:"365019426",
        PBOS_REHEARSAL_STORAGE_ID:attempt,PBOS_STATE_NAMESPACE:"mb03-rehearsal-"+attempt,
        PBOS_REHEARSAL_STATE_SHA256:seedSha,PBOS_APPROVAL_PUBLIC_KEY_SHA256:custodianKeySha,
        PBOS_PLAYBOOK_SOURCE_SHA:rehearsalWorker.source,PBOS_PLAYBOOK_IMAGE:rehearsalWorker.image,
        PBOS_CODEX_BINARY_SHA256:rehearsalWorker.binary,PBOS_WORKER_MODEL:"gpt-4.1-mini",PBOS_WORKER_ID:"vercel-pbos-canary-01",
        PBOS_VERCEL_SANDBOX_TEAM_ID:rehearsalWorker.teamId,PBOS_VERCEL_SANDBOX_PROJECT_ID:rehearsalWorker.projectId,
        PBOS_DISPATCH_JOURNAL_BUCKET:"pbos-genesis-staging-mb03-rehearsal-journal",PBOS_EXPECTED_RUNTIME_SERVICE_ACCOUNT:service,
        PBOS_EXPECTED_NEON_ROLE:"pbos_mb03_rehearsal_executor",PBOS_EXPECTED_NEON_DATABASE:"mb03_rehearsal_clean",
        PBOS_EXPECTED_NEON_BRANCH:"br-blue-thunder-arwow6zx",PBOS_EXPECTED_NEON_HOST:"ep-crimson-hall-arwa9ba2.test.neon.tech",
        PBOS_MODEL_ORIGIN:"https://mb03-model-ingress.playbookseriesinc.org",PBOS_MODEL_ADMIN_ORIGIN:"https://mb03-model-admin.playbookseriesinc.org",
        PBOS_EVIDENCE_DIRECTORY:"/var/lib/pbos-evidence",PBOS_MISSION_INPUT_FILE:"/var/lib/pbos-missions/mission.json",
        PBOS_DISPOSABLE_AUTHORITY_ID:"1b98ae6f-6a2c-408f-85ab-4c4436bbe862",PBOS_OBSERVATION_HOME:"/var/lib/pbos-observation",
        PBOS_OBSERVATION_KEY_FILE:"/var/lib/pbos-private/observation-key",PBOS_EXPECTED_STATE_SET_SHA256:"1".repeat(64),
        PBOS_PPS_DIRECTORY:"/var/run/pbos-canon",PBOS_PPS_MANIFEST_SHA256:"2".repeat(64),
        PBOS_APPROVAL_PUBLIC_KEY_FILE:"/var/lib/pbos-private/operator-public.pem",
        PBOS_PROVIDER_PUBLIC_KEY_FILE:"/var/lib/pbos-private/provider-public.pem",PBOS_PROVIDER_PUBLIC_KEY_SHA256:"3".repeat(64),
        PBOS_PROVIDER_AUTHORITY_ID:"fixture-authority",PBOS_PROVIDER_ID:"fixture-provider",
        PBOS_DISPOSABLE_STATE_FILE:"/var/lib/pbos-missions/genesis-state.json",PBOS_PROVIDER_SIGNING_KEY_FILE:"/var/lib/pbos-private/provider-private.pem"
    }).map(([name,value])=>({name,value}));
    for(const [name,secret] of [["PBOS_MODEL_ADMIN_CREDENTIAL","mb03-model-broker-admin-credential"],["PBOS_CHECKPOINT_KEY_BASE64","mb03-checkpoint-key"],["PBOS_DATABASE_URL","mb03-rehearsal-neon"]]){
        env.push({name,valueSource:{secretKeyRef:{secret,version:"1"}}});
    }
    if (attempt === require("../../../pbos/genesis-state/a1-rehearsals.json").ack) env.push({name:"PBOS_REHEARSAL_DRAFT_ACK_DRILL",value:"withhold-one-create-response"});
    const volumes=["state","evidence"].map(name=>({name,gcs:{bucket:"pbos-genesis-staging-mb03-rehearsal",
        readOnly:true,mountOptions:["only-dir=rehearsals/"+attempt+"/"+name]}}));
    volumes.push(
        {name:"observation",gcs:{bucket:"pbos-genesis-staging-mb03-observation-state",readOnly:true,
            mountOptions:["only-dir=mb03-admission/"+"1".repeat(64)]}},
        {name:"pps",gcs:{bucket:"pbos-genesis-staging-mb03-pps",readOnly:true,mountOptions:["only-dir=PPS"]}});
    const volumeMounts=[{name:"state",mountPath:"/var/lib/pbos-missions"},{name:"evidence",mountPath:"/var/lib/pbos-evidence"},
        {name:"observation",mountPath:"/var/lib/pbos-observation"},{name:"pps",mountPath:"/var/run/pbos-canon"}];
    for(const [dir,path] of [["operator","public.pem"],["provider-public","public.pem"],["provider","private.pem"],["observation","key"]]) {
        const name="fixture-"+dir;
        volumes.push({name,secret:{secret:name,items:[{version:"1",path}]}});
        volumeMounts.push({name,mountPath:"/var/run/secrets/mb03/"+dir});
    }
    return {containers:[{image,command:["/usr/local/bin/mb03-stage-secrets"],args:["./node_modules/.bin/tsx",
        "pbos/tools/mb03-protected-playbook-codex.ts","--disposable-rehearsal"],env,volumeMounts}],
        serviceAccount:service,maxRetries:0,timeout:"900s",volumes};
}
function metadataResponse(url,enabled=true){
    const prefix="https://secretmanager.googleapis.com/v1/";
    const u=new URL(url), ref=u.pathname.slice("/v1/".length);
    if(!String(url).startsWith(prefix) || ![writer,sandbox].includes(ref)) throw Error("unexpected fixture credential URL");
    return Response.json({name:ref.replace("pbos-genesis-staging","211508256780"),state:enabled?"ENABLED":"DISABLED"});
}
module.exports={makeArmedFixtureTask,writer,sandbox,metadataResponse};
