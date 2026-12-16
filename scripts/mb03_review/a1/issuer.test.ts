import ids from "../../../pbos/genesis-state/a1-rehearsals.json";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi, afterEach } from "vitest";
import { attempt, resource } from "./observer";
import { executiveText, gateText, issue, readDecision, readManifest, reviewBoundary } from "./issuer";
import { evidenceDigest as hash, evidenceJson as json, ed25519PublicPemFingerprint } from "../../../pbos/master-builder/remote-attestation";
import { rehearsalWorker } from "../../../pbos/master-builder/vercel-remote-provider";
import { rehearsalFixture, rehearsalBranch } from "../../../pbos/production-runtime/rehearsal-destination";
import { buildProtectedRehearsalFile, previewProtectedRehearsalApproval } from "../../../pbos/tools/mb03-mission-package";
import { signReviewedRehearsalApproval } from "../../../pbos/tools/mb03-sign-rehearsal";
import type { NeonLeaseSql } from "../../../pbos/production-runtime/neon-fenced-lease-provider";

const testKeys = generateKeyPairSync("ed25519");
const pub = testKeys.publicKey.export({format:"pem",type:"spki"}).toString();
const fingerprint = ed25519PublicPemFingerprint(pub);
const before = readFileSync("pbos/production-runtime/tests/fixtures/mission-001-reviewed-input.md","utf8");
const gate = 10, owner = 20;
const start = Date.parse("2026-12-12T21:00:00Z");
const api = "https://api.github.com/repos/sgwalton87/PBOS-CORE";
const repo = "https://github.com/sgwalton87/PBOS-CORE";

function fixture() {
    vi.spyOn(Date,"now").mockReturnValue(start+4000);
    vi.useFakeTimers({toFake:["Date"]});
    vi.setSystemTime(start+4000);
    const runtime = {schema:"pbos.mb03.a1.cloud-run.v1",job:resource,jobUid:randomUUID(),
        generation:"26",etag:"fixture",image:"us-west1-docker.pkg.dev/pbos-genesis-staging/pbos-executor/mb03-playbook-controller@sha256:"+hash("image"),
        taskSha:hash("task"),jobTemplateSha:hash("job"),executionCount:23,validFrom:start,expires:start+720_000,
        launcher:"fixture-launcher@pbos-genesis-staging.iam.gserviceaccount.com",
        observer:"fixture-observer@pbos-genesis-staging.iam.gserviceaccount.com",
        launcherDbRole:"mb03_a1_rehearsal_launcher",observerDbRole:"mb03_a1_rehearsal_observer"};
    const manifest = {schema:"pbos.mb03.a1.manifest.v1",missionId:"MB03-MISSION-001",attempt,runtime,
        policySha:hash("policy"),gateAComment:gate,custodian:"viveca-walton",
        activationProjection:{schema:"pbos.mb03.a1.activation-projection.v1",job:resource,jobUid:runtime.jobUid,inertGeneration:"25",
            inertEtag:"inert-etag",executionCount:runtime.executionCount,inertTaskSha:hash("inert-task"),inertJobTemplateSha:hash("inert-template"),
            armedTaskSha:runtime.taskSha,armedJobTemplateSha:runtime.jobTemplateSha},
        mutationPolicy:{seedGeneration:"179","seedSha256":hash("seed"),maxReplacements:3,
            sourceSha:rehearsalWorker.source,deadline:runtime.expires,serviceRevision:"pbos-mb03-a1-state-fixture"},
        release:{coreCommit:"f".repeat(40),custodianKeySha256:fingerprint,containmentReceiptSha256:hash("containment"),
            revocationReceiptSha256:hash("kill"),killSwitch:"mb03_a1_rehearsal.revoke_attempt"},
        credentialWindow:{attempt,credentialVersion:17,deadlineUtc:new Date(start+1000000).toISOString(),githubExpiresAt:new Date(start+1300000).toISOString()},
        credentials:{writer:"projects/pbos-genesis-staging/secrets/mb03-rehearsal-writer-grant/versions/17",
            sandbox:"projects/pbos-genesis-staging/secrets/mb03-rehearsal-vercel-token/versions/17"},
        budget:{maxUsdMicros:0,enforcementSha256:hash("meter")},
        operations:["dispatch-once","worker-edit-one-file","journal-create-only","lock-create-only",
            "state-compare-and-swap","release-acquired-lock","evidence-create-only","publish-one-draft"],
        target:{repository:rehearsalFixture.repository,repositoryId:rehearsalFixture.repositoryId,baseRef:rehearsalFixture.baseRef,
            baseSha:rehearsalFixture.baseSha,branch:rehearsalBranch(attempt,attempt===ids.ack),path:"docs/pbos-missions/MB03-MISSION-001.md",
            writerBotId:365019426,workerImage:rehearsalWorker.image,workerBinary:rehearsalWorker.binary,mode:attempt===ids.ack?"ack-drill":"full",
            taskCount:1,parallelism:1,retries:0,merge:false}};
    const bytes=Buffer.from(json(manifest)), digest=hash(bytes);
    const {boundary}=readManifest(bytes,fingerprint);
    const bindings={storageId:attempt,writerBotId:365019426,publicKeyPem:pub,ackDrill:attempt===ids.ack,a1ManifestSha256:digest};
    const preview=previewProtectedRehearsalApproval(manifest.custodian,bindings,new Date(start));
    const pem=Buffer.from(testKeys.privateKey.export({format:"pem",type:"pkcs8"}));
    const approval=signReviewedRehearsalApproval(preview,pub,pem,"",attempt===ids.ack,new Date(start+2000),digest);
    pem.fill(0);
    const file=buildProtectedRehearsalFile(approval,before,bindings);
    const pack=Buffer.from(json(file));
    const comment=(id:number, i:number, user:number, time:number, body:string) => ({id,
        html_url:repo+"/issues/"+i+"#issuecomment-"+id,issue_url:api+"/issues/"+i,
        user:{type:"User",id:user},created_at:new Date(time).toISOString(),updated_at:new Date(time).toISOString(),body});
    const records=[comment(gate,95,359396399,start-1000,gateText(boundary)),
        comment(owner,324,294628948,start+1000,executiveText(digest,hash(Buffer.from(approval.signatureBase64,"base64"))))];
    const get=vi.fn<typeof fetch>(async(input,init)=>{
        expect(init?.method).toBe("GET");
        expect(init?.redirect).toBe("error");
        const r=records.find(row=>String(input)===api+"/issues/comments/"+row.id);
        return r ? Response.json(r) : new Response(null,{status:404});
    });
    const query=vi.fn(async(q:string)=>({rows:q.includes("INSERT INTO")?[{issued:1}]:[{ok:true}]}));
    const db={query} as unknown as NeonLeaseSql;
    return {db,manifest,bytes,digest,file,pack,get,query,records,boundary,preview};
}

