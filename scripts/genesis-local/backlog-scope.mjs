import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {compile} from "./mission-plan.mjs";

// The reviewed plan supplies identities and edges only. Never use its cached statuses.
const plan=JSON.parse(readFileSync(new URL("../../docs/operations/playbook-progress/mission-plan/plan.json",import.meta.url)));
const rows=compile(plan.missions);
assert.equal(rows.length,43);
assert.deepEqual(rows,plan.missions,"Reconcile the mission plan before selecting work");
// The offline proposal worker cannot resolve identity or retention decisions.
const decisions=new Set(["PHASE-01","CSR-06"]);
const byId=new Map(rows.map(row=>[row.id,row]));
const byCode=new Map(rows.map(row=>[row.code,row.id]));

export function reservedMission(ref){
  const match=/^agent\/pbos-queue-m(\d{2})-/.exec(ref);
  if(!match) return;
  const row=rows.find(r=>r.order===Number(match[1]));
  assert(row,"Unrecognized queue mission");
  return row.id;
}

export function scopeTasks({tasks,completed=[],excluded=[]}){
  const complete=new Set(completed);
  const held=new Set(excluded);
  const allowed=[],audit=[];
  for(const task of tasks){
    const row=byId.get(task.id);
    const waiting=row?.sequenceAfter.filter(code=>!complete.has(byCode.get(code)));
    const reason=!row?"Outside the mission plan":
      decisions.has(row.code)?"Requires an explicit decision":
      complete.has(task.id)?"Complete":held.has(task.id)?"Already claimed":
      waiting.length?"Waiting for "+waiting.join(", "):null;
    if(reason) audit.push({id:task.id,reason});
    else allowed.push(task);
  }
  return {allowed,audit};
}
