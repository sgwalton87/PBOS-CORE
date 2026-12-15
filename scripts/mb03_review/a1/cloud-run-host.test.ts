import {rehearsalWorker} from "../../../pbos/master-builder/vercel-remote-provider";
import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { evidenceJson, evidenceDigest } from "../../../pbos/master-builder/remote-attestation";
import { readRuntime, runClient, verifyJob } from "./cloud-run-host";
import { attempt, observeAndBind, resource } from "./observer";
import { googleWorkloadToken, boundedJson } from "./google-identity";
import { checkDbUrl } from "./host-db";
import type { NeonLeaseSql } from "../../../pbos/production-runtime/neon-fenced-lease-provider";

const launcher = "mb03-launcher@pbos-genesis-staging.iam.gserviceaccount.com";
const observer = "mb03-observer@pbos-genesis-staging.iam.gserviceaccount.com";
const worker = "pbos-mb03-playbook-codex@pbos-genesis-staging.iam.gserviceaccount.com";
const image = "us-west1-docker.pkg.dev/pbos-genesis-staging/pbos-executor/mb03-playbook-controller@sha256:" + "a".repeat(64);
const {makeArmedFixtureTask,writer,sandbox,metadataResponse}=require("./runtime-fixture.cjs");
const task = makeArmedFixtureTask(image,evidenceDigest("seed"),evidenceDigest("key"),{rehearsalWorker,attempt});
const template = {taskCount:1,parallelism:1,template:task};
const job = {name:resource,uid:randomUUID(),generation:"26",observedGeneration:"26",etag:"review-etag",
    executionCount:17,terminalCondition:{type:"Ready",state:"CONDITION_SUCCEEDED"},template};

function document() {
    const now = Date.now();
    return {attempt,missionId:"MB03-MISSION-001",credentials:{writer,sandbox},release:{custodianKeySha256:evidenceDigest("key")},mutationPolicy:{seedSha256:evidenceDigest("seed"),serviceRevision:"pbos-mb03-a1-state-00001-abc"},runtime:{schema:"pbos.mb03.a1.cloud-run.v1",job:resource,
        generation:job.generation,jobUid:job.uid,etag:job.etag,image,taskSha:evidenceDigest(evidenceJson(task)),
        jobTemplateSha:evidenceDigest(evidenceJson(template)),executionCount:17,launcher,observer,
        launcherDbRole:"a1_launch",observerDbRole:"a1_observe",validFrom:now-1000,expires:now+60000}};
}
const config = () => readRuntime(Buffer.from(JSON.stringify(document())));
const operation = resource.split("/jobs/")[0] + "/operations/original";
const execution = resource + "/executions/pbos-mb03-playbook-rehearsal-test1";

