// Supply review feedback to a fresh inference directory. Never overwrite an attempt.
import {readFileSync,writeFileSync,mkdirSync} from "node:fs";
import {join,resolve} from "node:path";
import assert from "node:assert/strict";
const [prior,next,feedback,option]=process.argv.slice(2);
assert(prior&&next&&feedback?.length>10&&feedback.length<1600);
assert(!option||option==="--keep-anchor");
const read=file=>JSON.parse(readFileSync(join(prior,file+".json"),"utf8"));
const inbox=read("inbox"),selection=read("selection");
assert.equal(inbox.revision,selection.revision);
const retry={selection:selection.result,attempt:1+(inbox.retry?.attempt??0),feedback};
assert(retry.attempt<=3,"Stop for manual review after three corrections");
if(option)retry.anchor=inbox.retry?.anchor??read("feature").result.anchor;
mkdirSync(resolve(next),{mode:0o700});
for(const [name,obj] of Object.entries({selection,inbox:{...inbox,retry}}))
  writeFileSync(join(next,name+".json"),JSON.stringify(obj),{flag:"wx",mode:0o600});
