import assert from "node:assert/strict";
import {readFileSync,writeFileSync} from "node:fs";
import {execFileSync} from "node:child_process";
import {fileURLToPath,pathToFileURL} from "node:url";
import {join,dirname} from "node:path";
const here=dirname(fileURLToPath(import.meta.url));
const dir=join(here,"../../docs/operations/playbook-progress/mission-plan");
const groups=["Trust and identity","Shared data and decisions","Scholar tools","Mentors and letters","Career and finance","Founder and administration"];
const source=readFileSync(join(dir,"work.tsv"),"utf8");
// Scope is keyed by requirement, never by the row position or the whole wave.
const contributions = {
  "PHASE-01":"Discard stale Record sessions on logout and account changes",
  "ARCH-10":"Compare owner, unrelated Scholar and mentor access for summaries",
  "ARCH-02":"Restrict Compass and résumé adapter fields",
  "CSR-04":"Version the record and retain course source IDs",
  "ARCH-03":"Review, edit and dismiss local summary proposals",
  "ARCH-05":"Validate summary corrections on the server",
  "CSR-05":"Save consent receipts and reject conflicting retries",
  "ARCH-09":"Record claim withdrawals separately from reported verifiers",
  "CSR-06":"Export or remove saved summaries and check link revocation",
};
export function compile(missions,lines=source){
  const byId=new Map(missions.map(m=>[m.id,m]));
  const seen=new Map();
  return lines.trim().split("\n").map((line,index)=>{
    const [code,w,after,deliverable,acceptance,...extra]=line.split("\t");
    const id="048-"+(/^(OS-|PHASE-)/.test(code)?"":"requirement-")+code.toLowerCase();
    const mission=byId.get(id);
    assert(mission&&!seen.has(code)&&groups[+w-1]&&deliverable&&acceptance&&!extra.length,"Invalid plan row "+code);
    const sequenceAfter=after==="-"?[]:after.split(" ");
    for(const key of sequenceAfter)assert(seen.has(key)&&seen.get(key)<=+w,"Unknown or circular dependency "+key);
    seen.set(code,+w);
    const work = Object.hasOwn(contributions,code)
      ? {implementation:{pr:355,scope:contributions[code],author:"Codex"}} : {};
    return {...mission,...work,code,order:index+1,wave:+w,sequenceAfter,deliverable,acceptance};
  });
}
export function canonical(root,sha){
  return JSON.parse(execFileSync(join(here,"../../node_modules/.bin/tsx"),[join(here,"progress-plan.ts"),root,sha],{encoding:"utf8"}));
}
export function prioritize(tasks,rows){
  const rank=new Map(rows.filter(r=>r.status==="Eligible").map(r=>[r.code,r.order]));
  return tasks.filter(t=>!t.requirement||rank.has(t.requirement))
    .sort((a,b)=>(rank.get(a.requirement)??Infinity)-(rank.get(b.requirement)??Infinity));
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const [, ,root,sha]=process.argv;
  const missions=canonical(root,sha),rows=compile(missions);
  const eligible=missions.filter(t=>t.status==="Eligible");
  assert.deepEqual(new Set(rows.map(r=>r.id)),new Set(eligible.map(r=>r.id)),"Reconcile changed eligibility before publishing");
  const base="https://github.com/sgwalton87/playbook-platform/tree/"+sha;
  const lines=["# Playbook delivery plan · "+rows.length+" missions","",
    "December 14, 2026 · [Playbook source]("+base+") · [Requirements]("+base+"/docs/INTELLIGENCE/PLAYBOOK_TRACEABILITY_MATRIX.md) · [Engineering roadmap]("+base+"/docs/INTELLIGENCE/PLAYBOOK_IMPLEMENTATION_ROADMAP.md) · [Machine-readable plan](plan.json) · [Progress](../README.md)","",
    "The canonical planner found "+eligible.length+" eligible missions out of "+missions.length+". These are proposed engineering assignments. Eligibility alone grants no authority to run, merge or deploy. A mission can require several pull requests.","",
    "**Rows 1–9** · [Mission status](first-nine.md) · [Implementation evidence, screenshots and limits](record-evidence.md)","",
    "**Start in parallel** with identity, database access parity and the proposal state model. Keep identity changes separate from database changes. Validate the first Scholar session in [#318](https://github.com/sgwalton87/playbook-platform/pull/318) before relying on signed-in tests. Finance unit tests can proceed independently.","",
    "**How to read the order** — Each row lists suggested engineering dependencies for the full result. These are planning recommendations. Independent UI or test work can start earlier. Avoid concurrent changes to the same files. Separate work on Journey and the résumé editor from changes to shared Record interfaces until those interfaces are agreed.","",
    "**Completion rule** — Link each PR to the canonical ID in plan.json. Require evidence for the route, interface, durable state, permission boundaries, PBOS integration, accessibility, security, desktop and mobile acceptance and independent validation at the same revision. Use isolated accounts for write tests. Keep production publishing separate. Never mark the whole mission complete on the strength of a preview or a single partial release.","",
    "**Worker scope** — The local worker ranks supported tasks by this plan and checks open PRs for overlap. The plan does not generate implementations for unsupported work. Changes to authentication, permissions, schemas, messaging, paid data or administration require separate review before release.",""];
  groups.forEach((g,i)=>{
    const group=rows.filter(r=>r.wave===i+1);
    lines.push("## "+(i+1)+". "+g+" · "+group.length,"","| Mission | Suggested prerequisites | First change and deliverable | Acceptance evidence |","|---|---|---|---|");
    for(const r of group)lines.push("| "+r.code+(r.implementation?" · 🟡 [Partial work #"+r.implementation.pr+"](https://github.com/sgwalton87/playbook-platform/pull/"+r.implementation.pr+") · "+r.implementation.scope:"")+" | "+(r.sequenceAfter.join(", ")||"Independent")+" | "+r.deliverable+" | "+r.acceptance+" |");
    lines.push("");
  });
  writeFileSync(join(dir,"plan.json"),JSON.stringify({revision:sha,missions:rows},null,2)+"\n");
  writeFileSync(join(dir,"README.md"),lines.join("\n"));
  console.log(rows.length+" unique missions verified",groups.map((_,i)=>rows.filter(r=>r.wave===i+1).length));
}
