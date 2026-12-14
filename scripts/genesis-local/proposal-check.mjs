// Render the actual Playbook components against synthetic read fixtures. Reject every write.
import {createRequire} from "node:module";
import {resolve,join} from "node:path";
import {mkdirSync,readFileSync} from "node:fs";
import assert from "node:assert/strict";
const root=resolve(process.argv[2]),dir=resolve(process.argv[3]);
mkdirSync(dir,{recursive:true});
const app=createRequire(join(root,"package.json"));
const {chromium}=app("playwright");
const {outputFiles}=app("esbuild").buildSync({
  stdin:{contents:`import {createRoot} from "react-dom/client";
    import Summary from "./components/playbook-record/SummaryReview";
    import Role from "./components/role-intelligence/RoleIntelligenceCenter";
    import Network from "./components/network-intelligence/NetworkIntelligenceDashboard";
    const View=location.pathname==="/role"?Role:location.pathname==="/network"?Network:Summary;
    createRoot(document.getElementById("root")).render(<View owner="example"/>);`,resolveDir:root,loader:"tsx"},
  define:{"process.env":"{}"},jsx:"automatic",bundle:true,write:false,outfile:"proposal.js",loader:{".module.css":"local-css"},
});
const tokens=readFileSync(join(root,"styles/playbook-tokens.css"),"utf8");
const code=ext=>outputFiles.find(f=>f.path.endsWith(ext)).text;
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined});
try {
  for(const width of [390,1280]){
    const page=await browser.newPage({viewport:{width,height:844},serviceWorkers:"block"});
    const unexpected=[];
    page.setDefaultTimeout(5000);
    page.on("pageerror",e=>unexpected.push(e.message));
    await page.route("**/*",route=>{
      const req=route.request(),url=new URL(req.url());
      if(req.method()!=="GET"||url.origin!=="http://localhost"){unexpected.push(req.method());return route.abort();}
      if(req.isNavigationRequest())return route.fulfill({contentType:"text/html",body:'<!doctype html><style>'+tokens+' *{box-sizing:border-box}body{font:16px system-ui}'+code(".css")+'</style><div id="root"></div>'});
      if(url.pathname==="/api/support-network/summary")return route.fulfill({json:{version:1,active:2,pending:0,helpers:1}});
      if(url.pathname==="/api/record/summary")return route.fulfill({json:{record:{id:"r",summary:"Original",revision:"v"}}});
      if(url.pathname==="/api/record/achievements")return route.fulfill({json:{version:1,items:[{sourceId:"a",title:"Garden"}],next:null}});
      unexpected.push(url.pathname);return route.abort();
    });
    const open=async path=>{await page.goto("http://localhost/"+path);await page.addScriptTag({content:code(".js")});};
    const click=name=>page.getByRole("button",{name,exact:true}).first().click();
    const fits=async()=>assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    const audit=async selector=>{
      await page.addScriptTag({path:app.resolve("axe-core/axe.min.js")});
      const issues=await page.evaluate(async scope=>(await window.axe.run(document.querySelector(scope)))
        .violations.filter(v=>["critical","serious"].includes(v.impact)).map(v=>[v.id,v.nodes.map(n=>n.target)]),selector);
      assert.deepEqual(issues,[]);
    };
    await open("summary");
    await click("Suggest wording from an achievement");
    await page.getByLabel("Pick a saved achievement").selectOption("a");
    await page.getByLabel("Edit suggestion").fill("I started a garden.");
    await audit("[aria-labelledby=summary-title]");
    await click("Decide later");await click("Resume suggestion");await click("Use in draft");
    assert.equal(await page.getByLabel("Draft a correction").inputValue(),"I started a garden.");
    await click("Review change");await fits();
    await page.screenshot({path:join(dir,"proposal-"+width+".png"),fullPage:true});
    await click("Dismiss change");
    assert.equal(await page.getByLabel("Draft a correction").inputValue(),"Original");
    for(const path of ["role","network"]){
      await open(path);await click("Edit");
      await page.getByLabel("Edit suggested action").fill("Ask about tutoring");
      await audit("[role=group]");
      await click("Defer");await click("Accept");
      await page.getByText(/Your wording/).waitFor();
      await page.getByRole("group").first().screenshot({path:join(dir,path+"-"+width+".png")});
      await fits();await click("Accept");await click("Dismiss");
      assert.equal(await page.getByText(/Your wording/).count(),0);
    }
    assert.deepEqual(unexpected,[]);
    console.log(width,"summary, role and network decisions passed with no writes");
    await page.close();
  }
} finally {await browser.close();}
