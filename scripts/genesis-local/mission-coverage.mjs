// Each feature has one primary assignment. The first-nine notes can also cite shared work.
export function coverage({features,missions,plan,nine}) {
  const byId=new Map(missions.map(m=>[m.id,{...m,changes:[]}]));
  const groups=[new Set(plan.slice(0,9).map(m=>m.id)),new Set(plan.slice(9).map(m=>m.id))];
  const live=[0,0,0],unmapped=[];
  for(const f of features){
    const m=byId.get(f.missionId);
    if(!m){unmapped.push(f);continue;}
    m.changes.push(f);
    if(f.status==="Live")live[groups[0].has(m.id)?0:groups[1].has(m.id)?1:2]++;
  }
  const planned=plan.map(p=>({...byId.get(p.id),...p,detail:nine?.find(r=>r.id===p.code)}));
  const rest=[...byId.values()].filter(m=>!groups.some(g=>g.has(m.id)));
  return {live,planned,rest,unmapped};
}

export function coverageMarkdown(data){
  const {live,planned,rest,unmapped}=coverage(data);
  const clean=s=>String(s||"").replaceAll("|"," / ").replaceAll("\n"," ");
  const link=f=>"["+clean(f.name)+(f.number?" #"+f.number:"")+"]("+(f.number?"https://github.com/sgwalton87/playbook-platform/pull/"+f.number:f.url)+")";
  const table=rows=>["| Mission | Live changes | Open work | What still needs proof |","|---|---|---|---|",...rows.map(m=>{
    const shipped=m.changes.filter(f=>f.status==="Live").map(link);
    const shared=(m.detail?.live??[]).filter(n=>!m.changes.some(f=>f.number===n));
    if(shared.length)shipped.push("Shared work "+shared.map(n=>"[#"+n+"](https://github.com/sgwalton87/playbook-platform/pull/"+n+")").join(", "));
    const pending=m.changes.filter(f=>f.status!=="Live").map(f=>link(f)+" ("+f.status+")");
    const label=m.detail?m.detail.name:(m.order?m.order+" · ":"")+m.name;
    const proof=m.detail?.gap||m.acceptance||m.reason;
    return "| "+clean(label)+" | "+(shipped.join("<br>")||"No tracked release")+" | "+(pending.join("<br>")||"—")+" | "+clean(proof)+" |";
  })];
  return ["# Playbook mission coverage","",data.at+" · [Detailed evidence for missions 1–9](mission-plan/first-nine.md) · [Release tracker](README.md)","",
    "**"+live[0]+" live changes for missions 1–9 · "+live[1]+" for the rest of the plan · "+live[2]+" elsewhere**","",
    "The counts above are changes. "+planned.filter(m=>m.changes.some(f=>f.status==="Live")).length+" of "+planned.length+" planned missions have at least one primary live change. Additional contributions are listed under [missions 1–9](mission-plan/first-nine.md).","",
    "Each change counts once under its primary mission. Shared links show where the same work also helps another mission. One PR can ship several changes. Shared benefits also appear in the detailed evidence. A missing release link means this tracker has no matching release evidence. The final column lists the acceptance requirement where individual checks have yet to be recorded.","",
    "## Current plan · "+planned.length+" missions","",...table(planned),"",
    "## Other work · "+rest.length+" missions","",...table(rest),"",
    ...unmapped.length?["## Needs a mission assignment","",...unmapped.map(f=>"- "+link(f)),""]:[]].join("\n");
}
