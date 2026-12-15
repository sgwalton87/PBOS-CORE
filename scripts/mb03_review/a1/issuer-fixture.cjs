// Synthetic data only. Imports are explicit so deployment hosts never load test keys or comments.
const assert = require("node:assert/strict");
const {randomUUID,generateKeyPairSync,sign} = require("node:crypto");
const {readFileSync:read} = require("node:fs");
const {evidenceJson:json,evidenceDigest:hash,ed25519PublicPemFingerprint} = require("../../../pbos/master-builder/remote-attestation");
const {rehearsalFixture,rehearsalBranch} = require("../../../pbos/production-runtime/rehearsal-destination");
const {rehearsalWorker} = require("../../../pbos/master-builder/vercel-remote-provider");
const {previewProtectedRehearsalApproval,buildProtectedRehearsalFile} = require("../../../pbos/tools/mb03-mission-package");
const {attempt,resource} = require("./observer");
const {gateText,executiveText,readManifest} = require("./issuer");

function makeIssuerFixture({runtime,policySha,mutationPolicy,custodianKeys,activationProjection}={}) {
    const now=Date.now(), start=runtime?.validFrom ?? now-2000;
    const keys=custodianKeys ?? generateKeyPairSync("ed25519");
    const pem=keys.publicKey.export({type:"spki",format:"pem"}), fp=ed25519PublicPemFingerprint(pem);
    const manifest={schema:"pbos.mb03.a1.manifest.v1",missionId:"MB03-MISSION-001",attempt,gateAComment:11,custodian:"viveca-walton",
        runtime:{schema:"pbos.mb03.a1.cloud-run.v1",job:resource,jobUid:randomUUID(),generation:"26",etag:"fixture",
            image:"us-west1-docker.pkg.dev/pbos-genesis-staging/pbos-executor/mb03-playbook-controller@sha256:"+hash("image"),
            taskSha:hash("task"),jobTemplateSha:hash("template"),executionCount:4,validFrom:start,expires:start+60000,
            launcher:"a1-launcher@pbos-genesis-staging.iam.gserviceaccount.com",observer:"a1-observer@pbos-genesis-staging.iam.gserviceaccount.com",
            launcherDbRole:"mb03_a1_rehearsal_launcher",observerDbRole:"mb03_a1_rehearsal_observer"},
        policySha:hash("policy"),mutationPolicy:{seedGeneration:"3",seedSha256:hash("seed"),maxReplacements:3,
            sourceSha:rehearsalWorker.source,deadline:start+60000,serviceRevision:"pbos-mb03-a1-state-fixture"},
        release:{coreCommit:"b".repeat(40),custodianKeySha256:fp,revocationReceiptSha256:hash("kill"),
            containmentReceiptSha256:hash("containment"),killSwitch:"mb03_a1_rehearsal.revoke_attempt"},
        credentials:{writer:"projects/pbos-genesis-staging/secrets/mb03-rehearsal-writer-grant/versions/12",sandbox:"projects/pbos-genesis-staging/secrets/mb03-rehearsal-vercel-token/versions/12"},
        budget:{maxUsdMicros:0,enforcementSha256:hash("budget")},
        operations:["dispatch-once","worker-edit-one-file","journal-create-only","lock-create-only","state-compare-and-swap",
            "release-acquired-lock","evidence-create-only","publish-one-draft"],
        target:{repository:rehearsalFixture.repository,repositoryId:rehearsalFixture.repositoryId,baseRef:rehearsalFixture.baseRef,
            baseSha:rehearsalFixture.baseSha,branch:rehearsalBranch(attempt,true),path:"docs/pbos-missions/MB03-MISSION-001.md",
            writerBotId:365019426,workerImage:rehearsalWorker.image,workerBinary:rehearsalWorker.binary,mode:"ack-drill",taskCount:1,parallelism:1,retries:0,merge:false}};
    if(runtime) manifest.runtime=runtime;
    if(policySha) manifest.policySha=policySha;
    if(mutationPolicy) manifest.mutationPolicy=mutationPolicy;
    const rt=manifest.runtime;
    manifest.credentialWindow={attempt,credentialVersion:12,deadlineUtc:new Date(rt.expires+60000).toISOString(),
        githubExpiresAt:new Date(rt.expires+181000).toISOString()};
    manifest.activationProjection=activationProjection ?? {schema:"pbos.mb03.a1.activation-projection.v1",job:resource,
        jobUid:rt.jobUid,inertGeneration:(BigInt(rt.generation)-1n).toString(),inertEtag:"inert-etag",
        executionCount:rt.executionCount,inertTaskSha:hash("released inert task"),
        inertJobTemplateSha:hash("released inert template"),armedTaskSha:rt.taskSha,armedJobTemplateSha:rt.jobTemplateSha};
    const bytes=Buffer.from(json(manifest)),digest=hash(bytes),{boundary}=readManifest(bytes,fp);
    const bindings={ackDrill:true,storageId:attempt,writerBotId:365019426,publicKeyPem:pem,a1ManifestSha256:digest};
    const preview=previewProtectedRehearsalApproval(manifest.custodian,bindings,new Date(start));
    const signatureBase64=sign(null,Buffer.from(preview.signingBytesBase64,"base64"),keys.privateKey).toString("base64");
    const packageBytes=Buffer.from(json(buildProtectedRehearsalFile({payload:preview.payload,signatureBase64},
        read("pbos/production-runtime/tests/fixtures/mission-001-reviewed-input.md","utf8"),bindings)));
    const request=async(input,init)=>{
        assert.equal(init.method,"GET");
        const url=new URL(input), id=Number(url.pathname.split("/").pop());
        assert([11,12].includes(id));
        const isGate=id===11, no=isGate?95:324;
        const time=new Date(isGate?start-3000:now).toISOString();
        return Response.json({id,html_url:`https://github.com/sgwalton87/PBOS-CORE/issues/${no}#issuecomment-${id}`,
            issue_url:"https://api.github.com/repos/sgwalton87/PBOS-CORE/issues/"+no,user:{type:"User",id:isGate?359396399:294628948},
            created_at:time,updated_at:time,body:isGate?gateText(boundary):executiveText(digest,hash(Buffer.from(signatureBase64,"base64")))});
    };
    return {manifest,bytes,digest,boundary,packageBytes,pem,fp,request};
}
function issuerReadbackFixture(job) {
    return async(input,init={})=>{
        const url=String(input), metadata="http://metadata.google.internal/computeMetadata/v1/";
        assert.equal(init.redirect,"error");
        assert([undefined,"GET"].includes(init.method));
        if(url.startsWith(metadata)){
            const id="pbos-mb03-a1-issuer@pbos-genesis-staging.iam.gserviceaccount.com";
            const value=url.endsWith("/project-id")?"pbos-genesis-staging":url.endsWith("/email")?id:JSON.stringify({
                access_token:"fixture-only",expires_in:300,token_type:"Bearer"});
            return new Response(value,{headers:{"Metadata-Flavor":"Google"}});
        }
        assert.equal(new Headers(init.headers).get("Authorization"),"Bearer fixture-only");
        if(url==="https://run.googleapis.com/v2/"+resource) return Response.json(job);
        const prefix="https://secretmanager.googleapis.com/v1/";
        assert(url.startsWith(prefix) && !url.includes(":access"));
        return Response.json({state:"ENABLED",name:url.slice(prefix.length)});
    };
}
module.exports={makeIssuerFixture,issuerReadbackFixture};
