import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {compile,prioritize} from "./mission-plan.mjs";
import {apply} from "./aspiration.mjs";
const plan=JSON.parse(readFileSync(new URL("../../docs/operations/playbook-progress/mission-plan/plan.json",import.meta.url)));
test("every published mission has one ordered implementation and check",()=>{
  assert.equal(plan.missions.length,43);
  assert.deepEqual(compile(plan.missions),plan.missions);
});
test("missing, duplicate and circular planning references fail closed",()=>{
  const first="ARCH-02\t1\t-\tbuild\ttest";
  for(const input of [first+"\n"+first,first.replace("-\tbuild","ARCH-02\tbuild"),first.replace("02","99")])
    assert.throws(()=>compile(plan.missions,input));
});
test("a feature needs an eligible canonical mission and an implementation",()=>{
  const supported=[{requirement:"CAR-05"},{requirement:"ARCH-08"},{requirement:"RES-04"}];
  const rows=plan.missions.map(r=>r.code==="ARCH-08"?{...r,status:"Blocked"}:r);
  assert.deepEqual(prioritize(supported,rows).map(t=>t.requirement),["RES-04","CAR-05"]);
  assert.deepEqual(prioritize([],rows),[]);
});
test("reject executable proposals, fake certifications and wrong evidence fields",()=>{
  const src='  const goalText = current ? "Career exploration draft\\n\\n" + current\n          {current && current.slice(1).map';
  const task={path:"app/journey/page.tsx"};
  const proposal={hasPlan:"current[2].trim().length > 0",planned:"Evidence gathering is planned.",missing:"Add an evidence gathering step."};
  assert.match(apply(task,src,proposal),/No verified skill claimed/);
  for(const edit of [{hasPlan:"fetch()"}, {hasPlan:"current[1].trim().length > 0"}, {planned:"Evidence was verified."},{missing:"<script>"}])
    assert.throws(()=>apply(task,src,{...proposal,...edit}));
});
test("one Record draft contributes to nine missions without granting completion",()=>{
  const rows=compile(plan.missions);
  const partial=rows.filter(r=>r.implementation?.pr===355);
  assert.deepEqual(partial.map(r=>r.code),["PHASE-01","ARCH-10","ARCH-02","CSR-04","ARCH-03","ARCH-05","CSR-05","ARCH-09","CSR-06"]);
  assert.ok(partial.every(r=>r.status==="Eligible" && r.implementation.scope));
  assert.equal(rows.filter(r=>r.implementation).length,9);
});
