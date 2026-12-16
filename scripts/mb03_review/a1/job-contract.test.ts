import ids from "../../../pbos/genesis-state/a1-rehearsals.json";
import { describe, expect, it } from "vitest";
import { rehearsalWorker } from "../../../pbos/master-builder/vercel-remote-provider";
import { requireProtectedMb03Environment } from "../../../pbos/tools/mb03-protected-playbook-codex";
import { verifyArmedTask } from "./job-contract";
import { attempt } from "./observer";

const {makeArmedFixtureTask}=require("./runtime-fixture.cjs");
const cfg={seedSha:"a".repeat(64),custodianKeySha:"b".repeat(64)};
function taskFixture() {
    return makeArmedFixtureTask("fixture",cfg.seedSha,cfg.custodianKeySha,{rehearsalWorker,attempt});
}

describe("A1 armed task and controller input parity",()=>{
    it("passes the real controller environment parser without obtaining any secret",()=>{
        const task=taskFixture();
        verifyArmedTask(task,cfg);
        const env=Object.fromEntries(task.containers[0].env.map((v:any)=>[v.name,v.value??"fixture-only"]));
        env.CLOUD_RUN_JOB="pbos-mb03-playbook-rehearsal";
        env.PBOS_DATABASE_URL="postgresql://pbos_mb03_rehearsal_executor@ep-crimson-hall-arwa9ba2.test.neon.tech/mb03_rehearsal_clean";
        expect(requireProtectedMb03Environment(env,false,true).PBOS_REHEARSAL_STORAGE_ID).toBe(attempt);
    });

    it("rejects each missing required entry before a reservation",()=>{
        for(const {name} of taskFixture().containers[0].env){
            const task=taskFixture(), c=task.containers[0];
            c.env=c.env.filter((entry:any)=>entry.name!==name);
            expect(()=>verifyArmedTask(task,cfg),name).toThrow("A1_ARMED_JOB_CONTRACT");
        }
    });

    it.each(["private source","writable canon","wrong snapshot","early grant","signer collision","floating secret",
        "unknown secret","omitted command"])(
        "rejects a mismatched protected input (%s)",fault=>{
            const task=taskFixture(), env=task.containers[0].env;
            const volume=(name:string)=>task.volumes.find((v:any)=>v.name===name);
            if(fault==="unknown secret") env.push({name:"UNEXPECTED",
                valueSource:{secretKeyRef:{secret:"mb03-rehearsal-writer-grant",version:"1"}}});
            if(fault==="omitted command") delete task.containers[0].command;
            if(fault==="private source") volume("fixture-provider").secret.items[0].path="public.pem";
            if(fault==="writable canon") volume("pps").gcs.readOnly=false;
            if(fault==="wrong snapshot") volume("observation").gcs.mountOptions=["only-dir=mb03-admission/"+"2".repeat(64)];
            if(fault==="early grant") volume("fixture-operator").secret.secret="mb03-rehearsal-writer-grant";
            if(fault==="signer collision") env.find((v:any)=>v.name==="PBOS_PROVIDER_PUBLIC_KEY_SHA256").value=cfg.custodianKeySha;
            if(fault==="floating secret") volume("fixture-observation").secret.items[0].version="latest";
            expect(()=>verifyArmedTask(task,cfg)).toThrow("A1_ARMED_JOB_CONTRACT");
        });
});

it("rejects the opposite acknowledgment policy even for a valid pinned task",()=>{
    const task=taskFixture(), c=task.containers[0];
    if (attempt===ids.full) c.env.push({name:"PBOS_REHEARSAL_DRAFT_ACK_DRILL",value:"withhold-one-create-response"});
    else c.env=c.env.filter((e:any)=>e.name!=="PBOS_REHEARSAL_DRAFT_ACK_DRILL");
    expect(()=>verifyArmedTask(task,cfg)).toThrow("A1_ARMED_JOB_CONTRACT");
});
