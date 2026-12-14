import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,writeFileSync,mkdirSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {discover} from "./backlog.mjs";
import {occupied} from "./claims.mjs";
import {inspect} from "./autonomous.mjs";

test("new domains require no hard-coded task ID, file or insertion point",()=>{
  const dir=mkdtempSync(join(tmpdir(),"genesis-"));
  mkdirSync(join(dir,"docs/INTELLIGENCE"),{recursive:true});
  mkdirSync(join(dir,"app/journal"),{recursive:true});
  writeFileSync(join(dir,"docs/INTELLIGENCE/PLAYBOOK_TRACEABILITY_MATRIX.md"),"# Table\n## Journal\n| JRN-07 | Privacy | Missing |");
  const path="app/journal/page.tsx";
  writeFileSync(join(dir,path),'export default function Screen(){return <main><h1>Journal</h1>\n<p>Entries</p>\n</main>}');
  const id="048-requirement-jrn-07";
  const inbox={tasks:[{id,title:"Complete JRN-07: Privacy before sharing"}],files:[path]};
  const found=discover(dir,inbox);
  assert.equal(found.profiles[id].anchor,"<p>Entries</p>");
  assert.equal(discover(dir,inbox,[path]).audit[0].reason,"No matching interactive screen");
});
test("claims omit historical tasks and reserve only current files",()=>{
  const gh=(...args)=>args.includes("--paginate")?
    "12\topen\tagent/genesis-048-requirement-abc-01-123abc\n13\tclosed\tagent/genesis-048-requirement-abc-02-456def":"app/screen/page.tsx";
  const busy=occupied(gh,"test/repo");
  assert.equal(busy.pending,1);
  assert(busy.ids.includes("048-requirement-abc-02"));
  assert.deepEqual(busy.paths,["app/screen/page.tsx"]);
});
test("disallow active markup, external links and non-checkbox inputs",()=>{
  for(const snippet of ['<script/>','<p onClick="fn"/>','<a href="https://example.org"/>','<input type="text"/>','{value}']){
    assert.throws(()=>inspect("<details>"+snippet+"</details>",{topics:[]}),/Unexpected tag|attributes|external references|checkbox inputs|literal JSX/);
  }
});