describe("admitted runtime, provider pins and role separation", () => {
    it("hashes exact admitted bytes and compares complete sorted templates", () => {
        const doc = document();
        const bytes = Buffer.from(JSON.stringify(doc));
        const cfg = readRuntime(bytes);
        expect(cfg.manifest).toBe(evidenceDigest(bytes));
        expect(readRuntime(Buffer.concat([bytes,Buffer.from("\n")])).manifest).not.toBe(cfg.manifest);
        expect(()=>verifyJob(job,cfg,"launch")).not.toThrow();
        expect(()=>verifyJob({...job,executionCount:18,etag:"after-sending"},cfg,"observe")).not.toThrow();
    });

    it.each([
        ["job UID",{uid:randomUUID()}],["generation",{generation:"27"}],["observed generation",{observedGeneration:"25"}],
        ["etag",{etag:"changed"}],["baseline",{executionCount:18}],["deletion",{deleteTime:"now"}],
        ["unready",{terminalCondition:{type:"Ready",state:"CONDITION_FAILED"}}],["reconciling",{reconciling:true}],
        ["task count",{template:{...template,taskCount:2}}],["parallelism",{template:{...template,parallelism:3}}],
        ["runtime identity",{template:{...template,template:{...task,serviceAccount:observer}}}],
        ["retry count",{template:{...template,template:{...task,maxRetries:1}}}],
        ["image",{template:{...template,template:{...task,containers:[{image:"tag"}]}}}],
        ["template metadata",{template:{...template,labels:{unreviewed:"true"}}}],
        ["task args",{template:{...template,template:{...task,containers:[{image,args:["wrong"]}]}}}]
    ] as const)("rejects changed %s", (_name, changes) => {
        expect(()=>verifyJob({...job,...changes} as typeof job,config(),"launch")).toThrow();
    });

    it.each(["bindings-only","unprotected command","wrong namespace","early writer","writable evidence","other secret","wrong worker"])(
        "rejects a self-consistently hashed but unsafe armed template: %s", fault=>{
            const j=structuredClone(job), t=j.template.template, c=t.containers[0];
            if(fault==="bindings-only") c.args[2]="--verify-rehearsal-bindings";
            if(fault==="unprotected command") c.command=["/bin/bash"];
            if(fault==="wrong namespace") c.env.find((x:any)=>x.name==="PBOS_STATE_NAMESPACE").value="old";
            if(fault==="early writer") c.env.push({name:"PBOS_REHEARSAL_WRITER_GRANT_JSON",value:"unexpected"});
            if(fault==="writable evidence") t.volumes[1].gcs.readOnly=false;
            if(fault==="other secret") c.env.find((x:any)=>x.name==="PBOS_MODEL_ADMIN_CREDENTIAL").valueSource.secretKeyRef.secret="unreviewed";
            if(fault==="wrong worker") c.env.find((x:any)=>x.name==="PBOS_CODEX_BINARY_SHA256").value="0".repeat(64);
            expect(()=>verifyJob(j,{...config(),jobTemplateSha:evidenceDigest(evidenceJson(j.template)),taskSha:evidenceDigest(evidenceJson(t))},"launch")).toThrow("A1_ARMED_JOB_CONTRACT");
    });
    it.each([
        {launcher:worker},{observer:launcher},
        {launcher:"pbos-mb03-a1-reader@pbos-genesis-staging.iam.gserviceaccount.com"},{observerDbRole:"mb03_a1_reader"},{observerDbRole:"a1_launch"},{observer:"user@example.invalid"},
        {jobUid:"missing-uid"},{expires:Date.now()-1},{validFrom:Date.now()-910000},{image:"external@sha256:"+"1".repeat(64)}
    ])("rejects wrong or stale pins %o", changes => {
        const doc = document();
        Object.assign(doc.runtime,changes);
        expect(()=>readRuntime(Buffer.from(JSON.stringify(doc)))).toThrow();
    });
});

describe("authenticated Cloud Run HTTP client", () => {
    it("uses the runtime's own metadata identity and bearer and one nonredirecting POST", async () => {
        const urls: string[] = [];
        const request = vi.fn<typeof fetch>(async (input,init) => {
            const url = String(input);
            urls.push(url);
            expect(init?.redirect).toBe("error");
            expect(init?.signal).toBeInstanceOf(AbortSignal);
            if (url.startsWith("http://metadata.google.internal/")) {
                expect(init?.headers).toEqual({"Metadata-Flavor":"Google"});
                const value = url.endsWith("project-id") ? "pbos-genesis-staging" : url.endsWith("/email") ? launcher :
                    JSON.stringify({token_type:"Bearer",access_token:"unit-token",expires_in:320});
                return new Response(value,{headers:{"Metadata-Flavor":"Google"}});
            }
            expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer unit-token");
            if (url.endsWith(":run")) {
                expect(init?.method).toBe("POST");
                expect(JSON.parse(String(init?.body))).toEqual({etag:job.etag});
                return new Response(null,{status:503});
            }
            if(url.startsWith("https://secretmanager.googleapis.com/")) return metadataResponse(url);
            expect(url).toBe("https://run.googleapis.com/v2/"+resource);
            return Response.json(job);
        });
        const api = runClient("launch",config(),request);
        await api.verify();
        await expect(api.start(resource,{etag:job.etag})).rejects.toThrow("A1_RUN_HTTP_503");
        await expect(api.operation(operation)).rejects.toThrow("A1_OPERATION_SCOPE");
        expect(urls.filter(url=>url.endsWith(":run"))).toHaveLength(1);
    });
    it("observer cannot issue RunJob or GET outside the exact operation or execution namespace", async () => {
        const request = vi.fn<typeof fetch>();
        const api = runClient("observe",config(),request);
        await expect(api.start(resource,{etag:job.etag})).rejects.toThrow("A1_RUN_SCOPE");
        await expect(api.operation("https://elsewhere.invalid/path")).rejects.toThrow("A1_OPERATION_SCOPE");
        await expect(api.execution(execution.replace("us-west1","us-east1"))).rejects.toThrow("A1_EXECUTION_SCOPE");
        expect(request).not.toHaveBeenCalled();
    });

    it.each(["wrong-project","wrong-account","missing-flavor","expired-token","oversized-token","wrong-type"])(
        "rejects metadata %s", async fault => {
        const request = vi.fn<typeof fetch>(async input=>{
            const url=String(input);
            const value = url.endsWith("project-id") ? (fault==="wrong-project"?"other":"pbos-genesis-staging") :
                url.endsWith("/email") ? (fault==="wrong-account"?launcher:observer) : JSON.stringify({
                    token_type:fault==="wrong-type"?"different":"Bearer", expires_in:fault==="expired-token"?0:12,
                    access_token:fault==="oversized-token"?"x".repeat(8500):"opaque"
                });
            return new Response(value,{headers:{"Metadata-Flavor":fault==="missing-flavor"?"wrong":"Google"}});
        });
        await expect(googleWorkloadToken(observer,Date.now()+1000,request)).rejects.toThrow();
    });
    it("bounds raw JSON and rejects a truncated invalid body", async () => {
        await expect(boundedJson(new Response('{"x":4}'),1)).rejects.toThrow("A1_RESPONSE_LIMIT");
        await expect(boundedJson(new Response("{"),100)).rejects.toThrow();
    });
});

