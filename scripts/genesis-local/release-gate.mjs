// Run in a Playbook checkout with the release and source PR commits fetched.
// Produces a pinned Vercel request only after the reviewed bundle is merged.
// The caller must independently verify domain, budget and release authorization.
import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
import assert from "node:assert/strict";

const spec=JSON.parse(readFileSync(process.argv[2],"utf8"));
const repo="sgwalton87/playbook-platform";
const git=(...args)=>execFileSync("git",args,{encoding:"utf8",maxBuffer:8*1024*1024});
const api=(path)=>JSON.parse(execFileSync("gh",["api","repos/"+repo+"/"+path],{encoding:"utf8",maxBuffer:16*1024*1024}));
const {base,release,review,pr,features,project}=spec;
assert([base,release,review].every(h=>/^[a-f0-9]{40}$/.test(h)));
assert.equal(project,"prj_mZ74XbviZKKplwVYPU3FLhFNka73");
const info=api("pulls/"+Number(pr));
assert.equal(info.base.ref,"main");
assert.equal(info.head.repo.full_name,repo);
assert.equal(info.head.sha,review);
assert.equal(info.head.ref,"release/pbos-four-ui");
git("merge-base","--is-ancestor",base,release);
git("merge-base","--is-ancestor",release,review);
const files=git("diff","--name-only",base,release).trim().split("\n");
const changes=files.filter(f=>f!=="vercel.json"&&!/^docs\/(INTELLIGENCE|releases)\/[\w-]+\.md$/.test(f));
assert.deepEqual(changes.sort(),Object.keys(features).sort());
const config=sha=>JSON.parse(git("show",sha+":vercel.json"));
const expected=config(base);
for(const branch of ["release/pbos-four-ui","agent/genesis-scheduled-worker","fix/workspace-load-recovery"]) expected.git.deploymentEnabled[branch]=false;
assert.deepEqual(config(release),expected);
const parent=git("rev-parse",review+"^2").trim();
assert.equal(git("rev-parse",review+"^1").trim(),release);
assert.deepEqual(git("diff","--name-only",parent,review).trim().split("\n"),files);
const integrated=config(parent);
integrated.git.deploymentEnabled["release/pbos-four-ui"]=false;
assert.deepEqual(config(review),integrated);
const merged=info.merged===true;
const source=merged?info.merge_commit_sha:review;
if(merged) assert.equal(git("rev-parse",source+"^{tree}").trim(),git("rev-parse",review+"^{tree}").trim(),"Merged tree differs from review");
else assert.equal(info.base.sha,parent,"Refresh review after main advances");
for(const [path,record] of Object.entries(features)){
  const head=api("pulls/"+Number(record.pr)).head.sha;
  assert.equal(head,record.sha);
  const blob=git("rev-parse",head+":"+path).trim();
  for(const sha of [release,review,source])
    assert.equal(git("rev-parse",sha+":"+path).trim(),blob);
  console.error("Matched",path,blob);
}
const checks=api("commits/"+review+"/check-runs?per_page=100").check_runs;
const pending=checks.filter(c=>!["success","neutral","skipped"].includes(c.conclusion));
if(pending.length){
  console.error("BLOCKED: checks incomplete or unsuccessful",pending.map(c=>c.name));
  process.exit(2);
}
for(const label of ["Dependency security audit","Public browser QA","validate"])
  assert(checks.some(c=>c.name===label&&c.app.slug==="github-actions"&&c.conclusion==="success"),"Missing successful "+label);

if(!merged){
  console.error("BLOCKED: release pull request is unmerged. No deployment request emitted.");
  process.exitCode=2;
}else{
  assert(api("pulls/"+pr+"/reviews?per_page=100").some(r=>r.state==="APPROVED"&&r.commit_id===review&&r.user.login!==info.user.login));
  assert.equal(api("commits/main").sha,source,"Main advanced since merge");
  assert.equal(api("commits/"+release).sha,release);
  console.log(JSON.stringify({project,name:"the-playbook",target:"production",gitSource:{type:"github",repoId:1273877600,ref:release,sha:release}},null,2));
}
