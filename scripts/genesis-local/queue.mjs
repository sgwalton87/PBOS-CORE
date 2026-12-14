import {resumeTasks,implementResume} from "./resume.mjs";
// No npm dependencies in the writer. Rebuild each patch from trusted main.
import {recentBatch} from "./cadence.mjs";
import {choices,implementChoice} from "./choices.mjs";
import {scan,makeChanges,plan,testPath} from "./availability.mjs";
import {available,catalog,implement} from "./collections.mjs";
import {execFileSync} from "node:child_process";
import {existsSync,appendFileSync,readFileSync,writeFileSync,mkdirSync} from "node:fs";
import {join,resolve} from "node:path";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
const [mode,folder,output,id]=process.argv.slice(2);
const root=resolve(folder),dir=resolve(output),env=process.env;
const repo="sgwalton87/playbook-platform";
const run=(bin,...args)=>execFileSync(bin,args,{cwd:root,encoding:"utf8",maxBuffer:16*1024*1024}).trim();
const git=(...args)=>run("git",...args);
const gh=(...args)=>run("gh",...args);
const digest=s=>createHash("sha256").update(s).digest("hex");
const base=git("rev-parse","HEAD");
const branch="agent/pbos-queue-"+id;
const task=(mode==="pack" ? JSON.parse(readFileSync(join(dir,"inbox.json"))).task :
  [...catalog,...resumeTasks(root),...choices(root),...scan(root)].find(t=>t.id===id));