describe("binding from one original operation", () => {
    const cfg = config;
    const id = randomUUID();
    const uid = randomUUID();
    const live = () => ({name:execution,uid,job:"pbos-mb03-playbook-rehearsal",creator:launcher,
        createTime:new Date().toISOString(),taskCount:1,parallelism:1,template:task});
    const meta = () => ({...live(),"@type":"type.googleapis.com/google.cloud.run.v2.Execution"});
    const host = (query = vi.fn().mockResolvedValue({rows:[{ok:true}]})) => ({db:{query} as NeonLeaseSql,approved:vi.fn().mockResolvedValue(cfg())});
    it("derives the identity from the original pending operation without waiting for worker completion",async()=>{
        const query = vi.fn().mockResolvedValue({rows:[{ok:true}]});
        await expect(observeAndBind(host(query),{reservation:id,operation},{
            operation:async()=>({name:operation,metadata:meta()}),execution:async()=>live()
        })).resolves.toBe("bound");
        expect(query.mock.calls[0][1]).toEqual([id,operation,expect.any(String),execution,"sha256:"+"a".repeat(64),"26",uid,expect.any(String)]);
    });
    it.each(["alias","completed","wrong-type","wrong-path","wrong-uid","drift","retried","deleted","wrong-creator"])(
        "blocks %s without binding", async fault=>{
        const query = vi.fn();
        const metadata = meta();
        const effective = live();
        if (fault==="wrong-type") metadata["@type"]="unknown";
        if (fault==="wrong-path") metadata.name=resource.replace("us-west1","us-east1")+"/executions/name";
        if (fault==="wrong-uid") effective.uid=randomUUID();
        if (fault==="drift") effective.template={...task,timeout:"899s"};
        if (fault==="retried") Object.assign(effective,{retriedCount:1});
        if (fault==="deleted") Object.assign(effective,{deleteTime:"2024-01-01T00:00:00Z"});
        if (fault==="wrong-creator") effective.creator=observer;
        await expect(observeAndBind(host(query),{reservation:id,operation},{
            operation:async()=>({name:fault==="alias"?operation+"2":operation,done:fault==="completed",metadata}),
            execution:async()=>effective
        })).rejects.toThrow();
        expect(query).not.toHaveBeenCalled();
    });
});

describe("Neon target pin",()=>{
    const local="postgresql://a1_launch:fixture@ep-crimson-hall-arwa9ba2-pooler.c-2.us-west-2.aws.neon.tech/mb03_rehearsal_clean?sslmode=require";
    it("permits the clean rehearsal namespace and exact role",()=>expect(()=>checkDbUrl(local,"a1_launch")).not.toThrow());
    it.each([local.replace("neon.tech","elsewhere.invalid"),local.replace("mb03_rehearsal_clean","pbos_runner"),
        local.replace("a1_launch:","owner:"),local.replace("require","disable"),local.replace("crimson-hall","silent-lab"),
        local+"&options=admissive"] )("rejects drift",dsn=>expect(()=>checkDbUrl(dsn,"a1_launch")).toThrow());
});
