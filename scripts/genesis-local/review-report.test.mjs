import {test} from "node:test";
import assert from "node:assert/strict";
import {summarize} from "./review-report.mjs";
const sha="a".repeat(40);
const pr={number:346,headRefName:"agent/pbos-queue-albums",files:[{path:"app/albums/page.tsx"}],headRefOid:sha,
  state:"OPEN",mergeable:"MERGEABLE",baseRefName:"main",changedFiles:1,isCrossRepository:false,isDraft:true,
  reviewDecision:"REVIEW_REQUIRED",latestReviews:[],reviews:[],statusCheckRollup:["Public browser QA","validate","Dependency security audit"].map(name=>({name,conclusion:"SUCCESS"}))};
test("only suggest review text for a known single file with passing checks",()=>{
  assert.match(summarize(pr),/I approve merging #346 at aaaaaaaa/);
  for(const patch of [{statusCheckRollup:[]},{changedFiles:2},{files:[]},{isCrossRepository:true},{state:"CLOSED"},{mergeable:"CONFLICTING"},{reviewDecision:"CHANGES_REQUESTED"}]){
    assert.doesNotMatch(summarize({...pr,...patch}),/I approve/);
  }
});
test("match the latest approval against the full review commit",()=>{
  const review={author:{login:"PlaybookNoReply"},state:"APPROVED",submittedAt:"2026-12-14T06:11:07Z"};
  const item={...pr,latestReviews:[review],reviews:[{...review,commit:{oid:sha}}],reviewDecision:"APPROVED"};
  const pending=summarize({...item,statusCheckRollup:[{name:"Trusted localhost Scholar QA",conclusion:"SKIPPED"}]});
  assert.match(pending,/Check validation before merge/);
  assert.match(pending,/Signed-in CI checks skipped/);
  assert.doesNotMatch(pending,/before approval/);
  assert.match(summarize(item),/approved this commit/);
  assert.doesNotMatch(summarize({...item,headRefOid:"b".repeat(40)}),/approved this commit/);
});
