import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,mkdirSync,writeFileSync} from "node:fs";
import {join,dirname} from "node:path";
import {tmpdir} from "node:os";
import {resumeTasks,implementResume} from "./resume.mjs";
test("only an open RES-04 row plus a single untouched toolkit permits a draft",()=>{
 const root=mkdtempSync(join(tmpdir(),"resume-"));
 function write(path,text){mkdirSync(dirname(join(root,path)),{recursive:true});writeFileSync(join(root,path),text)}
 const matrix="docs/INTELLIGENCE/PLAYBOOK_TRACEABILITY_MATRIX.md";
 const path="components/opportunity-toolkit/OpportunityToolkitDashboard.tsx";
 const src='"use client";\n      <PlaybookGrid>\n<PlaybookCard eyebrow="Resume Builder">';
 write(path,src);
 assert.deepEqual(resumeTasks(root),[]);
 write(matrix,"| RES-04 | Scholar selection/order/edit | Missing |");
 const [task]=resumeTasks(root);
 assert.equal(task.id,"resume-draft");
 const valid={predicate:"section.included && section.text.trim().length > 0",experience:"Describe your work.",projects:"List your projects.",leadership:"Describe your role."};
 for(const patch of [{predicate:"true"},{predicate:"fetch(url)"},{experience:"<script>"},{projects:"Send your password"}])
   assert.throws(()=>implementResume(task,src,{...valid,...patch}));
 write(path,implementResume(task,src,valid));
 assert.deepEqual(resumeTasks(root),[]);
});
