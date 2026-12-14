import {refresh} from "./progress.mjs";
import {missions} from "./missions.mjs";
// One operator-started build on a dedicated, disposable Playbook checkout.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {dirname,join,resolve} from "node:path";
import {mkdirSync,readFileSync,writeFileSync,existsSync} from "node:fs";
import {createHash} from "node:crypto";
import {testPath} from "./availability.mjs";
const worker=dirname(fileURLToPath(import.meta.url));
const [app,model,output,flag]=process.argv.slice(2);
assert(app&&model&&output&&(!flag||flag==="--open-drafts"));
assert(!process.env.CI&&!process.env.GITHUB_ACTIONS,"Operator runs only");
const root=resolve(app), out=resolve(output), weights=resolve(model);
const repo="sgwalton87/playbook-platform";
const read=p=>readFileSync(p,"utf8");
const json=p=>JSON.parse(read(p));
const cmd=(bin,args,opts={})=>execFileSync(bin,args,{cwd:root,encoding:"utf8",timeout:120000,maxBuffer:32*1024*1024,...opts})?.trim();
const git=(...args)=>cmd("git",args);
const gh=(...args)=>cmd("gh",args);
const base=git("rev-parse","HEAD");
assert.equal(git("rev-parse","--show-toplevel"),root);
assert.equal(git("status","--porcelain"),"","Use a clean checkout");
assert.equal(git("remote","get-url","origin"),"https://github.com/"+repo+".git");
assert.equal(json(join(root,"vercel.json")).git.deploymentEnabled["agent/pbos-queue-*"],false);
assert(!existsSync(out)&&!out.startsWith(root+"/"));
mkdirSync(out,{mode:0o700});
const report={base,mode:flag?"operator-drafts":"build-only",status:"planning",jobs:[]};
function save(){writeFileSync(join(out,"receipt.json"),JSON.stringify(report,null,2)+"\n")}
const env={PATH:process.env.PATH,HOME:out,CHROME_BIN:process.env.CHROME_BIN||"/usr/bin/chromium",NEXT_TELEMETRY_DISABLED:"1",CI:"true"};
const execute=(script,args,options={})=>cmd(process.execPath,[join(worker,script+".mjs"),...args],{env,stdio:"inherit",timeout:900000,...options});
function plan(source,label){
  const result=join(out,label);
  execute("queue",["plan",source,out],{env:{...process.env,GITHUB_OUTPUT:result}});
  return JSON.parse(read(result).trim().replace(/^ids=/,""));
}
function hash(path){return createHash("sha256").update(readFileSync(join(root,path))).digest("hex")}
function runBatch(){
  const ids=plan(root,"selected").slice(0,2);
  assert(ids.every(id=>/^[a-z][a-z0-9-]+$/.test(id)));
  if(!ids.length){report.status="idle";save();return}
  report.status="generating";save();
  for(const id of ids){
    const dir=join(out,id);
    execute("queue",["init",root,dir,id]);
    execute("propose",[dir,weights,"collection"]);
    const task=json(join(dir,"inbox.json")).task;
    const paths=task.route?[task.path,task.route,testPath(task)]:[task.path];
    assert(paths.every(p=>/^(app|components|tests)\/[A-Za-z0-9./_-]+$/.test(p)&&!p.includes("..")));
    execute("queue",["apply",root,dir,id]);
    const suite=missions.has(task.kind)?task.kind:task.route?"availability":"collection";
    execute(suite+"-browser",[root,id,dir],{env:{...env,NODE_PATH:join(root,"node_modules")}});
    report.jobs.push({id,paths,hashes:paths.map(hash),suite});save();
  }
  report.status="checking";save();
  git("diff","--check");
  for(const step of ["lint","test","build"]){
    console.log("Running",step);
    const log=cmd("npm",["run",step],{env,timeout:1200000});
    writeFileSync(join(out,step+".log"),log);
  }
  for(const {id,paths,hashes} of report.jobs){
    assert.deepEqual(paths.map(hash),hashes);
    execute("queue",["pack",root,join(out,id),id],{env:{...env,GITHUB_OUTPUT:join(out,id,"pack")}});
  }
  report.status="validated";save();
  if(flag){
    const clean=join(out,"base");
    git("worktree","add","--detach",clean,base);
    for(const job of report.jobs){
      const {id,paths,hashes,suite}=job;
      const branch="agent/pbos-queue-"+id;
      assert(plan(clean,"recheck-"+id).includes(id),"Selection changed");
      assert.equal(git("ls-remote","origin","refs/heads/"+branch),"","Existing branch");
      assert.deepEqual(paths.map(hash),hashes);
      const idx=(...args)=>cmd("git",args,{env:{...process.env,GIT_INDEX_FILE:join(out,id,"index")}});
      idx("read-tree",base);
      idx("add","--",...paths);
      assert.equal(idx("diff","--cached","--name-only",base),[...paths].sort().join("\n"));
      const title=missions.get(suite)?.title(id)??((suite==="availability"?"Availability in ":"Search in ")+id.replace(/^availability-/,"").replaceAll("-"," "));
      job.commit=git("commit-tree",idx("write-tree"),"-p",base,"-m","feat: "+title);
      save();
      assert.equal(gh("api","repos/"+repo+"/commits/main","--jq",".sha"),base);
      git("push","--force-with-lease=refs/heads/"+branch+":","origin",job.commit+":refs/heads/"+branch);
      const body=["Operator-started PBOS run on "+base+". Independent review required.",
        missions.get(suite)?.scope??"Review the local filter and empty state. Existing authorization and writes remain unchanged.",
        "Combined batch passed lint, tests, build and isolated browser checks. Signed-in behavior unverified. No production release.",
        ...paths.map((p,i)=>p+" SHA-256 "+hashes[i])].join("\n\n");
      job.url=gh("pr","create","--repo",repo,"--draft","--base","main","--head",branch,"--title","[PBOS] "+title,"--body",body);
      save();console.log(job.url);
    }
    report.status="drafted";save();
  }
}
try{runBatch()}catch(error){report.failedDuring=report.status;report.status="failed";save();throw error}

finally{
  try{
    const progress=process.env.PBOS_PROGRESS_DIR||resolve(worker,"../../docs/operations/playbook-progress");
    const snapshot=refresh(root,progress,report);
    report.progressAt=snapshot.at;
    console.log("Checklist updated",join(progress,"README.md"));
  }catch{
    report.progressError="Checklist refresh failed. Prior snapshot may be stale.";
    console.error(report.progressError);
  }
  save();
}
