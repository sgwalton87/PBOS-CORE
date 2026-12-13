import {readFileSync} from "node:fs";
import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import assert from "node:assert/strict";

const read = name => JSON.parse(readFileSync(new URL(name,import.meta.url)));
const {head,attempt,sha256} = read("run.json");
const inbox = read("inbox.json");
const selection = read("selection.json");
const change = read("change-"+attempt+".json");
if (attempt >= 2) {
  const source = read("source-"+attempt+".json");
  if (source.derivedFrom !== undefined) {
    const repair = read("repair-"+attempt+".json");
    let previous = read("source-"+source.derivedFrom+".json").result.source;
    for(const edit of repair.result.edits){
      assert.equal(previous.split(edit.search).length,2);
      previous = previous.replace(edit.search,()=>edit.replacement);
    }
    assert.equal(previous,source.result.source);
    assert.equal(repair.responseSha256,source.responseSha256);
  }
  assert.equal(source.responseSha256,change.responseSha256);
  assert.equal(change.result.edits.length,1);
  assert.equal(change.result.edits[0].replacement,source.result.source);
}
const {path,id} = selection.result;
assert.equal(id,read("first-selection.json").result.id);
assert(inbox.tasks.some(task=>task.id===id));
assert(inbox.files.includes(path));
assert.equal(change.modelSha,selection.modelSha);
assert.equal(selection.revision,inbox.revision);
assert.equal(change.revision,inbox.revision);
const git = (...args)=>execFileSync("git",args,{encoding:"utf8"});
assert.equal(git("rev-parse",head+"^").trim(),inbox.revision);
assert.deepEqual(git("diff","--name-only",inbox.revision,head).trim().split("\n"),[path,"vercel.json"].sort());
let expected = git("show",inbox.revision+":"+path);
for (const {search,replacement} of change.result.edits) {
  assert.equal(expected.split(search).length,2);
  expected = expected.replace(search,()=>replacement);
}
assert.equal(expected,git("show",head+":"+path));
assert.equal(createHash("sha256").update(expected).digest("hex"),sha256);
const config = JSON.parse(git("show",inbox.revision+":vercel.json"));
config.git.deploymentEnabled["agent/genesis-"+id+"-"+inbox.revision.slice(0,10)] = false;
assert.deepEqual(config,JSON.parse(git("show",head+":vercel.json")));
console.log("PASS",id,head,path,sha256);
