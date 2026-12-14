// Run only after manual inspection of the staged candidate. No publishing credentials.
import {readFileSync,writeFileSync,mkdirSync} from "node:fs";
import {resolve,join,dirname} from "node:path";
import {fileURLToPath} from "node:url";
import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import assert from "node:assert/strict";
import {apply} from "./inspect-edit.mjs";
const root=resolve(process.argv[2]),out=resolve(process.argv[3]),approved=process.argv[4];
const here=dirname(fileURLToPath(import.meta.url));
const env={HOME:out,PATH:process.env.PATH,NEXT_TELEMETRY_DISABLED:"1",CI:"true",CHROME_BIN:"/usr/bin/chromium"};
const run=(cmd,args)=>execFileSync(cmd,args,{cwd:root,env,timeout:1200000,maxBuffer:32000000,encoding:"utf8"});
const read=file=>JSON.parse(readFileSync(join(out,file+".json")));
const {revision,options}=read("inbox"),task=options.find(o=>o.key===read("selection").result.key);
const suite={"RES-06":"resume"}[task.code];
assert(suite,"No interaction test registered");
assert.equal(run("git",["rev-parse","HEAD"]).trim(),revision);
const before=run("git",["show",revision+":"+task.path]);
const candidate=readFileSync(join(out,"candidate.tsx"),"utf8");
assert.equal(candidate,apply(before,task,read("feature").result));
assert.equal(createHash("sha256").update(candidate).digest("hex"),approved);
const file=join(root,task.path);
assert.equal(readFileSync(file,"utf8"),before);
const report={revision,code:task.code,path:task.path,sha256:approved,passed:[]};
const test=join(out,"browser");
mkdirSync(test);
const id=task.name.slice("agent/pbos-queue-".length);
writeFileSync(join(test,"inbox.json"),JSON.stringify({task:{...task,id}}));
writeFileSync(file,candidate);
try{
  run("git",["diff","--check"]);
  for(const stage of ["browser","lint","test","build"]){
    console.log(stage);
    const log=stage==="browser"?run(process.execPath,[join(here,suite+"-browser.mjs"),root,id,test]):run("npm",["run",stage]);
    assert.equal(candidate,readFileSync(file,"utf8"));
    writeFileSync(join(out,stage+".log"),log);
    report.passed.push(stage);
    writeFileSync(join(out,"checks.json"),JSON.stringify(report,null,2));
  }
}finally{
  if(readFileSync(file,"utf8")===candidate)writeFileSync(file,before);
}
