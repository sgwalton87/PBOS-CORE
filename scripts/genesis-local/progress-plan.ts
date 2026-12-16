import {execFileSync} from "node:child_process";
import {PlaybookCanonProductGraphCompiler,PLAYBOOK_CANON_SOURCES} from "../../pbos/application-readiness/playbook-canon-product-graph.js";
import {PlaybookCanonMissionPlanner} from "../../pbos/application-readiness/playbook-canon-mission-planner.js";

const [, ,cwd,sha]=process.argv;
if(!/^[a-f0-9]{40}$/.test(sha)) throw Error("Invalid main revision");
const git=(...args:string[])=>execFileSync("git",args,{cwd,encoding:"utf8",maxBuffer:8388608});
const graph=new PlaybookCanonProductGraphCompiler().compile(sha,git("ls-tree","--name-only","-r",sha).trim().split("\n"),
  PLAYBOOK_CANON_SOURCES.map(path=>({path,content:git("show",sha+":"+path)})));
const items=new PlaybookCanonMissionPlanner().compile(graph);
const complete=new Set(items.filter(t=>t.status==="COMPLETE").map(t=>t.missionId));
console.log(JSON.stringify(items.map(item=>{
  const needs=item.dependencies.filter(dep=>!complete.has(dep));
  return {id:item.missionId,name:item.title,status:complete.has(item.missionId)?"Complete":needs.length?"Blocked":"Eligible",
    reason:needs.length?"Waiting for "+needs.join(", "):item.completionPolicy?.acceptanceCriteria.join(" ")||item.rationale};
})));
