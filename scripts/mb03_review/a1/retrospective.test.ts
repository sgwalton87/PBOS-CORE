import {randomUUID} from "node:crypto";
import {mkdtempSync,readFileSync,realpathSync,rmSync,statSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {evidenceDigest as hash,evidenceJson as json} from "../../../pbos/master-builder/remote-attestation";
import type {NeonLeaseSql} from "../../../pbos/production-runtime/neon-fenced-lease-provider";
import {rehearsalWorker} from "../../../pbos/master-builder/vercel-remote-provider";
import {attempt,resource} from "./observer";
import {collect,savePrivate} from "./retrospective";
const {makeArmedFixtureTask,writer,sandbox}=require("./runtime-fixture.cjs");

async function fixture(scenario:string){
    const start=Date.now()-90000, expires=start+60000;
    const image="us-west1-docker.pkg.dev/pbos-genesis-staging/pbos-executor/mb03-playbook-controller@sha256:"+hash("image");
    const task=makeArmedFixtureTask(image,hash("seed"),hash("issuer"),{rehearsalWorker,attempt});
    const runtime={schema:"pbos.mb03.a1.cloud-run.v1",job:resource,jobUid:randomUUID(),generation:"28",etag:"current",
        executionCount:24,validFrom:start,expires,taskSha:hash(json(task)),jobTemplateSha:hash("template"),image,
        launcher:"mb03-launcher@pbos-genesis-staging.iam.gserviceaccount.com",observer:"mb03-observer@pbos-genesis-staging.iam.gserviceaccount.com",
        launcherDbRole:"launcher",observerDbRole:"observer"};
    const bytes=Buffer.from(json({runtime,attempt,missionId:"MB03-MISSION-001",credentials:{writer,sandbox},policySha:hash("policy"),
        mutationPolicy:{seedSha256:hash("seed"),serviceRevision:"pbos-mb03-a1-state-fixture"},release:{custodianKeySha256:hash("issuer")}}));
    const at=(n:number)=>new Date(start+n).toISOString();
    const name="pbos-mb03-playbook-rehearsal-abc12",uid=randomUUID(),operation=resource.split("/jobs/")[0]+"/operations/op0";
    const admission={attempt,manifest:hash(bytes),job_generation:"28",release_digest:image.split("@")[1],writer_ref:writer,sandbox_ref:sandbox,
        package_sha:hash("package"),policy_sha:hash("policy"),valid_from:at(0),expires:at(60000),sending_at:at(10),
        operation:scenario==="lost"?null:operation,execution:scenario==="lost"?null:name,execution_uid:scenario==="lost"?null:uid,
        execution_created_at:at(20),started_at:at(30),consumed_at:at(40),revoked_at:null,lease_active:false,nonce_matches:true,
        evidence_digest:hash("worker"),collected_at:new Date().toISOString()};
    const db={query:async(sql:string)=>({rows:sql.includes("to_jsonb")?[{admission,evidence:null,mutations:[]}]:[{ok:true}]})} as unknown as NeonLeaseSql;
    const calls:string[]=[];
    const full=resource+"/executions/"+name;
    const http:typeof fetch=async(input,options)=>{
        const url=String(input);
        if(url.startsWith("http://metadata.google.internal/")) return new Response(url.endsWith("/project-id")?"pbos-genesis-staging":
            url.endsWith("/email")?"pbos-mb03-a1-reader@pbos-genesis-staging.iam.gserviceaccount.com":
            JSON.stringify({token_type:"Bearer",expires_in:300,access_token:"fixture"}),{headers:{"Metadata-Flavor":"Google"}});
        expect(options?.method).toBe("GET");expect(options?.redirect).toBe("error");
        calls.push(url);
        if(url.endsWith(operation) && scenario==="failed") return Response.json({name:operation,done:true,error:{code:10},
            metadata:{name:full,uid,"@type":"type.googleapis.com/google.cloud.run.v2.Execution"}});
        if(url.endsWith(operation) && scenario==="unavailable") return Response.json({error:"not retained"},{status:404});
        if(url.endsWith(operation)) return Response.json({name:operation,done:true,response:{name:full,uid:scenario==="wrong-uid"?randomUUID():uid,
            "@type":"type.googleapis.com/google.cloud.run.v2.Execution"}});
        if(scenario==="changed-template") task.containers[0].args[2]="--verify-rehearsal-bindings";
        return Response.json({name:full,uid,creator:runtime.launcher,createTime:at(20),completionTime:at(1000),job:resource,
            template:task,taskCount:1,parallelism:1,succeededCount:scenario==="failed"?0:1,retriedCount:scenario==="retried"?1:0,
            conditions:[{type:"Completed",state:scenario==="failed"?"CONDITION_FAILED":"CONDITION_SUCCEEDED"}]});
    };
    const packet=await collect(db,bytes,Date.now()+10000,http);
    expect(calls).toEqual(scenario==="lost"?[]:[operation,full].map(n=>"https://run.googleapis.com/v2/"+n));
    return packet;
}
it.each(["bound","wrong-uid","retried","lost","changed-template","failed","unavailable"])("collects historical evidence without restarting after %s",async scenario=>{
    const packet=await fixture(scenario);
    expect(packet.summary.correlation).toBe(scenario==="bound"?"OBSERVED_SUCCEEDED":scenario==="failed"?"OBSERVED_FAILED":"INCONCLUSIVE");
    expect(packet.summary.packageVerified).toBe(false);
    if (scenario==="unavailable") {
        expect(packet.operation?.status).toBe(404);
        expect(packet.execution?.status).toBe(200);
    }
});
it("stores provider originals once in an owner-only file",()=>{
    const dir=mkdtempSync(join(realpathSync(tmpdir()),"a1-review-"));
    try{
        const file=join(dir,"original.json");
        savePrivate(file,{test:1});
        expect(()=>savePrivate(file,{test:2})).toThrow();
        expect(statSync(file).mode&0o777).toBe(0o600);
        expect(JSON.parse(readFileSync(file,"utf8"))).toEqual({test:1});
    }finally{rmSync(dir,{recursive:true,force:true});}
});
