// Exchange only literal, bounded markup and provenance between separate jobs.
import {execFileSync} from "node:child_process";
import {resolve,join} from "node:path";
import {existsSync,readFileSync,writeFileSync,appendFileSync} from "node:fs";
import {createHash} from "node:crypto";
import assert from "node:assert/strict";
import {inspect} from "./autonomous.mjs";
import {discoverEligible} from "./backlog.mjs";
import {occupied} from "./claims.mjs";
const [mode,dir]=process.argv.slice(2);
const root=resolve(dir),repo="sgwalton87/playbook-platform",app=join(root,"repositories",repo.replace("/","--"));
const read=f=>JSON.parse(readFileSync(join(root,f+".json")));
const save=(f,data)=>writeFileSync(join(root,f+".json"),JSON.stringify(data),{flag:"wx"});
const cmd=(file,args,cwd=process.cwd())=>execFileSync(file,args,{cwd,encoding:"utf8",timeout:150000}).trim();
const gh=(...args)=>cmd("gh",args);
const tool=(name,...args)=>cmd("node_modules/.bin/tsx",["pbos/tools/genesis-"+name+".ts",root,...args]);
if(mode==="pack"){
  if(!existsSync(join(root,"run.json"))) process.exit(0);
  assert(!existsSync(join(root,"no-work.json")),"Contradictory planning outcome");
  const {id,base,path,sha256,code}=read("run");
  const proposal=read("proposal-"+read("verified").attempt);
  const value=Buffer.from(JSON.stringify({id,base,path,sha256,code,proposal})).toString("base64");
  assert(value.length<16000);
  appendFileSync(process.env.GITHUB_OUTPUT,"payload="+value+"\n");
}else{
  assert(["reconstruct","publish"].includes(mode));
  const {id,base,path,sha256,code,proposal}=JSON.parse(Buffer.from(process.env.PAYLOAD,"base64"));
  assert.equal(code,cmd("git",["rev-parse","HEAD"]));
  assert.equal(base,gh("api","repos/"+repo+"/commits/main","--jq",".sha"));
  assert.equal(gh("api","repos/"+repo,"--jq",".visibility"),"public");
  const busy=occupied(gh,repo);
  assert(!busy.ids.includes(id)&&!busy.paths.includes(path));
  tool("cloud-bootstrap",base);
  tool("inbox","--backlog",...busy.ids);
  const profile=discoverEligible(app,read("inbox"),busy.paths).profiles[id];
  assert(profile&&profile.path===path&&proposal.revision===base);
  const {title,jsx}=proposal.result;
  assert.equal(typeof jsx,"string");
  assert.equal(typeof title,"string");
  assert(/^[A-Za-z0-9 ,!?()–-]{3,100}$/.test(title));
  inspect(jsx,profile);
  const modelSha="509287f78cb4d4cf6b3843734733b914b2c158e43e22a7f4bf5e963800894d3c";
  assert.equal(proposal.modelSha,modelSha);
  const anchor=profile.anchor;
  save("target",profile);
  save("verified",{id,path,attempt:0});
  save("selection",{revision:base,modelSha,model:"Qwen2.5-Coder-7B-Instruct-Q4_K_M",result:{id,path}});
  save("change-0",{revision:base,modelSha,result:{title,edits:[{search:anchor,replacement:jsx+"\n"+anchor}]}});
  tool("local-pr","prepare","0");
  const head=cmd("git",["rev-parse","HEAD"],app);
  assert.equal(createHash("sha256").update(readFileSync(join(app,path))).digest("hex"),sha256);
  console.log("Reconstructed verified component",path,sha256);
  if(mode==="publish"){
    assert(process.env.GITHUB_REPOSITORY===repo&&process.env.GITHUB_REF==="refs/heads/main"&&process.env.GITHUB_EVENT_NAME==="schedule");
    save("checks",{commit:head,summary:"Optional student guidance only. A read-only job passed two isolated Chromium widths, targeted unit tests, lint and production build. No authenticated integration. The wider requirement remains open.",proof:"https://github.com/"+repo+"/actions/runs/"+process.env.GITHUB_RUN_ID});
    console.log(tool("local-pr","publish","0",head));
  }
}
