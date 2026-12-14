import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,mkdirSync,writeFileSync} from "node:fs";
import {join,dirname} from "node:path";
import {tmpdir} from "node:os";
import {choices,implementChoice} from "./choices.mjs";
import {recentBatch} from "./cadence.mjs";
const src='"use client";\n{report.recommendations.map(rec => ( <div key={rec.id}><ul></ul></div> ))}';
const valid={transition:"current === selected ? null : selected",accept:"Accept",defer:"Defer",dismiss:"Dismiss"};
test("ARCH-08 requires an open matrix gap and a compatible unmodified list",()=>{
  const root=mkdtempSync(join(tmpdir(),"choices-"));
  function write(path,text){mkdirSync(dirname(join(root,path)),{recursive:true});writeFileSync(join(root,path),text)}
  const matrix="docs/INTELLIGENCE/PLAYBOOK_TRACEABILITY_MATRIX.md";
  const path="components/compass/CompassCoreCard.tsx";
  write(path,src);
  assert.deepEqual(choices(root),[]);
  const row="| ARCH-08 | Human agency: accept, dismiss, defer | Missing |";
  write(matrix,row.replace("Missing","Complete"));
  assert.deepEqual(choices(root),[]);
  write(matrix,row);
  const [task]=choices(root);
  assert.equal(task.id,"choice-compass");
  for(const edit of [{transition:"fetch(url)"},{accept:"Accept <script>"},{dismiss:"Send"}])
    assert.throws(()=>implementChoice(task,src,{...valid,...edit}));
  write(path,implementChoice(task,src,valid));
  assert.deepEqual(choices(root),[]);
});
const now=Date.parse("2026-12-14T05:07:00Z");
function run(minutes,jobs,missing=false){
  const gh=(_,path)=>JSON.stringify(path.includes("workflows")?
    {workflow_runs:[{id:9},{id:8,run_started_at:new Date(now-minutes*60000).toISOString()}]}:
    {jobs,total_count:jobs.length+Number(missing)});
  return recentBatch(gh,"a/b","9",now);
}
test("a delayed tick cannot start another batch within 60 minutes",()=>{
  const job={name:"screens (choice-compass) / build",conclusion:"failure"};
  assert.equal(run(59,[job]),8);
  assert.equal(run(61,[job]),null);
  assert.equal(run(20,[{name:"plan"}]),null);
  assert.equal(run(20,[{...job,conclusion:"skipped"}]),null);
  assert.throws(()=>run(20,[job],true));
});
