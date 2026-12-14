import {createRequire} from "node:module";
import {resolve,join} from "node:path";
import {readFileSync} from "node:fs";
import assert from "node:assert/strict";
const [folder,id,dir]=process.argv.slice(2);
const root=resolve(folder),app=createRequire(join(root,"package.json"));
const {task}=JSON.parse(readFileSync(join(dir,"inbox.json")));
assert.equal(task.id,id);
const bundle=await app("esbuild").build({
  stdin:{resolveDir:root,loader:"tsx",contents:`import {createRoot} from "react-dom/client";
    import Screen from "./${task.path}";
    createRoot(document.getElementById("root")).render(<Screen/>);`},
  define:{"process.env":"{}","process.env.NODE_ENV":JSON.stringify("production")},
  bundle:true,write:false,jsx:"automatic",tsconfig:join(root,"tsconfig.json")
});
const browser=await app("playwright").chromium.launch({executablePath:process.env.CHROME_BIN||"/usr/bin/chromium"});
try{
  for(const width of [390,1100]){
    const page=await browser.newPage({viewport:{width,height:920}});
    page.setDefaultTimeout(5000);
    const errors=[];
    page.on("pageerror",e=>errors.push(e.message));
    await page.route("**/*",r=>{errors.push("Unexpected network request");return r.abort()});
    await page.setContent('<style>body{font:16px system-ui}</style><div id="root"></div>');
    await page.addScriptTag({content:bundle.outputFiles[0].text});
    const region=page.getByRole("region",{name:"Build your résumé"});
    await region.waitFor();
    const draft=region.getByRole("article"),download=region.getByText("Download text draft");
    assert.equal(await draft.textContent(),"");
    assert(await download.isDisabled());
    await region.getByLabel("Full name").fill("Casey Rivera");
    for(const [section,value] of [["Experience","Peer tutor"],["Leadership","Team captain"]]){
      await region.getByText("Edit "+section,{exact:true}).press("Enter");
      await region.getByLabel(section+" details").fill(value);
    }
    await region.getByLabel("Move Leadership up").press("Enter");
    assert.equal(await draft.textContent(),"Casey Rivera\n\nLeadership\nTeam captain\n\nExperience\nPeer tutor");
    const include=region.getByLabel("Include Leadership");
    await include.uncheck();
    assert.equal(await draft.textContent(),"Casey Rivera\n\nExperience\nPeer tutor");
    const file=page.waitForEvent("download");
    await download.click();
    assert.equal(readFileSync(await (await file).path(),"utf8"),await draft.textContent());
    if(id==="edit-res-06"){
      const messages=()=>region.getByRole("status").allTextContents();
      const before=await messages();
      await region.getByLabel("Headline").fill("Class of 2030");
      await region.getByLabel("Leadership details").fill("Led 12 volunteers");
      assert.deepEqual(await messages(),before,"Exclude hidden text and header");
      await include.check();
      const after=await messages();
      const changed=after.filter(t=>!before.includes(t));
      assert(changed.some(t=>/source|verif|evidence|accur|check|support/i.test(t)),JSON.stringify(changed));
      await region.getByLabel("Leadership details").fill("Led volunteers");
      const plain=await messages();
      assert.equal(after.filter(t=>!plain.includes(t)).length,1,"Numeric content must change a single warning");
      await region.getByLabel("Leadership details").fill("Led 12 volunteers");
      assert.deepEqual(await messages(),after);
      const saved=page.waitForEvent("download");
      await download.click();
      const contents=readFileSync(await (await saved).path(),"utf8");
      assert.equal(contents,await draft.textContent());
      assert.match(contents,/Led 12 volunteers/);
      for(const text of after.filter(t=>!plain.includes(t)))assert(!contents.includes(text));
      await region.screenshot({path:join(dir,"review-"+width+".png")});
      await include.uncheck();
      assert.deepEqual(await messages(),before);
      await region.getByLabel("Headline").fill("");
      await region.getByLabel("Leadership details").fill("Team captain");
    }
    await include.check();
    assert.match(await draft.textContent(),/Team captain/);
    assert(await region.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    assert.deepEqual(errors,[]);
    await region.screenshot({path:join(dir,id+"-"+width+".png")});
    await page.close();
    console.log("PASS",id,width);
  }
}finally{await browser.close()}
