import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {join} from "node:path";

// Only already displayed strings may be searched. No data access changes.
export const catalog = [
  ["badges","badges","badge","badge_name description source_type","earned badges"],
  ["certificates","credentials","credential","credential_name course_slug","earned certificates"],
  ["community-events","events","event","title description location event_type","community events"],
  ["albums","albums","album","title category description","photo albums"],
  ["recruiting","rankedTargets","target","schoolName athleticProgram division coachName","recruiting targets"]
].map(([id,list,item,fields,name])=>({id,list,item,fields:fields.split(" "),name,path:"app/"+id+"/page.tsx"}));

export function discover(root,claimed=[]){
  return catalog.filter(({path,fields,list,item})=>{
    if(claimed.includes(path)) return false;
    const src=readFileSync(join(root,path),"utf8");
    return (src.includes("const ["+list+",") || src.includes("const "+list+" = useMemo(")) && !/type="search"|collectionQuery/.test(src)
      && fields.every(field=>src.includes(item+"."+field))
      && src.includes("{"+list+".map(("+item+") =>");
  });
}
export async function propose(ask,inbox){
  const {name,fields}=inbox.task;
  const text={type:"string"};
  return ask("feature",`Implement a local React search for ${name}. Write a concise search label, short placeholder describing the searchable fields, and the actual TypeScript filter callback expression body. Variables: row (object with optional strings ${fields.join(", ")}), term (trimmed lowercase string). Return a boolean expression only in predicate. Combine all fields with ||. For each use (row.field ?? "").toLowerCase().includes(term) to handle missing values. No return keyword, markdown or semicolon. The UI handles blank queries separately. English plain text in label and placeholder.`,{label:text,placeholder:text,predicate:text},300,67);
}

export function available(root,prs,limit=4){
  const open=prs.filter(p=>p.state==="OPEN");
  const claimed=open.flatMap(p=>p.files.map(f=>f.path));
  const capacity=Math.max(0,8-open.filter(p=>p.headRefName.startsWith("agent/pbos-queue-")).length);
  return discover(root,claimed).filter(t=>!prs.some(p=>p.headRefName==="agent/pbos-queue-"+t.id))
    .slice(0,Math.min(limit,4,capacity));
}

export function replaceOnce(source,needle,replacement){
  assert.equal(source.split(needle).length,2,"Missing or ambiguous anchor "+needle);
  return source.replace(needle,()=>replacement);
}

// Accept a closed expression language. Never evaluate arbitrary model output.
export function validate(task,result){
  const {label,placeholder,predicate}=result;
  for(const s of [label,placeholder]) assert(typeof s==="string"&&/^[A-Za-z][A-Za-z ,.-]{2,78}$/.test(s));
  assert(/^search /i.test(label));
  assert(typeof predicate==="string"&&predicate.length<800);
  const fields=predicate.split(/ *\|\| */).map(clause=>{
    const match=/^\(row\.([A-Za-z_]+) *\?\? *(?:''|"")\)\.toLowerCase\(\)\.includes\(term\)$/.exec(clause);
    assert(match,"Unsafe or unsupported predicate");
    return match[1];
  });
  assert.deepEqual(fields.sort(),[...task.fields].sort());
}

export function implement(task,source,result){
  validate(task,result);
  const {id,list,item,name}=task;
  const {label,placeholder,predicate}=result;
  const anchor="  const ["+(id==="recruiting"?"targets":list)+",";
  const map="{"+list+".map(("+item+") =>";
  const header=({
    badges:"    {loading ? <div style={state}>Loading achievement",
    certificates:"    {loading ? <div style={state}>Loading credential",
    "community-events":"      <PlaybookGrid>\n        "+map,
    albums:"      <section style={albumGrid}>\n        "+map,
    recruiting:"            {rankedTargets.length === 0 ? ("
  })[id];
  const control=`{${list}.length > 0 && (
        <section aria-label="Filter ${name}" style={{ maxWidth: 1180, margin: "16px auto", padding: 16, borderRadius: 16, background: "#fff", color: "#0f172a" }}>
          <label style={{ display: "block", fontWeight: 700 }}>
            ${label}
            <input type="search" value={collectionQuery} onChange={(e) => setCollectionQuery(e.target.value)}
              placeholder="${placeholder}" style={{ display: "block", boxSizing: "border-box", width: "100%", margin: "8px 0", padding: 12, fontSize: 16, borderRadius: 10, border: "1px solid #64748b", color: "#0f172a", background: "#fff" }} />
          </label>
          <span role="status">{visibleEntries.length ? visibleEntries.length + " of " + ${list}.length + " ${name}" : "No matching ${name}. Try another search."}</span>
          {collectionQuery && <button type="button" onClick={() => setCollectionQuery("")} style={{ marginLeft: 12, padding: 10, cursor: "pointer", borderRadius: 8, background: "#17365d", color: "#fff" }}>Clear search</button>}
        </section>
      )}`;
  const state=`  const [collectionQuery, setCollectionQuery] = useState("");
`;
  const logic=`  const term = collectionQuery.trim().toLowerCase();
  const visibleEntries = term ? ${list}.filter((row) =>
    ${predicate.split(/ *\|\| */).join(" ||\n    ")}
  ) : ${list};

`;
  const ret=["badges","certificates"].includes(id)?"  return <PlaybookPage>":"\n  return (\n    <PlaybookPage";
  let out=replaceOnce(source,anchor,state+anchor);
  out=replaceOnce(out,ret,"\n"+logic+ret.trimStart().padStart(ret.trimStart().length+2));
  const prefix=header.slice(0,header.length-header.trimStart().length);
  if(id==="albums"||id==="community-events"){
    return replaceOnce(out,header,prefix+control+"\n"+header.replace(map,"{visibleEntries.map(("+item+") =>"));
  }
  out=replaceOnce(out,header,prefix+control+"\n"+header);
  return replaceOnce(out,map,"{visibleEntries.map(("+item+") =>");
}
