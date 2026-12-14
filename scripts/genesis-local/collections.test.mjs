import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,mkdirSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {dirname,join} from "node:path";
import {available,catalog,replaceOnce,validate} from "./collections.mjs";
const root=mkdtempSync(join(tmpdir(),"pbos-collections-"));
for(const task of catalog){
  mkdirSync(dirname(join(root,task.path)),{recursive:true});
  writeFileSync(join(root,task.path),"const ["+task.list+", "+task.fields.map(f=>task.item+"."+f).join(" ")+" {"+task.list+".map(("+task.item+") =>");
}
test("four attempts maximum, distinct screens and bounded review queue",()=>{
  assert.equal(available(root,[],50).length,4);
  const open=Array.from({length:8},(_,i)=>({state:"OPEN",headRefName:"agent/pbos-queue-"+i,files:[]}));
  assert.equal(available(root,open).length,0);
  assert.equal(available(root,open.slice(0,7)).length,1);
});
test("skip claimed paths and previously proposed branches",()=>{
  const rows=[{state:"OPEN",headRefName:"some-fix",files:[{path:catalog[0].path}]},
    {state:"CLOSED",headRefName:"agent/pbos-queue-"+catalog[1].id}];
  for(const t of available(root,rows)) assert(!catalog.slice(0,2).includes(t));
});
test("reject unsafe expressions, extra fields, markup, missing fields and repeated anchors",()=>{
  const task=catalog[0];
  const result={label:"Search badges",placeholder:"Name or source",predicate:task.fields.map(f=>"(row."+f+" ?? '').toLowerCase().includes(term)").join(" || ")};
  validate(task,result);
  for(const predicate of [result.predicate+" || fetch('x')",result.predicate.replace("row.description","row.id"),"true",result.predicate+"\nthrow Error()"])
    assert.throws(()=>validate(task,{...result,predicate}));
  assert.throws(()=>validate(task,{...result,label:"Search {evil()}"}));
  assert.throws(()=>replaceOnce("aaa","a","b"));
});
