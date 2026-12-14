import {createRequire} from "node:module";
import {resolve,join} from "node:path";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const [folder,id,dir]=process.argv.slice(2);
const root=resolve(folder),app=createRequire(join(root,"package.json"));
const {task}=JSON.parse(readFileSync(join(dir,"inbox.json")));
assert.equal(task.id,id);
const props=id==="choice-compass"?'courses={[{name:"Algebra", subject:"math", credits:10,completed:true}]}':'';
const bundle=await app("esbuild").build({
  stdin:{resolveDir:root,loader:"tsx",contents:`import {createRoot} from "react-dom/client";
    import Screen from "./${task.path}";
    createRoot(document.getElementById("root")).render(<Screen ${props}/>);`},
  define:{"process.env":"{}","process.env.NODE_ENV":JSON.stringify("production")},bundle:true,write:false,jsx:"automatic",tsconfig:join(root,"tsconfig.json")
});
const browser=await app("playwright").chromium.launch({executablePath:process.env.CHROME_BIN||"/usr/bin/chromium"});
try{
  for(const width of [390,1100]){
    const page=await browser.newPage({viewport:{width,height:920}});
    page.setDefaultTimeout(4500);
    const errors=[];
    page.on("pageerror",e=>errors.push(e.message));
    await page.route("**/*",r=>{errors.push("Unexpected network request");return r.abort()});
    await page.setContent('<div id="root"></div>');
    await page.addStyleTag({content:readFileSync(join(root,"styles/playbook-tokens.css"),"utf8")});
    await page.addScriptTag({content:bundle.outputFiles[0].text});
    const groups=page.getByRole("group",{name:/^Choice for /});
    const first=groups.first();
    const pressed=page.locator('button[aria-pressed="true"]');
    await first.waitFor().catch(err=>{console.error(errors);throw err});
    const pick=async verb=>{
      await first.getByRole("button",{name:new RegExp("^"+verb)}).press("Enter");
      await first.locator('button[aria-pressed="true"]').filter({hasText:verb}).waitFor();
      assert.equal(await pressed.count(),1);
    };
    for(const verb of ["Accept","Defer","Dismiss"])await pick(verb);
    await first.getByRole("button",{name:/^Dismiss/}).press("Space");
    await pressed.waitFor({state:"detached"});
    await pick("Defer");
    if(id==="choice-role-intelligence"){
      await page.getByRole("button",{name:"coach",exact:true}).click();
      await pressed.waitFor({state:"detached"});
      await first.waitFor().catch(err=>{console.error(errors);throw err});
    }
    assert(await first.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    assert.deepEqual(errors,[]);
    await first.screenshot({path:join(dir,id+"-"+width+".png")});
    await page.close();
    console.log("PASS",id,width);
  }
}finally{await browser.close()}
