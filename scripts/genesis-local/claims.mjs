export function occupied(gh,repo){
  const rows=gh("api","--paginate","repos/"+repo+"/pulls?state=all&per_page=100","--jq",'.[]|select(.head.repo.full_name=="sgwalton87/playbook-platform" and (.head.ref|startswith("agent/genesis-048-requirement-")))|[.number,.state,.head.ref]|@tsv');
  const ids=new Set(["048-requirement-sch-05"]), paths=new Set();
  let pending=0;
  for(const line of rows.split("\n").filter(Boolean)){
    const [num,state,ref]=line.split("\t");
    const id=ref.match(/^agent\/genesis-(048-requirement-[a-z]+-\d+)-[a-f0-9]+$/)?.[1];
    if(!id) continue;
    ids.add(id);
    if(state==="open"){
      pending++;
      for(const path of gh("api","repos/"+repo+"/pulls/"+num+"/files","--jq",".[].filename").split("\n")) paths.add(path);
    }
  }
  return {ids:[...ids],paths:[...paths],pending};
}
