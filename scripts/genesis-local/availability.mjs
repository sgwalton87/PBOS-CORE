import {readFileSync,existsSync,readdirSync,lstatSync} from "node:fs";
import {join} from "node:path";
import assert from "node:assert/strict";
import {replaceOnce} from "./collections.mjs";

// Infer missing stock/seat controls from the fields of an existing API consumer.
// Never extend the query, authorization boundary or mutation path.
export function detect(page,path,api,route){
  if(!page.startsWith('"use client"')&&!page.startsWith("'use client'")) return;
  if(!page.includes("PlaybookGrid")||!page.includes("useState")||/availabilityOnly|hasAvailability|open seats only|affordable only|in stock only/i.test(page+api)) return;
  const get=api.split("export async function GET()")[1]?.split("export async function ")[0];
  if(!get?.includes("await requireUser()")||!get.includes("status: 401"))return;
  for(const [,key,rows] of get.matchAll(/\b([a-z]+): ([a-z]+\.data) \|\| \[\]/g)){
    const type=page.match(new RegExp("\\b"+key+"\\?\\s*:\\s*(\\w+)\\[\\]"))?.[1];
    if(!type||!page.includes("useState<"+type+"[]>"))continue;
    const record=page.match(new RegExp("type "+type+"\\s*=\\s*\\{([^}]+)\\}"))?.[1];
    if(!record) continue;
    const nums=[...record.matchAll(/\b([a-z_]+):\s*number(\s*\|\s*null)?\s*;/g)];
    const capacity=nums.find(m=>m[1]==="capacity");
    const used=nums.find(m=>/^(going|active|enrolled|booked|reserved)_count$/.test(m[1]));
    const stock=["inventory","coin_price"].every(f=>nums.some(m=>m[1]===f))&&get.includes("const balance =");
    if(!(capacity&&used)&&!stock) continue;
    const fields=stock?["inventory","coin_price"]:["capacity",used[1]];
    const list=page.includes("{visible.map(")?"visible":key;
    if(!page.includes("{"+list+".map(")||!fields.every(f=>page.includes("."+f)))continue;
    if(!page.includes("</PlaybookMetrics>")||!page.includes("return <PlaybookPage>")&&!page.includes("return (\n    <PlaybookPage>")) continue;
    const name=path.split("/")[1];
    return {kind:"availability",id:"availability-"+name,name,path,route,key,rows,type,list,fields,stock,nullable:!!capacity?.[2],
      evidence:"Authorized GET returns "+key+" with "+fields.join(", ")+". The screen renders the list without an availability-only view."};
  }
}
export function scan(root){
  const tasks=[];
  for(const entry of readdirSync(join(root,"app"),{withFileTypes:true})){
    if(!entry.isDirectory()||!/^([a-z]+-)*[a-z]+$/.test(entry.name)||/admin|auth|billing|payment|account|profile/.test(entry.name))continue;
    const path="app/"+entry.name+"/page.tsx";
    if(!existsSync(join(root,path))||!lstatSync(join(root,path)).isFile()) continue;
    const page=readFileSync(join(root,path),"utf8");
    for(const [,url] of page.matchAll(/fetch\(["'](\/api\/[a-z/-]+)["']/g)){
      const route="app"+url+"/route.ts";
      if(!existsSync(join(root,route))||!lstatSync(join(root,route)).isFile())continue;
      const task=detect(page,path,readFileSync(join(root,route),"utf8"),route);
      if(task){tasks.push(task);break;}
    }
  }
  return tasks;
}
export async function propose(ask,inbox){
  const t=inbox.task;
  const goal=t.stock?"Return true for in-stock items that cost no more than balance. balance is a number. Use > for inventory and <= for price.":"Return true if there is spare capacity. "+(t.nullable?"A null capacity means unlimited. Use === null.":"Capacity is required.")+" Use < for occupied count.";
  const text={type:"string"};
  return ask("feature",`Implement a backend boolean TypeScript expression for the ${t.name} screen. ${goal} Fields: ${t.fields.map(f=>"row."+f).join(", ")}. Use only those fields, simple comparisons, && or ||. No function, markdown, semicolon, return or comments. Also supply a short plain English checkbox label for showing only matching ${t.key}. For seats avoid claiming eligibility or guaranteed admission. For inventory mention affordability and stock. Use letters and spaces only.`,{predicate:text,label:text},180,93);
}

export function guard(t,result){
  const {label,predicate}=result;
  assert(typeof label==="string" && /^[A-Za-z][a-zA-Z -]{3,65}$/.test(label) && !/guarantee|eligible|reserved|approved/i.test(label));
  assert(typeof predicate==="string" && predicate.length<160);
  const atoms=new Set(t.fields.map(f=>"row."+f).concat(t.stock?["balance","0"]:t.nullable?["null"]:[]));
  const parts=predicate.split(/ (&&|\|\|) /);
  assert.equal(parts.length,t.nullable||t.stock?3:1);
  if(parts.length===3)assert.equal(parts[1],t.stock?"&&":"||");
  for(const part of parts.filter((_,i)=>i%2===0)){
    const [a,op,b,...rest]=part.split(" ");
    assert(!rest.length&&atoms.has(a)&&atoms.has(b)&&["===","<",">","<=",">="].includes(op),"Unexpected model expression");
    if(a==="null"||b==="null")assert.equal(op,"===");
  }
}
export const testPath=t=>"tests/unit/"+t.id+".test.ts";
export function makeChanges(t,page,api,result){
  guard(t,result);
  const {label,predicate}=result;
  const {key,rows,list,type,fields,stock,nullable}=t;
  const original=key+": "+rows+" || []";
  const types=fields.map((f,i)=>f+": number"+(i===0&&nullable?" | null":"")).join("; ");
  const valid=fields.map((field,i)=>{
    const v="row."+field;
    const check="Number.isSafeInteger("+v+") && "+v+" >= 0";
    return !i&&nullable?"("+v+" === null || ("+check+"))":check;
  }).join(" &&\n          ");
  const next=replaceOnce(api,original,`${key}: (${rows} || []).map((row: { ${types} }) => ({
      ...row,
      hasAvailability: ${valid} &&
          (${predicate}),
    }))`);
  assert(next.endsWith(api.slice(api.indexOf("export async function POST"))));
  const typeHead=page.match(new RegExp("type "+type+"\\s*=\\s*\\{"))[0];
  let ui=replaceOnce(page,typeHead,typeHead+"\n  hasAvailability?: boolean;\n");
  const start=stock?"return <PlaybookPage>":"  return (\n    <PlaybookPage>";
  const hook=`
  const [availabilityOnly, setAvailabilityOnly] = useState(false);
  const availableNow = ${list}.filter((entry) => entry.hasAvailability === true);
  const shownEntries = availabilityOnly ? availableNow : ${list};

`;
  ui=replaceOnce(ui,start,hook+start);
  const detail=stock?"Based on your coin balance and current stock. Approval rules still apply.":"Based on current capacity. Availability may change.";
  const toolbar=`
      {(${key}.length > 0 || availabilityOnly) && (
        <section aria-label="Availability" style={{ maxWidth: 1180, margin: "12px auto", padding: 16, background: "#fff", borderRadius: 16, color: "#142440" }}>
          <label style={{ display: "flex", alignItems: "center", gap: 10, fontWeight: 700, cursor: "pointer" }}>
            <input type="checkbox" checked={availabilityOnly} onChange={(e) => setAvailabilityOnly(e.target.checked)} style={{ width: 20, height: 20 }} />
            Only show ${key} ${stock?"that are":"with"} ${label.toLowerCase()}
          </label>
          <p style={{ margin: "8px 0", fontSize: 14 }}>${detail}</p>
          <span role="status">{availabilityOnly && !shownEntries.length ? "No matches in this view. Clear the checkbox to see all results." : shownEntries.length + " of " + ${list}.length + " ${key} shown"}</span>
        </section>
      )}
`;
  const marker=stock?"<PlaybookGrid min={300}>{"+key+".map(":"      {!loading && visible.length === 0 ? (";
  ui=replaceOnce(ui,marker,toolbar+marker);
  ui=replaceOnce(ui,"{"+list+".map(","{shownEntries.map(");
  return {[t.path]:ui,[t.route]:next,[testPath(t)]:contract(t)};
}

function contract(t){
  const cases=t.stock?[[1,5,true],[1,6,false],[0,1,false],[3,1,true],[-1,1,false],[1,-1,false],[null,1,false]]:
    [[3,2,true],[2,2,false],[1,3,false],[0,0,false],[null,2,t.nullable],[-1,0,false],[4,-1,false],[2,null,false]];
  const fixtures=cases.map(([a,b],i)=>({id:String(i),[t.fields[0]]:a,[t.fields[1]]:b}));
  const client=t.stock?`from(table: string) {
      const data = table === "store_products" ? rows : table === "coin_ledger" ? [{ coins: 5, xp: 0 }] : [];
      return { data, error, select() { return this; }, eq() { return this; }, order() { return this; }, limit() { return this; } };
    }`:`rpc: async () => ({ data: rows, error })`;
  return `// @vitest-environment node
import { expect, test, vi } from "vitest";
import { GET } from "@/${t.route.slice(0,-3)}";

const { session } = vi.hoisted(() => ({ session: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ requireUser: session }));

function setup(rows: unknown[], error: { message: string } | null = null) {
  session.mockResolvedValue({ user: { id: "fixture" }, supabase: {
    ${client}
  } });
}

test("signed-out requests do not get availability data", async () => {
  session.mockResolvedValue({ user: null });
  expect((await GET()).status).toBe(401);
});

test("preserves all returned records and marks availability at boundaries", async () => {
  const rows = ${JSON.stringify(fixtures,null,2).replaceAll("\n","\n  ")};
  const expected = ${JSON.stringify(cases.map(c=>c[2]))};
  setup(rows);
  const response = await GET();
  expect(response.status).toBe(200);
  expect((await response.json()).${t.key}).toEqual(rows.map((row, i) => ({ ...row, hasAvailability: expected[i] })));
});

test("empty listings remain empty", async () => {
  setup([]);
  expect((await (await GET()).json()).${t.key}).toEqual([]);
});

test("failed reads do not return partial results", async () => {
  setup([], { message: "fixture failure" });
  const response = await GET();
  expect(response.status).toBe(400);
  expect(await response.json()).not.toHaveProperty("${t.key}");
});
`;
}

export function plan(root,prs,search){
  const pending=prs.filter(p=>p.state==="OPEN");
  const claimed=new Set(pending.flatMap(p=>p.files.map(f=>f.path)));
  const seen=new Set(prs.map(p=>p.headRefName));
  const slots=8-pending.filter(p=>p.headRefName.startsWith("agent/pbos-queue-")).length;
  const result=[];
  for(const t of [...scan(root),...search]){
    if(result.length>=Math.min(4,slots))break;
    const paths=t.route?[t.path,t.route,testPath(t)]:[t.path];
    if(seen.has("agent/pbos-queue-"+t.id)||paths.some(p=>claimed.has(p)))continue;
    if(t.route&&existsSync(join(root,testPath(t))))continue;
    result.push(t);
    paths.forEach(p=>claimed.add(p));
  }
  return result;
}
