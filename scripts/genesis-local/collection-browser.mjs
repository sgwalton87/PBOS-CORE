import {createRequire} from "node:module";
import {resolve,join} from "node:path";
import assert from "node:assert/strict";
import {catalog} from "./collections.mjs";
const [dir,id,out]=process.argv.slice(2);
const root=resolve(dir),app=createRequire(join(root,"package.json"));
const task=catalog.find(t=>t.id===id);
const rows=["Orchid","Cobalt"].map((label,i)=>({
  id:String(i),badge_name:label,source_type:"course",source_id:label,description:null,
  credential_name:label,course_slug:i?"biology":"french",issued_at:"2026-01-01",awarded_at:"2026-01-01",
  title:label,location:i?"Rome":"London",event_type:"panel",category:"story",
  school_name:label,stage:"researching",athletic_program:"Tennis"
}));
const bundle=await app("esbuild").build({
  stdin:{resolveDir:root,loader:"tsx",contents:`import {createRoot} from "react-dom/client";
    import Screen from "./${task.path}";
    createRoot(document.getElementById("root")).render(<Screen/>);`},
  bundle:true,write:false,jsx:"automatic",tsconfig:join(root,"tsconfig.json"),
  plugins:[{name:"isolated",setup(build){
    build.onResolve({filter:/supabaseClient$|^next\/(navigation|link|image)$|ExperienceModeBanner$/},args=>({path:args.path,namespace:"stub"}));
    build.onLoad({filter:/.*/,namespace:"stub"},()=>({contents:`
      const router={replace(){throw Error("Unexpected login")}};
      export const useRouter=()=>router;
      export default function Stub({children}){return children??null}
      export const supabase={auth:{getUser:async()=>({data:{user:{id:"test"}}})},
        from(table){return {select(){return this},eq(){return this},in(){return this},order(){return {data:table==="learning_courses"?[]:window.rows}}}}};
    `}));
  }}]
});
const browser=await app("playwright").chromium.launch({executablePath:process.env.CHROME_BIN||"/usr/bin/chromium"});
try{
  for(const width of [390,1100]){
    const page=await browser.newPage({viewport:{width,height:900}});
    page.setDefaultTimeout(10000);
    const errors=[];
    page.on("pageerror",e=>errors.push(e.message));
    await page.route("**/*",r=>r.abort());
    await page.setContent('<style>body{font-family:system-ui;background:#f1f5f9}</style><div id="root"></div>');
    await page.evaluate(data=>{
      window.rows=data; window.process={env:{}};
      window.fetch=async(url,init)=>{if(init?.method) throw Error("Unexpected write");return Response.json({events:data,albums:data})};
    },rows);
    await page.addScriptTag({content:bundle.outputFiles[0].text});
    const box=page.getByRole("searchbox"),region=page.getByRole("region",{name:"Filter "+task.name});
    const count=region.getByRole("status");
    const card=label=>page.getByText(label,{exact:true}).locator('visible=true');
    await count.getByText("2 of 2",{exact:false}).waitFor();
    await box.fill("  ORchID  ");
    await count.getByText("1 of 2",{exact:false}).waitFor();
    assert(await card("Orchid").count()>0 && await card("Cobalt").count()===0);
    await region.screenshot({path:join(out,id+"-"+width+".png")});
    await box.fill("no-such-record");
    await count.getByText("No matching",{exact:false}).waitFor();
    assert.equal(await card("Orchid").count(),0);
    await region.getByRole("button",{name:"Clear search"}).press("Enter");
    await count.getByText("2 of 2",{exact:false}).waitFor();
    assert(await card("Cobalt").count()>0 && await card("Orchid").count()>0);
    assert.equal(await box.inputValue(),"");
    assert.deepEqual(errors,[]);
    console.log("PASS",id,width,"mixed-case filter, empty results, keyboard reset, restored records");
    await page.close();
  }
}finally{await browser.close()}
