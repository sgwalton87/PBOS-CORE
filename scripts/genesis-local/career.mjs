import {readFileSync,existsSync} from "node:fs";
import {join} from "node:path";
import assert from "node:assert/strict";
const path="app/journey/page.tsx";
const anchor="  return <FirstJourney />;";
export function careerTasks(root){
  const read=p=>existsSync(join(root,p))?readFileSync(join(root,p),"utf8"):"";
  const row=read("docs/INTELLIGENCE/PLAYBOOK_TRACEABILITY_MATRIX.md").split("\n").find(s=>s.startsWith("| CAR-04 |"));
  const src=read(path);
  if(!row||!["Partial","Missing"].includes(row.split("|")[3].trim())||!row.includes("reversible goal revision"))return [];
  if(!read("docs/INTELLIGENCE/CAREER_JOURNEY.md").includes("app/journey/page.tsx"))return [];
  if(!src.startsWith('"use client";')||src.split(anchor).length!==2||/useState|CareerComparison/.test(src))return [];
  return [{id:"career-comparison",kind:"career",path,name:"Compare career paths",requirement:"CAR-04",goal:row.split("|")[2].trim()}];
}
export function propose(ask,{task}){
  const text={type:"string"};
  return ask("feature",task.requirement+" "+task.goal+". Implement a pure TypeScript expression for branching goal history. Keep entries of array history through the current zero based cursor (inclusive), then append the new entry named next. Use only history.slice, cursor, +, digits 0 and 1, .concat(next). Return only the expression as transition. Also write three short English questions for a student comparing career interests. One question about motivation, one about evidence to gather, one about a small first step. Use only letters spaces and a question mark, under 90 characters each. No claims, example answers, salaries or advice.",{transition:text,motivation:text,evidence:text,step:text},185,63);
}
export function implementCareer(t,src,result){
  assert.equal(t.path,path);
  assert.equal(src.split(anchor).length,2);
  assert(typeof result.transition==="string"&&/^history\.slice\(0, *cursor *\+ *1\)\.concat\(next\)$/.test(result.transition));
  const questions=["motivation","evidence","step"].map(k=>{
    const v=result[k];
    assert(typeof v==="string"&&/^[A-Za-z][A-Za-z ,]{6,99}\?$/.test(v)&&!/(password|social security|guarantee)/i.test(v));
    return v;
  });
  assert.equal(new Set(questions).size,3);
  const template=readFileSync(new URL("./career-component.txt",import.meta.url),"utf8");
  return src.replace('"use client";','"use client";\n\nimport { useState } from "react";')
    .replace(anchor,"  return (\n    <>\n      <CareerComparison />\n      <FirstJourney />\n    </>\n  );")+
    template.replace("CAREER_PROMPTS",JSON.stringify(questions)).replace("TRANSITION",result.transition);
}
