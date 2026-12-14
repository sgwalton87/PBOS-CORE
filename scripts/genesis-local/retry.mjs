// Validate untrusted proposals in memory. Never execute, apply or publish them.
import ts from "typescript";
import {readFileSync, writeFileSync, realpathSync, existsSync} from "node:fs";
import {join, resolve} from "node:path";
import {execFileSync, spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {createHash} from "node:crypto";

const [dir,weights,initial,first]=process.argv.slice(2);
const root=realpathSync(dir);
const read=name=>JSON.parse(readFileSync(join(root,name+".json"),"utf8"));
const save=(name,value)=>writeFileSync(join(root,name+".json"),JSON.stringify(value,null,2)+"\n",{flag:"wx",mode:0o600});
const inbox=read("inbox"), selection=read("selection");
const {path,id}=selection.result;
const cwd=join(root,"repositories","sgwalton87--playbook-platform");
const git=(...args)=>execFileSync("git",args,{cwd,encoding:"utf8"});
if(!/^\d+$/.test(initial)||!/^\d+$/.test(first)||+first<=+initial||+first>9999 ||
   !/^(components|app)\/[\w/-]+\.tsx$/.test(path)||!inbox.files.includes(path)||
   !inbox.tasks.some(t=>t.id===id)||selection.revision!==inbox.revision||
   git("rev-parse","HEAD").trim()!==inbox.revision||git("status","--porcelain"))
  throw Error("Unexpected inputs or checkout");
const file=join(cwd,path), original=git("show","HEAD:"+path);
if(realpathSync(file)!==file||readFileSync(file,"utf8")!==original) throw Error("Source drift");
const cfg=ts.readConfigFile(join(cwd,"tsconfig.json"),ts.sys.readFile);
if(cfg.error) throw Error("Cannot read compiler settings");
const {options,errors}=ts.parseJsonConfigFileContent(cfg.config,ts.sys,cwd);
if(errors.length) throw Error("Invalid compiler settings");
function fields(source){
  const items=new Set();
  function visit(node){
    if(ts.isJsxExpression(node)&&!ts.isJsxAttribute(node.parent)&&node.expression&&
       ts.isPropertyAccessExpression(node.expression)) items.add(node.expression.getText(source));
    ts.forEachChild(node,visit);
  }
  visit(source);
  return items;
}
const required=fields(ts.createSourceFile(file,original,ts.ScriptTarget.Latest,true));
function validate(n){
  const record=read("change-"+n), source=read("source-"+n);
  const [edit]=record.result.edits;
  if([source,record].some(r=>r.revision!==inbox.revision||r.modelSha!==selection.modelSha)||
     record.result.edits.length!==1||!edit.search||original.split(edit.search).length!==2||
     edit.replacement!==source.result.source) throw Error("Unmatched proposal");
  const body=original.replace(edit.search,()=>edit.replacement);
  const host=ts.createCompilerHost(options,true), readFile=host.readFile;
  host.readFile=name=>name===file?body:readFile(name);
  const program=ts.createProgram([file],options,host);
  const unit=program.getSourceFile(file);
  if(unit?.text!==body) throw Error("Compiler did not load proposal");
  const hints=[];
  function locate(node){
    if(ts.isJsxOpeningElement(node)) hints.push(node);
    ts.forEachChild(node,locate);
  }
  locate(unit);
  const issues=[...program.getSyntacticDiagnostics(unit),...program.getSemanticDiagnostics(unit)]
    .map(d=>{
      const tag=hints.find(t=>t.getStart()<=d.start && t.end>d.start);
      if(d.code===2304 && tag?.attributes.properties.some(a=>a.name?.getText()==="style" && a.pos<=d.start && a.end>d.start))
        return "Search for the complete opening tag "+JSON.stringify(tag.getText())+" and remove its undefined style attribute. Preserve the element and text.";
      return "TS"+d.code+" "+ts.flattenDiagnosticMessageText(d.messageText," ");
    });
  const anchor=hints.map(t=>"<"+t.tagName.getText()).find(t=>["<button","<select","<input"].includes(t)&&body.split(t).length===2);
  const present=fields(unit);
  for(const field of required) if(!present.has(field))
    issues.push(anchor ? "Search for ONLY the substring "+JSON.stringify(anchor)+" (no closing angle bracket) and prepend a paragraph displaying "+field+". Retain the control." : "Restore visible JSX expression {"+field+"}.");
  if(body===original) issues.push("No feature change");
  return {attempt:n,sha256:createHash("sha256").update(body).digest("hex"),issues};
}
const history=[];
let current=+initial;
for(let i=0;i<=3;i++){
  const result=validate(current);
  console.log(result);
  if(!history.length||history.at(-1).attempt!==current && !history.some(h=>h.attempt===current)) history.push(result);
  if(!result.issues.length||i===3) break;
  const n=+first+i;
  for(const kind of ["feedback","source","change","repair"]) if(existsSync(join(root,kind+"-"+n+".json"))) throw Error("Attempt exists");
  const errors="Make exactly "+result.issues.length+" edits. "+result.issues.slice(0,6).join(" ");
  save("feedback-"+n,{repair:current,errors:errors+(i ? " Previous attempt failed. Copy search strings literally from the source.":"")});
  const run=spawnSync(process.execPath,[fileURLToPath(new URL("propose.mjs",import.meta.url)),root,resolve(weights),String(n)],
    {env:{HOME:process.env.HOME,PATH:process.env.PATH},encoding:"utf8",timeout:360000});
  if(run.status!==0){
    if(!run.stderr?.includes("Error: Invalid repair anchor")) throw Error("Inference failed: "+run.stderr?.slice(-500));
    history.push({attempt:n,issues:["Invalid repair anchor"]});
    continue;
  }
  current=n;
}
const passed=history.at(-1).issues.length===0;
save("retry-"+first,{id,path,revision:inbox.revision,history,passed});
if(!passed) process.exitCode=1;
