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
    const region=page.getByRole("region",{name:"Compare career paths"});
    assert(!await region.isVisible());
    await page.locator("#career-heading").press("Enter");
    await region.waitFor();
    assert.equal(await region.locator("#career-options option").count(),10);
    const button=name=>region.getByRole("button",{name});
    const choose=i=>button("Add option "+i+" to my goals");
    const status=region.getByRole("status");
    assert(await choose(1).isDisabled());
    await region.getByLabel("Career path 1").fill("Nursing");
    await region.getByLabel("First step 1").fill("Talk to a nurse");
    await region.getByLabel("Career path 2").fill(" nursing ");
    assert(await choose(2).isDisabled());
    await region.getByRole("alert").waitFor();
    await region.getByLabel("Career path 2").fill("Engineering");
    await choose(1).press("Enter");
    await region.getByLabel("First step 1").fill("Visit campus");
    const notice=region.locator("[data-career-evidence]");
    const missing=await notice.textContent();
    assert.match(missing,/No verified skill claimed/);
    await region.getByLabel("Evidence to gather 2").fill("Shadow a professional");
    await choose(2).click();
    assert.notEqual(await notice.textContent(),missing);
    assert.equal(await status.textContent(),"Current choice: Engineering");
    await button("Undo choice").click();
    assert.equal(await status.textContent(),"Current choice: Nursing");
    await region.getByText(/Talk to a nurse/).waitFor();
    await button("Redo choice").click();
    assert.equal(await status.textContent(),"Current choice: Engineering");
    await button("Undo choice").click();
    await choose(1).click();
    assert(await button("Redo choice").isDisabled());
    const file=page.waitForEvent("download");
    await region.getByRole("button",{name:/Download goal/}).click();
    const text=readFileSync(await (await file).path(),"utf8");
    assert.equal(await region.getByLabel("Current goal text").inputValue(),text);
    assert.equal(await region.getByLabel("Goal history").locator("li").count(),2);
    assert(text.includes(missing));
    assert.match(text,/Nursing/);
    assert.match(text,/Visit campus/);
    assert.doesNotMatch(text,/Engineering|Talk to a nurse/);
    await button("Undo choice").click();
    await button("Undo choice").click();
    assert.equal(await region.getByRole("button",{name:/Download goal/}).count(),0);
    await button("Redo choice").click();
    assert(await region.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    assert.deepEqual(errors,[]);
    await region.screenshot({path:join(dir,id+"-"+width+".png")});
    await page.close();
    console.log("PASS",id,width);
  }
}finally{await browser.close()}
