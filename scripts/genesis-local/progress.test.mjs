import {test} from "node:test";
import assert from "node:assert/strict";
import {feature,published,firstNine} from "./progress.mjs";
const pr={number:346,headRefName:"agent/pbos-queue-albums",headRefOid:"a".repeat(40),isDraft:true,state:"OPEN",files:[{path:"app/albums/page.tsx"}],statusCheckRollup:[],latestReviews:[],reviews:[]};
const assets=url=>Buffer.from(url.endsWith(".js")?"Search Albums Search by title, category, or description":'<div data-dpl-id="dpl_example"><script src="/_next/static/chunks/app/albums/page.js"></script>');
test("approval alone cannot change a draft to live",()=>{
  assert.equal(feature({...pr,reviewDecision:"APPROVED"},assets).status,"In progress");
  assert.equal(feature({...pr,state:"MERGED"},assets).status,"Live");
  assert.equal(feature({...pr,state:"MERGED"},()=>Buffer.from("no proof")).status,"In progress");
});
test("failed checks and conflicts block work",()=>{
  assert.equal(feature({...pr,statusCheckRollup:[{conclusion:"FAILURE"}]}).status,"Blocked");
  assert.equal(feature({...pr,mergeable:"CONFLICTING"}).status,"Blocked");
});
test("no green release status without marker matches and a deployment",()=>{
  assert(published(()=>Buffer.from("")).every(row=>row.status==="Blocked"));
  assert(published(()=>{throw Error("offline")}).every(row=>row.status==="Blocked"));
  assert(published(assets).every(row=>row.status==="Blocked"));
});

import {linkFeatures} from "./feature-missions.mjs";
test("requirement and suggested area links never award launch credit",()=>{
  const ids=[{id:"048-requirement-arch-08",status:"Eligible"},{id:"048-phase-07",status:"Blocked"}];
  const rows=linkFeatures(["Recommendation acceptance and undo","Role recommendation choices","Badge search","Unknown"].map(name=>({name,status:"Live"})),ids);
  assert.equal(rows[0].missionId,rows[1].missionId);
  assert.match(rows[2].contribution,/Suggested area/);
  assert.equal(rows[3].missionId,undefined);
  assert.deepEqual(ids.map(x=>x.status),["Eligible","Blocked"]);
});
test("Record release evidence cannot transfer to another deployment",()=>{
  const row=feature({...pr,number:355,state:"MERGED",isDraft:false,
    headRefName:"agent/pbos-queue-trust-wave-one",headRefOid:"8e8a5c180eee4fb39a31eb7639be5ad9295c69dc"},assets);
  assert.equal(row.status,"In progress");
  assert.match(row.reason,/Recheck the Record/);
});
test("first-nine review branches remain pending without same-release proof",()=>{
  for (const [i,id] of ["identity-boundary","summary-suggestions","current-trust","record-sources","achievement-edits","portable-record","proposal-controls"].entries()) {
    const row=feature({...pr,number:363+i,headRefName:"agent/pbos-queue-"+id,state:"MERGED"},assets);
    assert.equal(row.status,"In progress");
    assert.ok(!row.name.startsWith("Queue change"));
  }
});
test("a matching reviewed commit cannot carry over if the deployment changes",()=>{
  const row=feature({...pr,number:369,state:"MERGED",isDraft:false,
    headRefName:"agent/pbos-queue-proposal-controls",headRefOid:"b2ccf52eb914a76e6093d3df4e1199038a711361"},assets);
  assert.equal(row.status,"In progress");
});
test("a shared release contributes to multiple missions without multiplying releases",()=>{
  const source=Array.from({length:9},(_,i)=>"| 🟡 "+(i+1)+" · Work | [#372](https://example.org) #373 | Checked | Pending |").join("\n");
  const rows=firstNine(source,[{number:372,status:"Live"},{number:373,status:"In progress"}]);
  assert.equal(rows.length,9);
  assert.equal(rows[6].id,"CSR-05");
  assert.equal(new Set(rows.flatMap(row=>row.live)).size,1);
  assert.ok(rows.every(row=>row.status==="In progress"&&row.live[0]===372));
  assert.throws(()=>firstNine(source.split("\n")[0],[]));
});

import {coverage,coverageMarkdown} from "./mission-coverage.mjs";
test("each tracked change has one primary group even when a PR delivers multiple changes",()=>{
 const missions=Array.from({length:11},(_,i)=>({id:String(i),name:"Area "+i,reason:"Proof needed"}));
 const plan=missions.slice(0,10).map((m,i)=>({...m,order:i+1,acceptance:"Confirm this flow"}));
 const features=["0","9","10","10","absent"].map(missionId=>({number:333,name:"Change",missionId,status:"Live"}));
 features.push({number:375,name:"Open PR",missionId:"9",status:"In progress"});
 const data={missions,plan,features};
 const c=coverage(data);
 assert.deepEqual(c.live,[1,1,2]);
 assert.equal(c.unmapped.length,1);
 assert.equal(c.planned[9].changes.length,2);
 assert.match(coverageMarkdown(data),/Open PR #375/);
 assert.match(coverageMarkdown(data),/Needs a mission assignment/);
});
