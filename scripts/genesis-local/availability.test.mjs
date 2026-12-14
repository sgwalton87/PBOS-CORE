import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,writeFileSync,mkdirSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {scan,plan,guard,makeChanges} from "./availability.mjs";
const root=mkdtempSync(join(tmpdir(),"pbos-discover-"));
const route="app/api/workshops/route.ts";
const page="app/pilot/page.tsx";
const screen=`"use client";
type Session = { capacity: number; enrolled_count: number; };
type ResponseBody = { sessions?: Session[] };
const [sessions,setSessions]=useState<Session[]>([]);
fetch("/api/workshops")
  return (
    <PlaybookPage><PlaybookMetrics></PlaybookMetrics>
      {!loading && visible.length === 0 ? (
        <div />
      ) : <PlaybookGrid>{visible.map(s=>s.capacity-s.enrolled_count)}</PlaybookGrid>}
    </PlaybookPage>
  )`;
const endpoint=`export async function GET(){
const {user}=await requireUser();
if(!user) return NextResponse.json({}, { status: 401 });
return NextResponse.json({ sessions: result.data || [] });
}
export async function POST(){return "not modified"}`;
for(const [p,s] of [[page,screen],[route,endpoint]]){
  mkdirSync(join(root,p,".."),{recursive:true});
  writeFileSync(join(root,p),s);
}
const task=scan(root)[0];
const result={label:"Available seats",predicate:"row.enrolled_count < row.capacity"};
test("discovers an unseen route pair from source alone",()=>{
  assert.equal(task.id,"availability-pilot");
  assert.equal(task.route,route);
  assert.equal(task.key,"sessions");
  const edits=makeChanges(task,screen,endpoint,result);
  assert.equal(Object.keys(edits).length,3);
  assert(edits[route].endsWith(endpoint.slice(endpoint.indexOf("export async function POST"))));
  assert(edits[page].includes("shownEntries.map"));
});
test("a claim on either side or its tests excludes the mission",()=>{
  for(const path of [page,route,"tests/unit/availability-pilot.test.ts"]){
    assert.deepEqual(plan(root,[{state:"OPEN",headRefName:"other",files:[{path}]}],[]),[]);
  }
  assert.deepEqual(plan(root,[{state:"CLOSED",headRefName:"agent/pbos-queue-"+task.id}],[]),[]);
});
test("ten distinct attempts even with more than a hundred pending reviews",()=>{
  const waiting=Array.from({length:108},(_,i)=>({state:"OPEN",headRefName:"agent/pbos-queue-"+i,files:[]}));
  waiting[107].files.push({path:"app/sample0/page.tsx"});
  const screens=Array.from({length:12},(_,i)=>({id:"sample"+i,path:"app/sample"+i+"/page.tsx"}));
  const batch=plan(root,waiting,[screens[0],screens[1],...screens]);
  assert.deepEqual(batch.map(t=>t.id),[task.id,...screens.slice(1,10).map(t=>t.id)]);
});
test("rejects additional logic, calls, unrelated fields and JSX",()=>{
  for(const predicate of ["row.hidden < row.capacity","fetch(location)","row.capacity = 2",result.predicate+" || true"]){
    assert.throws(()=>guard(task,{...result,predicate}));
  }
  assert.throws(()=>guard(task,{...result,label:"{document.title}"}));
});
test("skip existing features or unauthenticated handlers",()=>{
  writeFileSync(join(root,page),screen+"\n// hasAvailability");
  assert.equal(scan(root).length,0);
  writeFileSync(join(root,page),screen);
  writeFileSync(join(root,route),endpoint.replace("await requireUser()","load()"));
  assert.equal(scan(root).length,0);
});
