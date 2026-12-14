// Mount the changed page using the real GET response and isolated fixture rows.
import {createRequire} from "node:module";
import {join,resolve} from "node:path";
import {readFileSync,writeFileSync} from "node:fs";
import assert from "node:assert/strict";
const [dir,id,out]=process.argv.slice(2);
const root=resolve(dir),app=createRequire(join(root,"package.json"));
const {task}=JSON.parse(readFileSync(join(out,"inbox.json")));
assert(task.kind==="availability" && task.id===id);
const rows=["Orchid","Cobalt"].map((name,i)=>({
  id:String(i),title:name,name,category:"Learning",description:"Student workshop",pillar:"Leadership",
  capacity:5,going_count:i?5:4,active_count:i?5:4,waitlist_count:0,mentor_name:"Taylor Reed",
  interested_count:1,starts_at:"2030-01-01T12:00:00Z",event_type:"workshop",xp_reward:1,coin_reward:1,
  inventory:1,coin_price:i?11:10,active:true
}));
const build=app("esbuild").build;
const route=await build({entryPoints:[join(root,task.route)],tsconfig:join(root,"tsconfig.json"),
  platform:"node",format:"cjs",external:["next/server"],bundle:true,write:false,
  plugins:[{name:"database",setup(b){
    b.onResolve({filter:/supabase\/server$/},()=>({path:"client",namespace:"fixture"}));
    b.onLoad({filter:/.*/,namespace:"fixture"},()=>({contents:`
      export async function requireUser(){
        return {user:{id:"fixture"},supabase:{
          rpc:async()=>({data:globalThis.fixtureRows}),
          from(table){
            const data=table==="store_products"?globalThis.fixtureRows:table==="coin_ledger"?[{coins:10,xp:0}]:[];
            return {data, select(){return this},eq(){return this},order(){return this},limit(){return this}};
          }
        }};
      }`}));
  }}]});
const handler=resolve(out,"route.cjs");
writeFileSync(handler,route.outputFiles[0].text);
const {GET}=createRequire(handler)(handler);
async function responseFor(data){
  globalThis.fixtureRows=data;
  const response=await GET();
  assert.equal(response.status,200);
  return response.json();
}
const payload=await responseFor(rows);
assert.deepEqual(payload[task.key].map(r=>r.hasAvailability),[true,false]);
const none=await responseFor(rows.slice(1));
const bundle=await build({stdin:{resolveDir:root,loader:"tsx",contents:`
  import {createRoot} from "react-dom/client";
  import Screen from "./${task.path}";
  createRoot(document.getElementById("root")).render(<Screen/>);`},
  bundle:true,write:false,jsx:"automatic",tsconfig:join(root,"tsconfig.json"),
  plugins:[{name:"isolated",setup(b){
    b.onResolve({filter:/^next\/(link|image)$|ExperienceModeBanner$/},args=>({path:args.path,namespace:"mock"}));
    b.onLoad({filter:/.*/,namespace:"mock"},()=>({contents:"export default function Stub({children}){return children??null}"}));
  }}]});
const browser=await app("playwright").chromium.launch({executablePath:process.env.CHROME_BIN||"/usr/bin/chromium"});
try{
  for(const width of [390,1100]) for(const data of [payload,none]){
    const page=await browser.newPage({viewport:{width,height:1000}});
    const errors=[];
    page.on("pageerror",e=>errors.push(e.message));
    page.setDefaultTimeout(9000);
    await page.route("**/*",r=>r.abort());
    await page.setContent('<style>body{font-family:system-ui;background:#f1f5f9}</style><div id="root"></div>');
    await page.evaluate(({data,path})=>{
      window.process={env:{}};
      window.fetch=async(url,options)=>{
        if(url!==path||options?.method)throw Error("Unexpected request");
        return Response.json(data);
      };
    },{data,path:task.route.slice(3,-9)});
    await page.addScriptTag({content:bundle.outputFiles[0].text});
    const panel=page.getByRole("region",{name:"Availability"});
    const toggle=panel.getByRole("checkbox");
    const card=name=>page.getByText(name,{exact:true}).first();
    await card("Cobalt").waitFor();
    await toggle.press("Space");
    await card("Cobalt").waitFor({state:"hidden"});
    if(data===payload){
      await card("Orchid").waitFor();
      await panel.getByText("1 of 2",{exact:false}).waitFor();
      await panel.screenshot({path:join(out,id+"-"+width+".png")});
    }else await panel.getByText("No matches",{exact:false}).waitFor();
    await toggle.click();
    await card("Cobalt").waitFor();
    assert(!await toggle.isChecked());
    assert.deepEqual(errors,[]);
    console.log("PASS",id,width,data===payload?"mixed":"none","GET → checkbox → reset");
    await page.close();
  }
}finally{await browser.close()}
