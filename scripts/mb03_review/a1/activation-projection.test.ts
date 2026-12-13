import ids from "../../../pbos/genesis-state/a1-rehearsals.json";
import {rehearsalWorker} from "../../../pbos/master-builder/vercel-remote-provider";
import {randomUUID} from "node:crypto";
import {expect,it} from "vitest";
import {attempt,resource} from "./observer";
import {assertActivation,projectActivation} from "./activation-projection";
import {evidenceDigest,evidenceJson} from "../../../pbos/master-builder/remote-attestation";
const sha=(value:unknown)=>evidenceDigest(evidenceJson(value));
const {makeArmedFixtureTask}=require("./runtime-fixture.cjs");
function job() {
    const task=makeArmedFixtureTask("us-west1-docker.pkg.dev/pbos-genesis-staging/pbos-executor/mb03-playbook-controller@sha256:"+"a".repeat(64),
        evidenceDigest("seed"),evidenceDigest("key"),{rehearsalWorker,attempt});
    const c=task.containers[0];
    c.args[2]="--verify-rehearsal-bindings";
    c.env=c.env.filter((x:any)=>x.name!=="PBOS_REHEARSAL_DRAFT_ACK_DRILL");
    c.env.find((x:any)=>x.name==="PBOS_REHEARSAL_EXECUTION_APPROVED").value="false";
    return {name:resource,uid:randomUUID(),generation:"26",etag:"inert",observedGeneration:"26",executionCount:24,
        terminalCondition:{type:"Ready",state:"CONDITION_SUCCEEDED"},template:{taskCount:1,parallelism:1,labels:{source:"reviewed"},template:task}};
}
it("projects only the command, rehearsal flag and applicable mode without changing the input",()=>{
    const base=job(),original=structuredClone(base),p=projectActivation(base);
    expect(base).toEqual(original);
    const template=structuredClone(base.template),c=template.template.containers[0];
    c.args[2]="--disposable-rehearsal"; c.env.find((v:any)=>v.name==="PBOS_REHEARSAL_EXECUTION_APPROVED").value="true";
    if (attempt===ids.ack) c.env.push({name:"PBOS_REHEARSAL_DRAFT_ACK_DRILL",value:"withhold-one-create-response"});
    const planned={job:resource,jobUid:base.uid,generation:"27",executionCount:24,jobTemplateSha:sha(template),taskSha:sha(template.template)};
    expect(p.inertJobTemplateSha).toBe(sha(base.template));
    expect(()=>assertActivation(p,planned,false)).not.toThrow();
    expect(()=>assertActivation(p,{...planned,etag:"provider-assigned"},true)).not.toThrow();
    for(const change of [{executionCount:25},{generation:"28"},{jobUid:randomUUID()},
        {jobTemplateSha:sha({...template,labels:{source:"changed"}})},
        {taskSha:sha({...template.template,volumes:[]})},{etag:"inert"}]){
        expect(()=>assertActivation(p,{...planned,etag:"provider-assigned",...change},true)).toThrow();
    }
    expect(()=>assertActivation(p,planned,true)).toThrow();
    expect(()=>assertActivation(p,{...planned,etag:"guessed"},false)).toThrow();
});
it.each(["armed","wrong-attempt","missing-runtime","missing-hash","bad-image","missing-count-guard","transient","override","duplicate-env","drill-enabled","not-ready","generation-drift"])(
    "rejects an unsuitable starting snapshot (%s)",(scenario)=>{
        const base=job(),c=base.template.template.containers[0];
        switch(scenario){
            case "armed": c.env.find((v:any)=>v.name==="PBOS_MISSION_EXECUTION_APPROVED").value="true";break;
            case "wrong-attempt": c.env.find((v:any)=>v.name==="PBOS_REHEARSAL_STORAGE_ID").value=randomUUID();break;
            case "missing-runtime": c.env=c.env.filter((v:any)=>v.name!=="PBOS_WORKER_ID");break;
            case "missing-hash": c.env=c.env.filter((v:any)=>v.name!=="PBOS_REHEARSAL_STATE_SHA256");break;
            case "bad-image": c.image="unreviewed:latest";break;
            case "missing-count-guard": base.executionCount=-1;break;
            case "transient": c.env.push({name:"PBOS_VERCEL_SANDBOX_TOKEN",value:"test"});break;
            case "override": Object.assign(c,{command:["sh"]});break;
            case "duplicate-env": c.env.push(c.env[0]);break;
            case "drill-enabled": c.env.push({name:"PBOS_REHEARSAL_DRAFT_ACK_DRILL",value:"withhold-one-create-response"});break;
            case "not-ready": base.terminalCondition.state="CONDITION_FAILED";break;
            case "generation-drift": base.observedGeneration="25";break;
        }
        expect(()=>projectActivation(base)).toThrow("A1_ACTIVATION_PROJECTION");
    });
