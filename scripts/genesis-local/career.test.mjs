import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,mkdirSync,writeFileSync,existsSync} from "node:fs";
import {join,dirname} from "node:path";
import {tmpdir} from "node:os";
import {missions,discoverMissions} from "./missions.mjs";
import {plan} from "./availability.mjs";

test("registered capabilities have inference, reconstruction, checks and review scope",()=>{
  for(const [key,entry] of missions){
    for(const field of ["discover","apply","propose","title"])assert.equal(typeof entry[field],"function");
    assert(entry.scope.length>20);
    assert(existsSync(new URL("./"+key+"-browser.mjs",import.meta.url)));
  }
});

test("career work needs the matrix, route authority and an unclaimed intact page",()=>{
  const root=mkdtempSync(join(tmpdir(),"career-"));
  function write(path,text){mkdirSync(dirname(join(root,path)),{recursive:true});writeFileSync(join(root,path),text)}
  const path="app/journey/page.tsx";
  const src='"use client";\n  return <FirstJourney />;';
  write(path,src);
  write("docs/INTELLIGENCE/PLAYBOOK_TRACEABILITY_MATRIX.md","| CAR-04 | Multiple alternatives and reversible goal revision/history | Partial |");
  assert.deepEqual(discoverMissions(root),[]);
  write("docs/INTELLIGENCE/CAREER_JOURNEY.md",path);
  const [t]=discoverMissions(root);
  assert.equal(t.id,"career-comparison");
  assert.deepEqual(plan(root,[{state:"OPEN",headRefName:"elsewhere",files:[{path}]}],[t]),[]);
  const valid={transition:"history.slice(0, cursor + 1).concat(next)",motivation:"What interests you?",evidence:"What could you learn?",step:"What is a small, actionable step?"};
  const render=missions.get("career").apply;
  for(const change of [{transition:"history.concat(next)"},{transition:"fetch(url)"},{motivation:"<script>"},{evidence:valid.step}]){
    assert.throws(()=>render(t,src,{...valid,...change}));
  }
  write(path,render(t,src,valid));
  assert.deepEqual(discoverMissions(root),[]);
});