const paths=task?.route?[task.path,task.route,testPath(task)]:[task?.path];
const fingerprint=()=>digest(JSON.stringify(paths.map(p=>[p,digest(readFileSync(join(root,p)))])));
const emit=(name,value)=>appendFileSync(env.GITHUB_OUTPUT,name+"="+value+"\n");
function checkMain(){
  assert.equal(gh("api","repos/"+repo,"--jq",".visibility"),"public");
  assert.equal(gh("api","repos/"+repo+"/commits/main","--jq",".sha"),base);
  if(env.GITHUB_ACTIONS){
    assert(env.GITHUB_REPOSITORY===repo);
    if(env.GITHUB_EVENT_NAME==="push" && mode==="plan") assert(["refs/heads/agent/pbos-queue-scheduler","refs/heads/agent/pbos-queue-discovery","refs/heads/agent/pbos-queue-throughput","refs/heads/agent/pbos-queue-recovery"].includes(env.GITHUB_REF));
    else assert(env.GITHUB_REF==="refs/heads/main" && env.GITHUB_SHA===base);
  }
}
function candidates(){
  checkMain();
  const query=`query($endCursor:String){
    repository(owner:"sgwalton87",name:"playbook-platform"){
      pullRequests(first:25,states:OPEN,after:$endCursor){
        pageInfo{hasNextPage endCursor}
        nodes{number state headRefName changedFiles files(first:100){nodes{path}}}
      }
    }
  }`;
  const rows=gh("api","graphql","--paginate","-f","query="+query,"--jq",".data.repository.pullRequests.nodes[] | @base64");
  const prs=rows.split("\n").filter(Boolean).map(row=>{
    const pr=JSON.parse(Buffer.from(row,"base64"));
    let files=pr.files.nodes;
    if(files.length!==pr.changedFiles){
      const paths=gh("api","--paginate","repos/"+repo+"/pulls/"+pr.number+"/files?per_page=100","--jq",".[] | .filename | @base64");
      files=paths.split("\n").filter(Boolean).map(v=>({path:Buffer.from(v,"base64").toString()}));
    }
    assert.equal(files.length,pr.changedFiles,"Incomplete path inventory");
    return {...pr,files};
  });
  const refs=gh("api","--paginate","repos/"+repo+"/pulls?state=all&per_page=100","--jq",'.[] | select(.head.repo.full_name=="sgwalton87/playbook-platform" and (.head.ref|startswith("agent/pbos-queue-"))) | .head.ref');
  const seen=refs.split("\n").map(headRefName=>({headRefName,state:"CLOSED"}));
  return plan(root,[...prs,...seen],[...resumeTasks(root),...choices(root),...available(root,[...prs,...seen])]);
}
function render(proposal){
  assert(task && proposal.revision===base);
  assert.equal(proposal.modelSha,"509287f78cb4d4cf6b3843734733b914b2c158e43e22a7f4bf5e963800894d3c");
  const read=p=>{
    const src=readFileSync(join(root,p),"utf8");
    assert.equal(digest(src),digest(execFileSync("git",["show",base+":"+p],{cwd:root})));
    return src;
  };
  const changes=task.route?makeChanges(task,read(task.path),read(task.route),proposal.result):
    {[task.path]:task.kind==="resume"?implementResume(task,read(task.path),proposal.result):task.kind==="choice"?implementChoice(task,read(task.path),proposal.result):implement(task,read(task.path),proposal.result)};
  assert.deepEqual(Object.keys(changes),paths);
  for(const [path,content] of Object.entries(changes)){
    const adding=task.route&&path===testPath(task);
    if(adding)assert(!existsSync(join(root,path)));
    writeFileSync(join(root,path),content,{flag:adding?"wx":"w"});
  }
  return fingerprint();
}
if(mode==="plan"){
  const previous=env.GITHUB_ACTIONS==="true"&&env.GITHUB_EVENT_NAME==="schedule"
    ? recentBatch(gh,repo,env.GITHUB_RUN_ID):null;
  const ids=previous?[]:candidates().map(t=>t.id);
  const report=previous?"Skipped duplicate batch after run "+previous:
    ids.length?"Selected "+ids.join(", "):"Idle. No compatible unclaimed work. No feature was built.";
  console.log(report);
  if(env.GITHUB_STEP_SUMMARY)appendFileSync(env.GITHUB_STEP_SUMMARY,report+"\n");
  console.log("Unclaimed eligible screens",ids);
  emit("ids",JSON.stringify(ids));
}else if(mode==="init"){
  assert(task);
  mkdirSync(dir,{recursive:true});
  writeFileSync(join(dir,"inbox.json"),JSON.stringify({revision:base,task}),{flag:"wx"});
}else if(mode==="apply"){
  const proposal=JSON.parse(readFileSync(join(dir,"feature.json")));
  const sha=render(proposal);
  writeFileSync(join(dir,"proposal.json"),JSON.stringify({proposal,sha}),{flag:"wx"});
}else if(mode==="pack"){
  assert(task);
  const body=readFileSync(join(dir,"proposal.json"));
  assert(body.length<4096);
  assert.equal(JSON.parse(body).sha,fingerprint());
  emit("patch",body.toString("base64"));
}else{
  assert(mode==="publish" && task && env.GITHUB_EVENT_NAME==="schedule" && env.GITHUB_ACTIONS==="true");
  assert(candidates().some(t=>t.id===id));
  assert.equal(git("ls-remote","origin","refs/heads/"+branch),"");
  assert.equal(JSON.parse(readFileSync(join(root,"vercel.json"))).git.deploymentEnabled["agent/pbos-queue-*"],false);
  assert(env.PATCH.length<6000);
  const {proposal,sha}=JSON.parse(Buffer.from(env.PATCH,"base64"));
  assert.equal(render(proposal),sha);
  git("switch","-c",branch);
  git("add","--",...paths);
  assert.equal(git("diff","--cached","--name-only"),[...paths].sort().join("\n"));
  const title=task.kind==="choice"?"ARCH-08: reversible local recommendation choices in "+task.name:task.route?"Show availability in "+task.name:"Search "+task.name;
  git("-c","user.name=github-actions[bot]","-c","user.email=41898282+github-actions[bot]@users.noreply.github.com","commit","-m","feat: "+title);
  checkMainAfterCommit();
  git("push","--force-with-lease=refs/heads/"+branch+":","origin","HEAD:refs/heads/"+branch);
  const body=[task.kind==="choice"?"Partial ARCH-08. Accept, defer or dismiss individual recommendations locally. Press again to undo. No persistence, editing, sharing or server action. Review against the existing data source, including demo data where applicable.":task.route?"The authenticated GET adds hasAvailability to existing rows and the page can show only matching records. Existing write paths and eligibility checks stay unchanged.":"Search already loaded "+task.name+" on /"+id+". Clearing restores the list. No persistence or data access changes.",
    "Draft for independent morning review. Confirm wording, keyboard controls, result counts and empty state. No merge or release requested.",
    "Build, lint, tests and isolated browser checks with fixture data passed. Signed-in behavior remains unverified. Documentation impact is limited to these user-facing controls.",
    "Source SHA-256 "+sha,"https://github.com/"+repo+"/actions/runs/"+env.GITHUB_RUN_ID].join("\n\n");
  console.log(gh("pr","create","--repo",repo,"--draft","--base","main","--head",branch,"--title","[PBOS queue] "+title,"--body",body));
}
function checkMainAfterCommit(){
  assert.equal(git("rev-parse","HEAD^"),base);
  assert.equal(gh("api","repos/"+repo+"/commits/main","--jq",".sha"),base);
}
