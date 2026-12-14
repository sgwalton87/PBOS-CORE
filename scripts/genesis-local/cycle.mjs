import {execFileSync} from "node:child_process";
import {mkdirSync,readFileSync,writeFileSync,existsSync} from "node:fs";
import {resolve,join} from "node:path";
import {createHash} from "node:crypto";
import assert from "node:assert/strict";

const [dir,model,mode]=process.argv.slice(2);
assert(["prepare","draft"].includes(mode));
const root=resolve(dir),weights=resolve(model);
const repo="sgwalton87/playbook-platform", app=join(root,"repositories",repo.replace("/","--"));
const home=join(root,"worker");
const clean={PATH:process.env.PATH,HOME:home,CI:"true",NEXT_TELEMETRY_DISABLED:"1"};
function exec(cmd,args,cwd=process.cwd(),env=process.env){
  return execFileSync(cmd,args,{cwd,env,encoding:"utf8",timeout:1200000,maxBuffer:8*1024*1024}).trim();
}
const gh=(...args)=>exec("gh",args);
const save=(file,data)=>writeFileSync(join(root,file+".json"),JSON.stringify(data,null,2)+"\n",{flag:"wx",mode:0o600});
const read=file=>JSON.parse(readFileSync(join(root,file+".json")));
const tool=(name,...args)=>console.log(exec("node_modules/.bin/tsx",["pbos/tools/genesis-"+name+".ts",root,...args]));
function occupied(){
  const rows=gh("api","--paginate","repos/"+repo+"/pulls?state=all&per_page=100","--jq",'.[]|select(.head.repo.full_name=="sgwalton87/playbook-platform" and (.head.ref|startswith("agent/genesis-048-requirement-")))|[.number,.state,.head.ref]|@tsv');
  const ids=new Set(["048-requirement-sch-05"]), paths=new Set();
  let pending=0;
  for(const line of rows.split("\n").filter(Boolean)){
    const [num,state,ref]=line.split("\t");
    const id=ref.match(/^agent\/genesis-(048-requirement-[a-z]+-\d+)-[a-f0-9]+$/)?.[1];
    if(!id) continue;
    ids.add(id);
    if(state==="open"){
      pending++;
      for(const path of gh("api","repos/"+repo+"/pulls/"+num+"/files","--jq",".[].filename").split("\n")) paths.add(path);
    }
  }
  return {ids:[...ids],paths:[...paths],pending};
}
assert(!existsSync(root),"Use a new exclusive planning directory");
assert.equal(gh("api","repos/"+repo,"--jq",".visibility"),"public");
const base=gh("api","repos/"+repo+"/commits/main","--jq",".sha");
const busy=occupied();
console.log({base,busy});
if(busy.pending>=3){console.log("Three outstanding Genesis drafts. No new work.");process.exit(0);}
tool("cloud-bootstrap",base);
mkdirSync(home,{mode:0o700});
save("occupied",busy);
tool("inbox",...busy.ids);
exec("npm",["ci","--ignore-scripts","--no-audit","--no-fund",...(process.env.PBOS_OFFLINE_CACHE?["--offline","--cache",resolve(process.env.PBOS_OFFLINE_CACHE)]:[])],app,clean);
exec("node",["scripts/pbos/patch-next-eslint-glob.mjs"],app,clean);
const code=exec("git",["rev-parse","HEAD"]);
console.log("Starting offline selection and validation",code);
console.log(exec(process.execPath,["scripts/genesis-local/propose.mjs",root,weights,"backlog"],process.cwd(),clean));
const {attempt,path,id}=read("verified"), n=String(attempt);
assert(!busy.ids.includes(id)&&!busy.paths.includes(path));
tool("local-pr","prepare",n);
const head=exec("git",["rev-parse","HEAD"],app);
const hash=()=>createHash("sha256").update(readFileSync(join(app,path))).digest("hex");
const sha256=hash();
for(const [label,args] of Object.entries({
  units:["test","--","tests/unit/recommenders","tests/unit/compass","tests/unit/support-relationships","tests/unit/intelligence-platform"],
  lint:["run","lint"],build:["run","build"]
})){
  console.log("Checking",label);
  const output=exec("npm",args,app,clean).replace(/\x1b\[[0-9;]*m/g,"");
  writeFileSync(join(root,label+".log"),output);
  console.log(output.split("\n").filter(line=>/passed|problems \(|Compiled successfully|Finished TypeScript/.test(line)).slice(-4));
}
assert.equal(sha256,hash());
const proof="https://github.com/sgwalton87/PBOS-CORE/tree/"+code+"/scripts/genesis-local";
const summary="An optional student self-check appears in `"+path+"`. It does not save selections or complete the broader requirement. Scoped unit tests, lint and production build exited successfully. Isolated Chromium tested labeled checkboxes, keyboard and pointer interactions, and collapse/reopen at 390 and 1100 px with mocked network data. No live accounts were tested. Review content and placement before release.";
save("checks",{commit:head,summary,proof:"[Pinned worker]("+proof+") · Model response SHA-256 `"+read("proposal-"+n).responseSha256+"`"});
save("run",{head,base,code,id,path,sha256,mode});
if(mode==="draft"){
  const latest=occupied();
  assert(latest.pending<3&&!latest.ids.includes(id)&&!latest.paths.includes(path),"Work is already claimed");
  tool("local-pr","publish",n,head);
  const remote=JSON.parse(gh("pr","view",String(read("published").number),"--repo",repo,"--json","headRefOid,isDraft,state,url"));
  assert(remote.isDraft&&remote.state==="OPEN"&&remote.headRefOid===head);
  save("confirmed",remote);
  console.log(remote);
}
