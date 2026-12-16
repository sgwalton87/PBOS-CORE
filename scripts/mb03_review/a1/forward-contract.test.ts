import {execFileSync as runProjection} from "node:child_process";
import {randomUUID} from "node:crypto";
import {describe,expect,it,vi} from "vitest";
import {rehearsalWorker} from "../../../pbos/master-builder/vercel-remote-provider";
import {evidenceDigest,evidenceJson} from "../../../pbos/master-builder/remote-attestation";
import {requireProtectedMb03Environment} from "../../../pbos/tools/mb03-protected-playbook-codex";
import {constructForwardDeploymentDecision} from "../../../pbos/production-runtime/mission-forward-decision";
import {forwardFence,forwardResource as leaseResource} from "../../../pbos/production-runtime/mission001-forward-fence";
import type {HostedExecutionDependencies} from "../../../pbos/production-runtime/hosted-approved-mission";
import type {NeonLeaseSql} from "../../../pbos/production-runtime/neon-fenced-lease-provider";
import {readForwardApproval} from "../../../pbos/production-runtime/a1-credentials";
import {validateForwardDbTarget} from "../../../pbos/production-runtime/mission001-forward-db";
import {expectedForwardClaim} from "../../../pbos/production-runtime/mission-forward-claim";
import candidate from "../../../infra/mb03/mission-001-forward-candidate.json";
import prior from "../../../infra/mb03/mission-001-continuation-review.json";
import routes from "../../../pbos/genesis-state/mb03-storage-routes.json";
import {attempt,forwardResource,observeAndBind} from "./observer";
import {projectActivation} from "./activation-projection";
import {readManifest} from "./issuer";
import {verifyJob} from "./cloud-run-host";
import {forwardTarget,missionCustody} from "./forward-package";
import {applyMutation,mutationPolicy} from "./mutation-service";
import {publicationScope} from "./publisher";

