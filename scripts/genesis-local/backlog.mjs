import {scenarioProfile} from "./scenarios.mjs";
import {scopeTasks} from "./backlog-scope.mjs";
import ts from "typescript";
import {readFileSync} from "node:fs";
import {join} from "node:path";

// Find unique standalone heading boundaries without changing an existing expression.
function boundary(source){
  if(/sign in required|useAuth|useSession/i.test(source)||!/export default function \w+\(\)/.test(source)||/<details\b/.test(source)) return;
  const tree=ts.createSourceFile("screen.tsx",source,ts.ScriptTarget.Latest,true);
  let match;
  function visit(n){
    const tag=ts.isJsxElement(n)?n.openingElement:ts.isJsxSelfClosingElement(n)?n:null;
    if(tag && ["PlaybookHero","h1","h2"].includes(tag.tagName.getText()) && !match){
      const parent=n.parent;
      if(ts.isJsxElement(parent)&&["section","main","PlaybookPage"].includes(parent.openingElement.tagName.getText())){
        const line=source.slice(n.end).split("\n").find(x=>x.trim());
        if(line?.trim().startsWith("<")&&source.split(line).length===2) match={anchor:line,heading:n.getText().toLowerCase()};
      }
    }
    ts.forEachChild(n,visit);
  }
  visit(tree);
  return match;
}
// Both preparation and reconstruction start with the same dependency and review filters.
export function discoverEligible(cwd,inbox,excluded){
  const {allowed,audit}=scopeTasks(inbox);
  const result=discover(cwd,{...inbox,tasks:allowed},excluded);
  return {profiles:result.profiles,audit:[...audit,...result.audit]};
}

// A local checklist cannot implement a protected operation, even on a related screen.
const protectedWork=/\b(?:api|backend|server|database|sql|rls|commands?|writes?|writing|mutation\w*|persist\w*|stor(?:e|age|ed)|sav(?:e|ing|ed)|idempoten\w*|retri\w*|retry|consent\w*|permissions?|authori[sz]\w*|access|enforce\w*|revok\w*|revocation|delet\w*|submi\w*|upload\w*|receipts?|issuers?)\b/i;
const guidance=/\b(?:safety|privacy|scams?|advice|self-check|safeguarding)\b/i;

export function discover(cwd,inbox,excluded=[]){
  const matrix=readFileSync(join(cwd,"docs/INTELLIGENCE/PLAYBOOK_TRACEABILITY_MATRIX.md"),"utf8");
  const screens=inbox.files.flatMap(path=>{
    if(excluded.includes(path)||! /^(app|components)\/[\w/-]+\.tsx$/.test(path)) return [];
    const source=readFileSync(join(cwd,path),"utf8");
    const location=boundary(source);
    return location?[{path,...location}]:[];
  });
  const profiles={},audit=[];
  for(const task of inbox.tasks){
    const code=task.id.replace(/^048-requirement-/,"").toUpperCase();
    const rows=matrix.split("\n").filter(line=>line.split("|")[1]?.trim()===code);
    const row=rows.length===1?rows[0]:undefined;
    const section=row?matrix.slice(0,matrix.indexOf(row)).split("\n## ").at(-1).split("\n")[0]:"";
    const terms=section.toLowerCase().match(/[a-z]{5,}/g)?.filter(t=>!["intelligence","journey","canonical","student","architecture","requirements","cross","cutting"].includes(t))??[];
    const title=task.title.split(": ").slice(1).join(": ");
    if(!row || !task.title.startsWith("Complete "+code+": ") || protectedWork.test(title) ||
       protectedWork.test(row.split("|")[2]??"")){
      audit.push({id:task.id,section,reason:"Requires a different implementation capability"});
      continue;
    }
    const scenario=scenarioProfile(title,screens,cwd,readFileSync);
    if(scenario){
      profiles[task.id]=scenario;
      audit.push({id:task.id,section,reason:"candidate",kind:"scenario",path:scenario.path});
      continue;
    }
    const tokens=title.toLowerCase().match(/[a-z]{5,}/g)?.filter(t=>!["existing","through","without","separate","before","after","never","status","review","include","control","explicit","shared","version","complete"].includes(t))??[];
    const candidates=screens.map(s=>{
      const file=s.path.toLowerCase();
      const domain=terms.some(t=>file.includes(t.slice(0,8))&&s.heading.includes(t.slice(0,8)));
      if(!domain || /issuer|admin|reviewer/i.test(file+" "+s.heading)) return {...s,score:0};
      return {...s,score:terms.filter(t=>file.includes(t.slice(0,8))).length*5+
        tokens.filter(t=>file.includes(t.slice(0,7))).length};
    }).filter(s=>s.score>=5).sort((a,b)=>b.score-a.score);
    const best=candidates[0]?.score===candidates[1]?.score?undefined:candidates[0];
    const suitable=guidance.test(title)&&!/\bscenarios?\b/i.test(title);
    const reason=!suitable?"Requires a different implementation capability":!best?"No matching interactive screen":!tokens.length?"No verification terms":"candidate";
    audit.push({id:task.id,section,reason,path:best?.path});
    if(reason==="candidate") profiles[task.id]={path:best.path,anchor:best.anchor,
      context:section+". "+title+". Write concrete first-person student checks before taking action. Never claim the app performs verification or sends data. Use at least one of these terms: "+tokens.join(", ")+".",
      topics:[tokens.map(t=>t.slice(0,6)).join("|")]};
  }
  return {profiles,audit};
}
