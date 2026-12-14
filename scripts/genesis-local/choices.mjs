import assert from "node:assert/strict";
import {existsSync,readFileSync,lstatSync} from "node:fs";
import {join} from "node:path";

const surfaces=[
  ["compass","CompassCoreCard","report.recommendations.map(rec => (","rec.id","rec.title","</ul>"],
  ["network-intelligence","NetworkIntelligenceDashboard","recommendations.map((rec) => (","rec.title","rec.title","<PlaybookPill>{rec.priority}</PlaybookPill>"],
  ["role-intelligence","RoleIntelligenceCenter","rec.recommendations.map((item) => (","item","item","<span>{item}</span>"]
];
export function choices(root){
  const matrix=join(root,"docs/INTELLIGENCE/PLAYBOOK_TRACEABILITY_MATRIX.md");
  if(!existsSync(matrix))return [];
  const row=readFileSync(matrix,"utf8").split("\n").find(line=>/^\| ARCH-08 \|/.test(line));
  if(!row||!row.includes("accept, dismiss, defer")||!/^\s*(Missing|Partial)\s*$/i.test(row.split("|")[3]))return [];
  return surfaces.flatMap(([name,file,list,key,label,anchor])=>{
    const path="components/"+name+"/"+file+".tsx", full=join(root,path);
    if(!existsSync(full)||!lstatSync(full).isFile())return [];
    const src=readFileSync(full,"utf8");
    if(!src.startsWith('"use client";')||/RecommendationChoice|\bdismiss\b|\bdefer\b/i.test(src))return [];
    const pos=src.indexOf(list),end=src.indexOf("))}",pos);
    const card=src.slice(pos,end);
    if(pos<0||end<0||!card.includes("key={"+key+"}")||!card.includes(anchor)||src.split(anchor).length!==2)return [];
    return [{id:"choice-"+name,kind:"choice",name,path,label,anchor,requirement:"ARCH-08",goal:row.split("|")[2].trim()}];
  });
}
export function propose(ask,{task}){
  const text={type:"string"};
  return ask("feature",task.requirement+" "+task.goal+". For "+task.name+" implement the local reversible choice portion only. Write a single TypeScript ternary expression called transition using only current, selected, ===, ?, : and null. When current equals selected return null to undo, otherwise return selected. No assignment, parentheses, or punctuation outside the expression. Also supply three short English plain text button labels starting with Accept, Defer, Dismiss respectively. Use just the verb or verb plus recommendation. No remote actions.",{transition:text,accept:text,defer:text,dismiss:text},140,47);
}
export function implementChoice(t,src,r){
  assert.equal(typeof r.transition,"string");
  assert(/^current\s*===\s*selected\s*\?\s*null\s*:\s*selected$/.test(r.transition.trim())||
    /^selected\s*===\s*current\s*\?\s*null\s*:\s*selected$/.test(r.transition.trim()));
  const labels=["Accept","Defer","Dismiss"].map(verb=>{
    const value=r[verb.toLowerCase()];
    assert(typeof value==="string"&&new RegExp("^"+verb+"( recommendation)?$").test(value));
    return value;
  });
  assert.equal(src.split(t.anchor).length,2);
  const indent=src.slice(0,src.indexOf(t.anchor)).split("\n").at(-1).match(/^ */)[0];
  const hook=src.includes('import { useState } from "react";')?src:src.replace('"use client";','"use client";\n\nimport { useState } from "react";');
  const placement=t.name==="role-intelligence"
    ? "<div style={{ minWidth: 0, flex: 1 }}>\n"+indent+"  "+t.anchor+"\n"+indent+"  <RecommendationChoice key={role} title={item} />\n"+indent+"</div>"
    : t.anchor+"\n"+indent+"<RecommendationChoice title={"+t.label+"} />";
  return hook.replace(t.anchor,placement)+ `
function RecommendationChoice({ title }: { title: string }) {
  const [choice, setChoice] = useState<string | null>(null);
  return (
    <div role="group" aria-label={\`Choice for \${title}\`} style={{ marginTop: 12 }}>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {${JSON.stringify(labels)}.map((selected) => (
          <button
            key={selected}
            type="button"
            aria-pressed={choice === selected}
            onClick={() => setChoice((current) => ${r.transition.trim()})}
            style={{
              minHeight: 44, borderRadius: 12, padding: "8px 12px", cursor: "pointer",
              background: choice === selected ? "var(--pb-navy)" : "var(--pb-white)",
              color: choice === selected ? "var(--pb-white)" : "var(--pb-navy)",
              border: "1px solid var(--pb-navy)",
            }}
          >
            {selected}
          </button>
        ))}
      </div>
      <small role="status">{choice ? "Selected: " + choice + ". Press again to undo." : "No choice selected."}</small>
      <small style={{ display: "block" }}>${t.name==="network-intelligence"?"Demo data. ":""}Local only. Leaving this view resets choices.</small>
    </div>
  );
}
`;
}
