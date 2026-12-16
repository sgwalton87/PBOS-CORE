import assert from "node:assert/strict";
import {reservedMission} from "./backlog-scope.mjs";

export function occupied(gh,repo){
  const rows=gh("api","--paginate","repos/"+repo+"/pulls?state=all&per_page=100","--jq",
    '.[]|select(.state=="open" or (.head.repo.full_name=="sgwalton87/playbook-platform" and (.head.ref|startswith("agent/genesis-048-requirement-"))))|[.number,.state,.head.ref]|@tsv');
  const ids=new Set(["048-requirement-sch-05"]), paths=new Set();
  let pending=0;
  for(const line of rows.split("\n").filter(Boolean)){
    const [num,state,ref]=line.split("\t");
    assert(/^\d+$/.test(num)&&ref&&["open","closed"].includes(state),"Invalid PR inventory");
    const id=ref.match(/^agent\/genesis-(048-requirement-[a-z]+-\d+)-[a-f0-9]+$/)?.[1];
    if(id) ids.add(id);
    if(state!=="open") continue;
    if(id) pending++;
    const reserved=reservedMission(ref);
    if(reserved) ids.add(reserved);
    const pull="repos/"+repo+"/pulls/"+num;
    const count=gh("api",pull,"--jq",".changed_files");
    const files=gh("api","--paginate",pull+"/files?per_page=100","--jq",
      '.[]|[.filename,.previous_filename // ""]|@tsv').split("\n").filter(Boolean);
    assert(/^\d+$/.test(count)&&files.length===Number(count),"Incomplete PR file inventory");
    for(const file of files) for(const path of file.split("\t")) if(path) paths.add(path);
  }
  return {ids:[...ids],paths:[...paths],pending};
}
