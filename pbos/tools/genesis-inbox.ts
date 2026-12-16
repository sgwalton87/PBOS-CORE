// Export public, eligible functional work to an offline proposal worker. No operator state.
import {readFileSync,writeFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {join, resolve} from "node:path";
import {execFileSync} from "node:child_process";
import {GovernedMissionQueue} from "../production-runtime";
import {GenesisStateRepository} from "../genesis-state";

const root=resolve(process.argv[2]);
const receipt=JSON.parse(readFileSync(join(root,"receipt.json"),"utf8"));
const repo="sgwalton87/playbook-platform";
const statePath=join(root,"genesis-state.json");
if (receipt.mode!=="planning-only" || receipt.repository!==repo ||
    receipt.systemId!=="PLAYBOOK-SYSTEM-001" ||
    createHash("sha256").update(readFileSync(statePath)).digest("hex")!==receipt.stateSha256)
    throw Error("Planning receipt mismatch");
const state=new GenesisStateRepository(statePath);
const queue=new GovernedMissionQueue().reconcile(state.missionQueue(receipt.systemId));
if (state.productionRuns().length || state.sessions().length || queue.some(m=>m.status==="ACTIVE"||m.executionBlocker||m.blockedRunId))
    throw Error("Require independent planning snapshot without active work");
const backlog=process.argv[3]==="--backlog";
const exclude=new Set(process.argv.slice(backlog?4:3));
const tasks=queue.filter(m=>m.status==="ELIGIBLE" && m.completionPolicy?.kind==="FUNCTIONAL_APPLICATION"
    && !exclude.has(m.missionId)).map(m=>({id:m.missionId,title:m.title}));
const cwd=join(root,"repositories",repo.replace("/","--"));
const git=(...args:string[])=>execFileSync("git",args,{cwd,encoding:"utf8",maxBuffer:1024*1024*8}).trim();
if (git("rev-parse","HEAD")!==receipt.revision || git("status","--porcelain") ||
    git("remote","get-url","origin")!=="https://github.com/"+repo+".git") throw Error("Unexpected checkout");
const files=git("ls-tree","-rl","HEAD").split("\n").flatMap(line=>{
    const found=/^100644 blob [a-f0-9]+\s+(\d+)\t((?:app|components)\/[\w/-]+\.tsx)$/.exec(line);
    if (!found || +found[1]<900 || +found[1]>8500) return [];
    const path=found[2];
    if (/auth|login|admin|permission|password|verification|security|payment|demo|founder|billing|\/api\//i.test(path)) return [];
    if (path.startsWith("app/")&&!path.endsWith("/page.tsx")) return [];
    if (!git("show","HEAD:"+path).includes("use client")) return [];
    return [path];
});
if (!queue.length || (!backlog && (!tasks.length || !files.length))) throw Error("No eligible inputs");
// Only pass identities from the reconciled, receipt-bound state. A PR is not completion evidence.
const completed=queue.filter(m=>m.status==="COMPLETE" && m.evidenceIds.length>0 &&
    m.evidenceIds.every(id=>/^[a-f0-9]{40}$/.test(id))).map(m=>m.missionId);
const result={repo,revision:receipt.revision,excluded:[...exclude],tasks,files,...(backlog?{completed}:{})};
writeFileSync(join(root,"inbox.json"),JSON.stringify(result,null,2),{flag:"wx",mode:0o600});
console.log({revision:receipt.revision,tasks:tasks.length,files:files.length});