afterEach(()=>{vi.useRealTimers(); vi.restoreAllMocks();});
describe("A1 issuer",()=>{
    it("binds one digest in custody and the later owner decision and inserts the exact finished package once",async()=>{
        const f=fixture();
        await issue(f.db,f.bytes,f.pack,pub,fingerprint,owner,"test",f.get,async()=>{});
        expect(f.get).toHaveBeenCalledTimes(2);
        expect(f.query).toHaveBeenCalledTimes(3);
        expect(f.query.mock.calls[2][0]).toMatch(/INSERT INTO mb03_a1.admission/);
        expect(f.query).toHaveBeenLastCalledWith(expect.any(String),[attempt,f.digest,hash(f.pack),f.manifest.policySha,
            f.manifest.runtime.image.split("@")[1],"26",new Date(start).toISOString(),new Date(start+720000).toISOString(),
            f.manifest.credentials.writer,f.manifest.credentials.sandbox]);
    });

    it.each(["edited gate","wrong reviewer","wrong issue","old executive","different signature","wrong owner","missing executive",
        "check expired"])("stops before admission when the independent evidence has %s",async error=>{
        const f=fixture();
        const [gateRecord,execRecord]=f.records;
        if(error==="edited gate") gateRecord.updated_at=execRecord.created_at;
        if(error==="wrong reviewer") gateRecord.user.id=294628948;
        if(error==="wrong issue") execRecord.issue_url=api+"/issues/95";
        if(error==="old executive") execRecord.created_at=execRecord.updated_at=gateRecord.created_at;
        if(error==="different signature") execRecord.body=executiveText(f.digest,hash("different"));
        if(error==="wrong owner") execRecord.user.id=359396399;
        if(error==="missing executive") f.records.pop();
        if(error==="check expired") f.get.mockImplementation(async()=>{vi.setSystemTime(start+720_000);return Response.json(execRecord);});
        await expect(issue(f.db,f.bytes,f.pack,pub,fingerprint,owner,"test",f.get,async()=>{})).rejects.toThrow();
        expect(f.query.mock.calls.filter(([q])=>q.includes("INSERT INTO"))).toHaveLength(0);
    });
    it("fails before reading decisions for a changed manifest, swapped key, forged package, or widened route",async()=>{
        const f=fixture();
        const limits=structuredClone(f.manifest); limits.budget.maxUsdMicros++;
        await expect(issue(f.db,Buffer.from(json(limits)),f.pack,pub,fingerprint,owner,"test",f.get,async()=>{})).rejects.toThrow("CUSTODY_SCOPE");
        const changed={...f.file,approval:{...f.file.approval,payload:{...f.file.approval.payload,a1ManifestSha256:hash(json(limits))}}};
        await expect(issue(f.db,Buffer.from(json(limits)),Buffer.from(json(changed)),pub,fingerprint,owner,"test",f.get,async()=>{})).rejects.toThrow(/signature/);
        await expect(issue(f.db,f.bytes,f.pack,pub,hash("untrusted"),owner,"test",f.get,async()=>{})).rejects.toThrow("RELEASE");
        const expanded=structuredClone(f.manifest); expanded.target.merge=true;
        expect(()=>readManifest(Buffer.from(json(expanded)),fingerprint)).toThrow("SCOPE");
        expect(f.get).not.toHaveBeenCalled(); expect(f.query).not.toHaveBeenCalled();
    });
    it("keeps paired version objects out of the rehearsal contract",()=>{
        const {manifest}=fixture();
        const credentialWindow={...manifest.credentialWindow,credentialVersion:{writer:17,sandbox:18}};
        const credentials={...manifest.credentials,sandbox:manifest.credentials.sandbox.replace("/17","/18")};
        expect(()=>readManifest(Buffer.from(json({...manifest,credentials,credentialWindow})),fingerprint))
            .toThrow("CREDENTIAL_WINDOW");
    });
    it("keeps Gate A independent of future version and time while custody binds every byte",()=>{
        const f=fixture();
        const later=structuredClone(f.manifest); later.runtime.etag="another-armed-etag"; later.runtime.validFrom+=1000; later.runtime.expires+=1000;
        later.mutationPolicy.deadline+=1000; later.credentials.writer=later.credentials.writer.replace("/17","/18");
        later.credentials.sandbox=later.credentials.sandbox.replace("/17","/18"); later.credentialWindow.credentialVersion=18;
        const other=readManifest(Buffer.from(json(later)),fingerprint);
        expect(other.boundary).toBe(f.boundary); expect(other.cfg.manifest).not.toBe(f.digest);
        expect(reviewBoundary(other.scope,fingerprint)).toBe(f.boundary);
        later.credentials.writer=later.credentials.writer.replace("mb03-rehearsal-writer-grant","some-other-writer");
        expect(()=>readManifest(Buffer.from(json(later)),fingerprint)).toThrow(/CREDENTIAL_REFERENCE|MANIFEST_RELEASE_INPUTS/);
    });
    it.each(["mb03_a1_launcher","mb03_a1_rehearsal_reader","mb03_a1_publisher","pbos_mb03_a1_state","pbos_mb03_rehearsal_executor","mb03_a1_issuer"])
    ("rejects a launcher with the %s DB identity",role=>{
        const {manifest}=fixture(); manifest.runtime.launcherDbRole=role;
        expect(()=>readManifest(Buffer.from(json(manifest)),fingerprint)).toThrow("MANIFEST_PINS");
    });
    it.each(["pbos-mb03-a1-state","pbos-mb03-a1-publisher","pbos-mb03-a1-evidence","pbos-mb03-playbook-codex"])
    ("rejects an observer sharing the %s identity",sa=>{
        const {manifest}=fixture(); manifest.runtime.observer=sa+"@pbos-genesis-staging.iam.gserviceaccount.com";
        expect(()=>readManifest(Buffer.from(json(manifest)),fingerprint)).toThrow("MANIFEST_PINS");
    });
    it("requires the existing sanitized custodian retirement window to cover this attempt and every signed operation",()=>{
        const f=fixture();
        f.manifest.credentialWindow.deadlineUtc=new Date(f.manifest.runtime.expires-1).toISOString();
        expect(()=>readManifest(Buffer.from(json(f.manifest)),fingerprint)).toThrow("CREDENTIAL_WINDOW");
    });
    it("refuses issuance on unverified provider readback",async()=>{
        const f=fixture();
        await expect(issue(f.db,f.bytes,f.pack,pub,fingerprint,owner,"test",f.get,async()=>{throw Error("provider read failed")}))
            .rejects.toThrow("provider read failed");
        expect(f.query.mock.calls.filter(([q])=>q.includes("INSERT INTO"))).toHaveLength(0);
    });
    it("leaves an uncertain INSERT unrepeated",async()=>{
        const f=fixture();
        f.query.mockImplementation(async(q:string)=>{if(q.includes("INSERT INTO")) throw Error("lost response");return {rows:[{ok:true}]};});
        await expect(issue(f.db,f.bytes,f.pack,pub,fingerprint,owner,"test",f.get,async()=>{})).rejects.toThrow("lost response");
        expect(f.query.mock.calls.filter(([q])=>q.includes("INSERT INTO"))).toHaveLength(1);
    });
    it("rejects nonpositive comment and blank GitHub credential locally",async()=>{
        const f=fixture();
        await expect(readDecision(0,95,359396399,gateText(f.boundary),start+9000,"test",f.get)).rejects.toThrow("DECISION_BINDING");
        await expect(readDecision(17,95,359396399,gateText(f.boundary),start+9000,"",f.get)).rejects.toThrow("DECISION_BINDING");
        expect(f.get).not.toHaveBeenCalled();
    });
});
