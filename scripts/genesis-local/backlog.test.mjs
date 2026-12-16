import test from "node:test";
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {existsSync,readFileSync,mkdirSync,mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {dirname,join} from "node:path";
import {fileURLToPath} from "node:url";
import {discover,discoverEligible} from "./backlog.mjs";
import {scopeTasks} from "./backlog-scope.mjs";
import {occupied} from "./claims.mjs";
import {run} from "./autonomous.mjs";

const id=code=>"048-requirement-"+code.toLowerCase();
const task=(code,title)=>({id:id(code),title:"Complete "+code+": "+title});
const consent=task("CSR-05","Explicit proposed-write commands with actor/source/consent/idempotency");
const safety=task("SCH-06","Scam/safety review and outcome tracking");
const mentor=task("MEN-03","Explain fit from goals, expertise, availability, modality, capacity, safety");
const issuer="app/record/issuer/page.tsx";
const finder="app/scholarships/page.tsx";
const mentors="app/mentor/page.tsx";
const checklist='<details><summary>Review these items</summary>'+
  ["Check the date","Read the details","Confirm the name"].map(label=>'<p><label><input type="checkbox" />'+label+'</label></p>').join("")+
  '<p>Checks reset on reload.</p></details>';

function fixture(t){
  const root=mkdtempSync(join(tmpdir(),"genesis-scope-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const cwd=join(root,"repositories/sgwalton87--playbook-platform");
  function write(path,source){
    mkdirSync(dirname(join(cwd,path)),{recursive:true});
    writeFileSync(join(cwd,path),source);
  }
  write("docs/INTELLIGENCE/PLAYBOOK_TRACEABILITY_MATRIX.md",[
    "# Matrix","## Canonical Student Record","| CSR-05 | Explicit proposed-write commands with actor/source/consent/idempotency | Missing |",
    "## Scholarship Intelligence","| SCH-06 | Scam/safety review and outcome tracking | Missing |",
    "## Mentor Intelligence","| MEN-03 | Explain fit from goals, expertise, availability, modality, capacity, safety | Missing |"
  ].join("\n"));
  const screen=(path,title)=>write(path,'export default function Page(){return <main><h1>'+title+'</h1>\n<p>Read the details</p>\n</main>}');
  screen(issuer,"My issuer assignments");
  screen(finder,"Scholarship Finder");
  screen(mentors,"Mentor matches");
  const inbox={tasks:[consent,safety,mentor],files:[issuer,finder,mentors],
    completed:["ARCH-03","SCH-05","CSR-05","MEN-02","MEN-05"].map(id)};
  return {root,cwd,inbox,screen};
}

test("CSR-05 needs ARCH-05 and cannot become an issuer checklist even after prerequisites",t=>{
  const {cwd,inbox}=fixture(t);
  inbox.tasks=[consent];
  inbox.completed=[id("ARCH-03")];
  assert.equal(scopeTasks(inbox).audit[0].reason,"Waiting for ARCH-05");
  inbox.completed.push(id("ARCH-05"));
  assert.deepEqual(scopeTasks(inbox).allowed,[consent]);
  const result=discoverEligible(cwd,inbox,[]);
  assert.deepEqual(result.profiles,{});
  assert.match(result.audit[0].reason,/different implementation/);
});

test("require real screen context and reject protected work even with guidance keywords",t=>{
  const {cwd,inbox,screen}=fixture(t);
  inbox.tasks=[safety];
  assert.equal(discoverEligible(cwd,inbox,[]).profiles[safety.id].path,finder);
  assert.deepEqual(discoverEligible(cwd,inbox,[finder]).profiles,{});
  for(const term of ["permissions","server writes","database","API","persistence","consent","idempotency"]){
    assert.deepEqual(discover(cwd,{...inbox,tasks:[task("SCH-06","Privacy and safety with "+term)]}).profiles,{});
  }
  screen(finder,"My issuer assignments");
  assert.deepEqual(discoverEligible(cwd,inbox,[]).profiles,{});
  screen(finder,"Scholarship Finder");
  const duplicate="app/scholarships/other/page.tsx";
  screen(duplicate,"Scholarship Finder");
  inbox.files.push(duplicate);
  assert.deepEqual(discoverEligible(cwd,inbox,[]).profiles,{});
});

test("missing completion evidence, outside-plan work, prior credit and pending review cannot release work",()=>{
  const tasks=[safety,task("UNK-40","Safety")];
  assert.deepEqual(scopeTasks({tasks}).allowed,[]);
  assert.deepEqual(scopeTasks({tasks:[task("CSR-06","Privacy")],completed:[id("CSR-04"),id("ARCH-09")]}).allowed,[]);
  const completed=["SCH-05","CSR-05"].map(id);
  assert.deepEqual(scopeTasks({tasks,completed,excluded:[safety.id]}).allowed,[]);
  assert.deepEqual(scopeTasks({tasks,completed:[...completed,safety.id]}).allowed,[]);
});

test("hold open queue missions and both names of renamed files, fail on truncation",()=>{
  const gh=(...args)=>{
    if(args.some(a=>a.includes("state=all"))) return "77\topen\tagent/pbos-queue-m25-safety\n78\tclosed\tagent/pbos-queue-m28-fit";
    if(args.includes(".changed_files")) return "1";
    assert(args.includes("--paginate"));
    return finder+"\tapp/old/page.tsx";
  };
  const busy=occupied(gh,"test/repo");
  assert(busy.ids.includes(safety.id));
  assert(!busy.ids.includes(mentor.id));
  assert.deepEqual(busy.paths,[finder,"app/old/page.tsx"]);
  assert.throws(()=>occupied((...a)=>a.includes(".changed_files")?"2":gh(...a),"test/repo"),/Incomplete/);
});

function checkout(t,tasks){
  const {cwd,root,inbox}=fixture(t);
  const git=(...args)=>execFileSync("git",args,{cwd,encoding:"utf8"}).trim();
  git("init","-q");
  git("add",".");
  git("-c","user.name=Fixture","-c","user.email=test@example.invalid","-c","commit.gpgsign=false","-c","core.hooksPath=/dev/null","commit","-qm","fixture");
  inbox.revision=git("rev-parse","HEAD");
  inbox.tasks=tasks;
  return {root,cwd,inbox};
}

function attemptedRun(t,tasks,jsx=checklist){
  const {root,inbox}=checkout(t,tasks);
  const records=new Map([["occupied.json",{paths:[]}]]);
  const save=(name,value)=>{assert(!records.has(name));records.set(name,value);};
  const ask=async(stage,prompt,schema)=>{
    const result=schema.id?{id:schema.id.enum[0],reason:"fixture"}:{title:"Review details",jsx};
    save(stage+".json",{result,prompt});
    return result;
  };
  const attempt=()=>run({root,inbox,save,ask,read:name=>records.get(name),dynamic:true});
  return {root,records,attempt};
}

test("two identical topic misses park the only screen with no verified change or pack output",async t=>{
  const {root,records,attempt}=attemptedRun(t,[safety]);
  await attempt();
  assert(records.has("parked-1.json")&&records.has("no-work.json"));
  for(const file of ["selection.json","proposal-2.json","change-0.json","verified.json","run.json"]) assert(!records.has(file));
  const output=join(root,"output");
  execFileSync(process.execPath,[fileURLToPath(new URL("./hosted.mjs",import.meta.url)),"pack",root],{env:{GITHUB_OUTPUT:output}});
  assert(!existsSync(output));
  writeFileSync(join(root,"run.json"),"{}");
  writeFileSync(join(root,"no-work.json"),JSON.stringify(records.get("no-work.json")));
  assert.throws(()=>execFileSync(process.execPath,[fileURLToPath(new URL("./hosted.mjs",import.meta.url)),"pack",root],
    {env:{GITHUB_OUTPUT:output},stdio:"pipe"}),/Contradictory planning outcome/);
  assert(!existsSync(output));
});

test("retarget uses only the remaining attempt and cannot publish an invalid alternative",async t=>{
  const {records,attempt}=attemptedRun(t,[safety,mentor]);
  await assert.rejects(attempt,/Validation exhausted/);
  assert.equal(records.get("decision-2.json").result.id,mentor.id);
  assert(!records.get("proposal-2.json").prompt.includes("Previous failure"));
  assert.equal(records.get("failure-2.json").path,mentors);
  assert(!records.has("verified.json")&&!records.has("proposal-3.json")&&!records.has("no-work.json"));
});

test("unsafe JSX still fails validation and cannot be reclassified as no work",async t=>{
  const {records,attempt}=attemptedRun(t,[safety,mentor],"<details><script/></details>");
  await assert.rejects(attempt,/Validation exhausted/);
  assert.match(records.get("failure-2.json").feedback,/Unexpected tag/);
  assert(!records.has("parked-1.json")&&!records.has("verified.json")&&!records.has("no-work.json"));
});

test("backlog export distinguishes an empty selection from a bad planning receipt",t=>{
  const {cwd,root,inbox}=checkout(t,[]);
  const repository="sgwalton87/playbook-platform", systemId="PLAYBOOK-SYSTEM-001";
  execFileSync("git",["remote","add","origin","https://github.com/"+repository+".git"],{cwd});
  const missionQueue=["ARCH-03","ARCH-05"].map((code,i)=>({
    systemId,missionId:id(code),status:"COMPLETE",approvalRequired:true,dependencies:[],
    evidenceIds:i?[]:[inbox.revision]
  }));
  const state=JSON.stringify({missionQueue,productionRuns:[],sessions:[]});
  const receipt={mode:"planning-only",systemId,repository,revision:inbox.revision,
    stateSha256:createHash("sha256").update(state).digest("hex")};
  writeFileSync(join(root,"genesis-state.json"),state);
  writeFileSync(join(root,"receipt.json"),JSON.stringify(receipt));
  const exportInbox=(...args)=>execFileSync(process.execPath,["--import","tsx","pbos/tools/genesis-inbox.ts",root,...args],{
    cwd:fileURLToPath(new URL("../../",import.meta.url)),stdio:"pipe"
  });
  assert.throws(()=>exportInbox(),/No eligible inputs/);
  exportInbox("--backlog");
  const result=JSON.parse(readFileSync(join(root,"inbox.json")));
  assert.deepEqual(result.tasks,[]);
  assert.deepEqual(result.completed,[id("ARCH-03")]);
  writeFileSync(join(root,"genesis-state.json"),state+" ");
  assert.throws(()=>exportInbox("--backlog"),/Planning receipt mismatch/);
});