const dedicated="pbos-mb03-a1-controller@pbos-genesis-staging.iam.gserviceaccount.com";
const hash=evidenceDigest;
const {makeArmedFixtureTask}=require("./runtime-fixture.cjs");
function fixture(){
    const now=Date.now(),nonce=randomUUID(),d=candidate.deployment;
    const image=d.controllerImage.split("@")[0]+"@sha256:"+hash("controller");
    const t=makeArmedFixtureTask(image,"a".repeat(64),missionCustody,{rehearsalWorker,attempt});
    t.serviceAccount=dedicated;
    const c=t.containers[0];
    c.args[2]="--recover-plan-ready";
    const env=new Map<string,any>(c.env.map((e:any)=>[e.name,e]));
    for(const n of env.keys()) if(n.startsWith("PBOS_REHEARSAL_") ||
        ["PBOS_EXPECTED_NEON_BRANCH","PBOS_EXPECTED_NEON_DATABASE"].includes(n)) env.delete(n);
    for(const [name,value] of Object.entries({
        PBOS_EXPECTED_RUNTIME_SERVICE_ACCOUNT:dedicated,
        PBOS_EXPECTED_NEON_ROLE:"pbos_mb03_staging_executor",PBOS_EXPECTED_NEON_HOST:"ep-silent-lab-ar43qcr3.test.neon.tech",
        PBOS_PLAYBOOK_SOURCE_SHA:d.playbookSource,PBOS_PLAYBOOK_IMAGE:d.workerImage,PBOS_CODEX_BINARY_SHA256:d.codexBinary,
        PBOS_STATE_NAMESPACE:"mb03-stage4-synthetic-20261125",PBOS_DISPATCH_JOURNAL_BUCKET:routes.missionJournalBucket,
        PBOS_PROVIDER_PUBLIC_KEY_SHA256:d.providerPublicKeySha256,PBOS_PROVIDER_AUTHORITY_ID:d.providerAuthorityId,
        PBOS_PROVIDER_ID:d.providerId,PBOS_SUCCESSOR_OWNER_NONCE:nonce,PBOS_FORWARD_IMAGE_BUILD_RUN_ID:"10001",
        PBOS_FORWARD_APPROVAL_REF:"projects/pbos-genesis-staging/secrets/mb03-mission-001-recovery-approval/versions/9",
        PBOS_FORWARD_DECISION_FILE:"/var/lib/pbos-missions/forward-decision.json",
        PBOS_FORWARD_REHEARSAL_FILE:"/var/lib/pbos-missions/forward-rehearsal.json"
    })) env.set(name,{name,value});
    for(const [name,secret] of Object.entries({PBOS_DATABASE_URL:"mb03-execution-neon",
        PBOS_A1_HOST_DATABASE_URL:"mb03-a1-controller-neon",PBOS_FORWARD_GITHUB_READ_TOKEN:"mb03-forward-github-read-token"}))
        env.set(name,{name,valueSource:{secretKeyRef:{secret,version:"1"}}});
    c.env=[...env.values()];
    for(const v of t.volumes) if(["state","evidence"].includes(v.name)){
        v.gcs.bucket=routes.missionBucket;
        v.gcs.mountOptions=["only-dir=synthetic"+(v.name==="state"?"":"/evidence")];
    }
    for(const v of t.volumes) if(v.secret) v.secret.secret=({
        "fixture-operator":"mb03-operator-public-key", "fixture-provider-public":"mb03-provider-public-key",
        "fixture-provider":"mb03-provider-signing-key", "fixture-observation":"mb03-observation-seal-key"
    } as Record<string,string>)[v.name];
    const job={name:forwardResource,uid:"573e3868-7259-4621-bae3-329ebbb44079",generation:"53",observedGeneration:"53",
        executionCount:34,etag:"fixture-inert",terminalCondition:{type:"Ready",state:"CONDITION_SUCCEEDED"},
        template:{taskCount:1,parallelism:1,template:t}};
    const projection=projectActivation(job,nonce);
    const armed=structuredClone(job);
    armed.observedGeneration=armed.generation="54";
    armed.etag="fixture-armed";
    const container=armed.template.template.containers[0];
    container.args[2]="--forward-continuation";
    container.env.find((e:any)=>e.name==="PBOS_MISSION_EXECUTION_APPROVED").value="true";
    const runtime={schema:"pbos.mb03.a1.cloud-run.v1",job:job.name,jobUid:job.uid,generation:armed.generation,etag:armed.etag,
        image,taskSha:projection.armedTaskSha,jobTemplateSha:projection.armedJobTemplateSha,
        executionCount:34,validFrom:now,expires:now+600000,launcherDbRole:"mb03_a1_launcher",observerDbRole:"mb03_a1_observer",
        launcher:"pbos-mb03-a1-launcher@pbos-genesis-staging.iam.gserviceaccount.com",
        observer:"pbos-mb03-a1-observer@pbos-genesis-staging.iam.gserviceaccount.com"};
    const deployment={...d,controllerIdentity:dedicated,controllerImage:image,jobGeneration:armed.generation,jobSpecSha256:hash("fixture-spec")};
    const coreCommit="c".repeat(40);
    const forwardDecision=constructForwardDeploymentDecision({nonce,coreCommit,deployment,observedDeployment:deployment,
        executionCount:34,latestExecution:candidate.latestExecution,rehearsalReceiptSha256:hash("fixture"),rehearsalReviewComment:123});
    const doc={schema:"pbos.mb03.a1.manifest.v1",missionId:candidate.missionId,attempt:nonce,runtime,forwardDecision,
        policySha:hash("fixture-policy"),gateAComment:10,custodian:"viveca-walton",activationProjection:projection,
        release:{coreCommit,custodianKeySha256:missionCustody,containmentReceiptSha256:hash("containment"),
            revocationReceiptSha256:hash("fixture-stop"),killSwitch:"mb03_a1.revoke_attempt"},
        operations:["dispatch-once","worker-edit-one-file","journal-create-only","evidence-create-only","publish-one-draft"],
        budget:{maxUsdMicros:1,enforcementSha256:hash("fixture-budget")},target:{...forwardTarget},
        mutationPolicy:{seedGeneration:prior.decision.stateGeneration,seedSha256:prior.decision.stateSha256,maxReplacements:0,
            sourceSha:candidate.originalSource,deadline:runtime.expires,serviceRevision:"pbos-mb03-a1-state-fixture"},
        credentialWindow:{attempt:nonce,credentialVersion:1,deadlineUtc:new Date(now+800000).toISOString(),
            githubExpiresAt:new Date(now+990000).toISOString()},
        credentials:{writer:"projects/pbos-genesis-staging/secrets/mb03-staging-writer-grant/versions/1",
            sandbox:"projects/pbos-genesis-staging/secrets/mb03-vercel-sandbox-token/versions/1"}};
    return {job,armed,doc,nonce,container};
}
const bytes=(v:unknown)=>Buffer.from(evidenceJson(v));
describe("actual Playbook contract with synthetic provider records",()=>{
    it("binds independently numbered writer and Sandbox versions to the forward manifest",()=>{
        const {doc}=fixture();
        const original=readManifest(bytes(doc),missionCustody);
        const credentials={writer:doc.credentials.writer.replace(/[/]1$/,"/14"),
            sandbox:doc.credentials.sandbox.replace(/[/]1$/,"/2")};
        const parse=(credentialVersion:unknown, refs=credentials, window={})=>readManifest(bytes({
            ...doc,credentials:refs,credentialWindow:{...doc.credentialWindow,credentialVersion,...window}
        }),missionCustody);
        const pair={writer:14,sandbox:2};
        const result=parse(pair);
        expect(result.cfg.writerRef).toBe(credentials.writer);
        expect(result.cfg.sandboxRef).toBe(credentials.sandbox);
        expect(result.boundary).toBe(original.boundary);
        expect(result.cfg.manifest).not.toBe(original.cfg.manifest);
        const rotated=parse({...pair,sandbox:3},{...credentials,sandbox:credentials.sandbox.replace(/[/]2$/,"/3")});
        expect(rotated.cfg.manifest).not.toBe(result.cfg.manifest);
        for(const invalid of [14,2,null,[14,2],{writer:14},{...pair,extra:1},{writer:2,sandbox:14},
            {...pair,sandbox:3},{...pair,writer:13},{...pair,writer:"14"},{...pair,sandbox:0}])
            expect(()=>parse(invalid)).toThrow(/A1_ISSUER_(FIELDS|CREDENTIAL_WINDOW)/);
        expect(()=>parse(pair,{writer:credentials.sandbox,sandbox:credentials.writer})).toThrow();
        expect(()=>parse(pair,credentials,{attempt:randomUUID()})).toThrow("CREDENTIAL_WINDOW");
        expect(()=>parse(pair,credentials,{deadlineUtc:new Date(doc.runtime.expires-1).toISOString()}))
            .toThrow("CREDENTIAL_WINDOW");
    });
    it("requires an independent unedited Gate A decision for the exact live projection",()=>{
        const {job,doc,nonce}=fixture();
        const {scope,boundary}=readManifest(bytes(doc),missionCustody);
        const input={job,nonce,release:doc.release.coreCommit,gate:{boundary:scope,gateAComment:10}};
        const result=runProjection(process.execPath,["--import","tsx","-e",`
          const assert=require("node:assert/strict");
          const {verifiedProjection}=require("./containers/mb03-controller/a1_projection.cjs");
          const {a1GateText}=require("./pbos/production-runtime/mission001-a1-decisions.ts");
          const {input,boundary}=JSON.parse(require("node:fs").readFileSync(0,"utf8"));
          async function run(){
            const t=new Date(Date.now()-10000).toISOString();
            const record={id:10,user:{id:359396399,type:"User"},created_at:t,updated_at:t,
              html_url:"https://github.com/sgwalton87/PBOS-CORE/issues/95#issuecomment-10",
              issue_url:"https://api.github.com/repos/sgwalton87/PBOS-CORE/issues/95",
              body:a1GateText(input.nonce,boundary)};
            const mock=(extra={})=>async()=>Response.json({...record,...extra});
            const verified=await verifiedProjection(input,mock());
            assert.equal(verified.boundarySha256,boundary);
            for(const change of [{user:{id:294628948,type:"User"}},{body:"approved"},
                                {updated_at:new Date().toISOString()},{id:11}]){
                await assert.rejects(verifiedProjection(input,mock(change)));
            }
            await assert.rejects(verifiedProjection({...input,release:"a".repeat(40)},mock()));
            input.job.etag="other";
            await assert.rejects(verifiedProjection(input,mock()));
            process.stdout.write("ok");
          }
          run().catch(err=>{console.error(err.message);process.exitCode=1});
        `],{input:JSON.stringify({input,boundary}),env:{...process.env,GH_TOKEN:"fixture"},timeout:20000});
        expect(result.toString()).toBe("ok");
    },25000);
    it("matches disabled projection, issuer, observer and real controller parser",()=>{
        const {job,armed,doc,nonce,container}=fixture();
        const {cfg}=readManifest(bytes(doc),missionCustody);
        expect(cfg.forwardNonce).toBe(nonce);
        verifyJob(armed,cfg,"launch");
        expect(()=>verifyJob(job,cfg,"launch")).toThrow();
        const env=Object.fromEntries(container.env.map((e:any)=>[e.name,e.value??"fixture-only"]));
        env.CLOUD_RUN_JOB="pbos-mb03-playbook-codex";
        env.PBOS_DATABASE_URL="postgresql://pbos_mb03_staging_executor@ep-silent-lab-ar43qcr3.test.neon.tech/pbos_runner";
        expect(requireProtectedMb03Environment(env,false,false,true).PBOS_SUCCESSOR_OWNER_NONCE).toBe(nonce);
        for(const principal of [candidate.deployment.controllerIdentity, " "+dedicated])
            expect(()=>requireProtectedMb03Environment({...env,PBOS_EXPECTED_RUNTIME_SERVICE_ACCOUNT:principal},false,false,true))
                .toThrow("A1_CONTROLLER_IDENTITY");
        expect(()=>requireProtectedMb03Environment(env)).toThrow("A1_CONTROLLER_IDENTITY");
        for(const name of ["PBOS_VERCEL_SANDBOX_TOKEN","PBOS_GITHUB_APP_WRITER_GRANT_JSON"])
            expect(()=>requireProtectedMb03Environment({...env,[name]:"fixture"},false,false,true)).toThrow();
    });
    it.each(["swapped", "controller", "reader", "execution", "version", "checkpoint", "retired", "mounts"])(
        "rejects %s secret drift in the projection and armed job even with recomputed hashes", change=>{
            const {job,armed,nonce,doc}=fixture();
            const {cfg}=readManifest(bytes(doc),missionCustody);
            for(const {template:{template:task}} of [job,armed]){
                const entry=(name:string)=>task.containers[0].env.find((e:any)=>e.name===name);
                const ref=(name:string)=>entry(name).valueSource.secretKeyRef;
                const db=ref("PBOS_A1_HOST_DATABASE_URL"), reader=ref("PBOS_FORWARD_GITHUB_READ_TOKEN");
                switch(change){
                    case "swapped": [db.secret,reader.secret]=[reader.secret,db.secret]; break;
                    case "controller": db.secret="mb03-rehearsal-neon"; break;
                    case "reader": reader.secret="mb03-mission-001-recovery-approval"; break;
                    case "execution": ref("PBOS_DATABASE_URL").secret="mb03-rehearsal-neon"; break;
                    case "version": ref("PBOS_DATABASE_URL").version="2"; break;
                    case "checkpoint": ref("PBOS_CHECKPOINT_KEY_BASE64").secret="other"; break;
                    case "retired": entry("PBOS_FORWARD_APPROVAL_REF").value=
                        "projects/pbos-genesis-staging/secrets/mb03-mission-001-recovery-approval/versions/5"; break;
                    case "mounts": {
                        const [a,b]=task.volumes.filter((v:any)=>v.secret);
                        [a.secret.secret,b.secret.secret]=[b.secret.secret,a.secret.secret];
                        break;
                    }
                }
            }
            expect(()=>projectActivation(job,nonce)).toThrow("A1_ACTIVATION_PROJECTION");
            expect(()=>verifyJob(armed,{...cfg,jobTemplateSha:hash(evidenceJson(armed.template)),
                taskSha:hash(evidenceJson(armed.template.template))},"launch")).toThrow("A1_ARMED_JOB_CONTRACT");
        });
    it("rejects shared, substitute and mismatched controller identities even with matching task hashes",()=>{
        const {job,armed,nonce,doc}=fixture();
        const {cfg}=readManifest(bytes(doc),missionCustody);
        for(const account of [candidate.deployment.controllerIdentity,doc.runtime.launcher]){
            for(const change of ["account","literal","both"]){
                const [inert,live]=[structuredClone(job),structuredClone(armed)];
                for(const {template:{template:task}} of [inert,live]){
                    if(change!=="literal") task.serviceAccount=account;
                    if(change!=="account") task.containers[0].env.find((e:any)=>e.name==="PBOS_EXPECTED_RUNTIME_SERVICE_ACCOUNT").value=account;
                }
                expect(()=>projectActivation(inert,nonce)).toThrow();
                expect(()=>verifyJob(live,{...cfg,jobTemplateSha:hash(evidenceJson(live.template)),
                    taskSha:hash(evidenceJson(live.template.template))},"launch")).toThrow();
            }
        }
        for(const principal of [candidate.deployment.controllerIdentity,dedicated,"other@pbos-genesis-staging.iam.gserviceaccount.com"])
            for(const role of ["launcher","observer"])
                expect(()=>readManifest(bytes({...doc,runtime:{...doc.runtime,[role]:principal}}),missionCustody)).toThrow();
    });
    it("binds only an execution under the dedicated identity, even if the supplied hash agrees", async()=>{
        const {doc,armed}=fixture();
        const {cfg}=readManifest(bytes(doc),missionCustody);
        const operation="projects/pbos-genesis-staging/locations/us-west1/operations/example";
        const ref={reservation:randomUUID(),operation};
        const query=vi.fn(async()=>({rows:[{ok:true}]}));
        const template=armed.template.template;
        const live={name:forwardResource+"/executions/pbos-mb03-playbook-codex-abc12",uid:randomUUID(),
            job:forwardResource,creator:cfg.creator,taskCount:1,parallelism:1,createTime:new Date().toISOString(),template};
        const read={operation:async()=>({name:operation,metadata:{...live,"@type":"type.googleapis.com/google.cloud.run.v2.Execution"}}),
            execution:async()=>live};
        const host={approved:async()=>({...cfg,taskSha:hash(evidenceJson(template))}),db:{query} as unknown as NeonLeaseSql};
        template.serviceAccount=candidate.deployment.controllerIdentity;
        await expect(observeAndBind(host,ref,read)).rejects.toThrow("A1_DISPATCH_BINDING");
        expect(query).not.toHaveBeenCalled();
        template.serviceAccount=dedicated;
        await expect(observeAndBind(host,ref,read)).resolves.toBe("bound");
        expect(query).toHaveBeenCalledTimes(1);
    });
    it("rejects historical attempts, retargeted receipts, state writes, drift and replay",()=>{
        const {job,doc}=fixture();
        for(const change of [{attempt:candidate.spentNonce},{attempt},{target:{...doc.target,repository:"other"}},
            {mutationPolicy:{...doc.mutationPolicy,maxReplacements:1}},
            {runtime:{...doc.runtime,executionCount:35}},{runtime:{...doc.runtime,generation:"55"}},
            {activationProjection:{...doc.activationProjection,armedTaskSha:hash("wrong")}}])
            expect(()=>readManifest(bytes({...doc,...change}),missionCustody)).toThrow();
        expect(()=>projectActivation(job,attempt)).toThrow();
        expect(()=>validateForwardDbTarget("postgresql://mb03_a1_controller@ep-silent-lab-ar43qcr3.neon.tech/pbos_runner")).toThrow();
    });
    it.each(["primary","isolated"])("stops after an ambiguous %s nonce commit without retry",async fault=>{
        const ownerId=randomUUID(),nonce=randomUUID(),expiresAt=new Date(Date.now()+90000).toISOString();
        const release=vi.fn(),consume=vi.fn(async()=>{if(fault==="primary") throw Error("lost response");return true;});
        const lease={ownerId,resource:leaseResource,fencingToken:21n};
        const base={acquireFencedLease:async()=>lease,assertFencedLease:async()=>true,
            recordApprovalNonce:consume,releaseFencedLease:release} as unknown as HostedExecutionDependencies;
        let stopped=false;
        const actions:string[]=[];
        const query=async (_:string,[,action]:string[])=>{
            actions.push(action);
            if(action==="consume") throw Error("lost response");
            return {rows:[{token:"2"}]};
        };
        const guard=forwardFence(base,{query} as unknown as NeonLeaseSql,randomUUID(),nonce,expiresAt,
            async()=>!stopped,()=>{stopped=true;},()=>{});
        const gate=guard.dependencies;
        expect(await gate.acquireFencedLease(leaseResource,ownerId)).toEqual(lease);
        const record=()=>gate.recordApprovalNonce(nonce,candidate.missionId,candidate.repository,expiresAt);
        await expect(record()).rejects.toThrow("lost response");
        expect(stopped).toBe(true);
        expect(await guard.active()).toBe(false);
        expect(await record()).toBe(false);
        expect(consume).toHaveBeenCalledTimes(1);
        expect(actions.filter(a=>a==="consume")).toHaveLength(fault==="primary"?0:1);
        await gate.releaseFencedLease(lease);
        expect(release).toHaveBeenCalledTimes(1);
    });
    it("rejects other secret references before requesting an identity",async()=>{
        const token=vi.fn();
        for(const ref of ["mb03-staging-writer-grant/versions/1","mb03-mission-001-recovery-approval/versions/latest"])
            await expect(readForwardApproval("projects/pbos-genesis-staging/secrets/"+ref,token)).rejects.toThrow("A1_FORWARD_APPROVAL_REF");
        expect(token).not.toHaveBeenCalled();
    });
    it("rejects arbitrary journal bodies and state mutation before SQL or HTTP",async()=>{
        const {doc,nonce}=fixture();
        const manifest=hash(bytes(doc)),scopeDigest=doc.forwardDecision.decisionSha256;
        const envelope=bytes({payload:{nonce,scopeDigest,a1ManifestSha256:manifest,schema:"pbos.hosted-forward-continuation.v1"},
            signatureBase64:"A".repeat(86)+"=="});
        const policy=mutationPolicy(bytes(doc),envelope);
        expect(JSON.parse(policy.forwardBody!)).toEqual(expectedForwardClaim(nonce,scopeDigest));
        expect(publicationScope(envelope)).toMatchObject({bucket:routes.missionBucket,evidencePrefix:"synthetic/evidence"});
        const proof={entry:randomUUID(),owner:randomUUID(),fence:"1",manifest,expires:doc.runtime.expires,
            execution:"pbos-mb03-playbook-codex-fixture"};
        const query=vi.fn(),credential=vi.fn();
        for(const [kind,expected] of [["state","1"],["journal","0"]])
            await expect(applyMutation({proof,kind,expected,body:"{}"},policy,{query},credential)).rejects.toThrow("A1_FORWARD_JOURNAL_SCOPE");
        expect(query).not.toHaveBeenCalled();
        expect(credential).not.toHaveBeenCalled();
    });
});
