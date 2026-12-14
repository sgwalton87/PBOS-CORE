import {readFileSync,existsSync} from "node:fs";
import {join} from "node:path";
import assert from "node:assert/strict";
const path="components/opportunity-toolkit/OpportunityToolkitDashboard.tsx";
const marker="      <PlaybookGrid>";
export function resumeTasks(root){
  const read=p=>existsSync(join(root,p))?readFileSync(join(root,p),"utf8"):"";
  const gap=read("docs/INTELLIGENCE/PLAYBOOK_TRACEABILITY_MATRIX.md").split("\n").find(l=>l.startsWith("| RES-04 |"));
  const source=read(path);
  if(!gap||!["Missing","Partial"].includes(gap.split("|")[3].trim())||!gap.includes("selection/order/edit"))return [];
  if(!source.startsWith('"use client";')||source.split(marker).length!==2||!source.includes('eyebrow="Resume Builder"')||/ResumeDraft|useState|<textarea/.test(source))return [];
  return [{kind:"resume",id:"resume-draft",path,name:"Résumé editor",requirement:"RES-04",goal:gap.split("|")[2].trim()}];
}
export function propose(ask,{task}){
  const text={type:"string"};
  return ask("feature",task.requirement+" "+task.goal+". Implement the preview filter predicate as a TypeScript expression. A section has boolean section.included and string section.text. Require included AND nonblank text. Use section.included, && and section.text.trim().length > 0. Return expression only as predicate. Supply one short, practical plain English imperative sentence for each prompt: experience, leadership, projects. Tell students what evidence to describe without making up examples or achievements. Do not use numbers, markdown or special characters. Under 100 characters each.",{predicate:text,experience:text,leadership:text,projects:text},210,59);
}
export function implementResume(task,src,result){
  assert.equal(task.path,path);
  assert.equal(src.split(marker).length,2);
  assert(typeof result.predicate==="string"&&/^section\.included *&& *section\.text\.trim\(\)\.length *> *0$/.test(result.predicate));
  const prompts=["experience","leadership","projects"].map(key=>{
    const s=result[key];
    assert(typeof s==="string"&&/^[A-Za-z][A-Za-z .,'-]{6,115}$/.test(s)&&!/(https|password|social security|guarantee)/i.test(s));
    return s;
  });
  const template=readFileSync(new URL("./resume-component.txt",import.meta.url),"utf8");
  return src.replace('"use client";','"use client";\n\nimport { useState } from "react";')
    .replace(marker,"      <ResumeDraft />\n\n"+marker)
    .replace('label="Resume Readiness"','label="Sample Resume Readiness"')
    .replace('eyebrow="Resume Builder"','eyebrow="Sample Resume"')+
    template.replace("FILTER_EXPRESSION",result.predicate).replace("PROMPT_LIST",JSON.stringify(prompts));
}
