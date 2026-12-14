import assert from "node:assert/strict";
import {readFileSync,existsSync} from "node:fs";
import {join} from "node:path";
const path="app/journey/page.tsx";
const start='  const goalText = current ? "Career exploration draft\\n\\n" + current';
const line='          {current && current.slice(1).map';
export function discover(root){
  const read=file=>existsSync(join(root,file))?readFileSync(join(root,file),"utf8"):"";
  const row=read("docs/INTELLIGENCE/PLAYBOOK_TRACEABILITY_MATRIX.md").split("\n").find(s=>s.startsWith("| CAR-05 |"));
  const src=read(path);
  if(!row||!["Partial","Missing"].includes(row.split("|")[3].trim())||!row.includes("Separate aspiration from verified competency"))return [];
  if(!read("docs/INTELLIGENCE/CAREER_JOURNEY.md").includes(path)||!src.includes('["Career path", "Why it interests me", "Evidence to gather", "First step"]'))return [];
  if(![start,line].every(s=>src.split(s).length===2)||src.includes("evidencePlan"))return [];
  return [{id:"career-aspiration",kind:"aspiration",path,name:"Career goal evidence status",requirement:"CAR-05",goal:row.split("|")[2].trim()}];
}
export function propose(ask,{task}){
  return ask("feature",task.requirement+" "+task.goal+". In a selected career goal the array current holds four strings in order: career name, motivation, evidence to gather, first step. Write the TypeScript boolean expression that checks whether the evidence to gather field contains any non-whitespace characters. Use current, zero based numeric indexing, trim(), length and comparison to zero only. Return just that expression as hasPlan. Write two brief English sentences as planned and missing. The first says evidence gathering is planned. The second asks the student to add an evidence gathering step. Both must include the word evidence. No claims of verification. Use letters and spaces only plus a final period.",{hasPlan:{type:"string"},planned:{type:"string"},missing:{type:"string"}},140,63);
}
export function apply(task,src,r){
  assert.equal(task.path,path);
  for(const anchor of [start,line])assert.equal(src.split(anchor).length,2);
  assert(typeof r.hasPlan==="string"&&/^current\[2\]\.trim\(\)\.length *> *0$/.test(r.hasPlan));
  for(const v of [r.planned,r.missing])assert(typeof v==="string"&&/^[a-zA-Z ]{10,100}\.$/.test(v)&&/\bevidence\b/i.test(v)&&!/verif|credential|earned|certif|password|guarantee/i.test(v));
  assert.notEqual(r.planned,r.missing);
  return src.replace(start,
    '  const evidencePlan = current && ('+r.hasPlan+')\n    ? '+JSON.stringify(r.planned)+'\n    : '+JSON.stringify(r.missing)+';\n'+
    '  const goalNotice = "Career aspiration · No verified skill claimed. " + evidencePlan;\n'+
    '  const goalText = current ? "Career exploration draft\\n" + goalNotice + "\\n\\n" + current')
    .replace(line,'          {current && <p data-career-evidence="draft">{goalNotice}</p>}\n'+line);
}
