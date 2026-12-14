import {execFileSync} from "node:child_process";
import {readFileSync,writeFileSync,mkdirSync} from "node:fs";
import {join,resolve} from "node:path";
import {pathToFileURL} from "node:url";
import assert from "node:assert/strict";
import {canonical,compile} from "./mission-plan.mjs";

const normalize=s=>s.normalize("NFD").replace(/\p{M}/gu,"").toLowerCase();
export function discover(root,base,claims){
  const git=(...args)=>execFileSync("git",args,{cwd:root,encoding:"utf8",maxBuffer:16777216});
  const matrix=git("show",base+":docs/INTELLIGENCE/PLAYBOOK_TRACEABILITY_MATRIX.md");
  const plan=compile(canonical(root,base)).filter(t=>t.status==="Eligible");
  const pool=[];
  for(const path of git("ls-tree","-r","--name-only",base,"app","components").split("\n")){
    if(!/^(app|components)\/[a-zA-Z0-9_/-]+\.tsx$/.test(path)||/auth|admin|payment|share|permission|account|settings|login|signup|onboarding|private|profile/i.test(path)||claims.has(path))continue;
    const source=readFileSync(join(root,path),"utf8");
    if(!source.startsWith('"use client"')||!source.includes("useState")||!source.includes(".download =")||!source.includes("text/plain"))continue;
    assert.equal(source,git("show",base+":"+path));
    const offset=source.indexOf(".download =");
    const start=source.lastIndexOf("\nfunction ",offset);
    if(start<0)continue;
    const text=source.slice(start,offset+3600);
    const tokens=normalize(text).split(/[^a-z]+/);
    for(const m of plan){
      const mark=matrix.indexOf("| "+m.code+" |");
      if(mark<0)continue;
      const area=normalize(matrix.slice(0,mark).split("\n## ").at(-1).split("\n")[0]).split(/\s+/)[0];
      if(!tokens.includes(area)||!tokens.some(t=>t.length>=5&&normalize(m.deliverable).includes(t)))continue;
      const name="agent/pbos-queue-edit-"+m.code.toLowerCase();
      if(claims.has(name))continue;
      pool.push({key:String(pool.length+1),code:m.code,mission:m.id,path,name,goal:m.name,first:m.deliverable,acceptance:m.acceptance,source:text});
    }
  }
  return pool;
}
export function inventory(root){
  const gh=(...args)=>execFileSync("gh",["api",...args],{cwd:root,encoding:"utf8",maxBuffer:16777216}).trim();
  const repo="repos/sgwalton87/playbook-platform";
  const base=gh(repo+"/commits/main","--jq",".sha");
  const claims=new Set(gh(repo+"/pulls?state=all&per_page=100","--paginate","--jq",".[].head.ref").split("\n"));
  const query='query($endCursor:String){repository(owner:"sgwalton87",name:"playbook-platform"){pullRequests(first:25,states:OPEN,after:$endCursor){pageInfo{endCursor hasNextPage}nodes{number changedFiles files(first:100){nodes{path}}}}}}';
  const records=gh("graphql","--paginate","-f","query="+query,"--jq",".data.repository.pullRequests.nodes[]|@base64");
  for(const row of records.split("\n").filter(Boolean)){
    const p=JSON.parse(Buffer.from(row,"base64"));
    const paths=p.changedFiles===p.files.nodes.length?p.files.nodes.map(f=>f.path):gh(repo+"/pulls/"+p.number+"/files?per_page=100","--paginate","--jq",".[].filename").split("\n");
    assert.equal(paths.length,p.changedFiles);
    for(const path of paths)claims.add(path);
  }
  return {revision:base,options:discover(root,base,claims)};
}
if(import.meta.url===pathToFileURL(process.argv[1]).href){
  const root=resolve(process.argv[2]),out=resolve(process.argv[3]);
  const inbox=inventory(root);
  mkdirSync(out,{mode:0o700});
  writeFileSync(join(out,"inbox.json"),JSON.stringify(inbox),{flag:"wx"});
  console.log(inbox.options.map(t=>[t.code,t.path]));
}
