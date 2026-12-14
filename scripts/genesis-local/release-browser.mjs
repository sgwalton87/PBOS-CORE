import {createRequire} from "node:module";
import {resolve,join} from "node:path";
import {mkdirSync} from "node:fs";
import assert from "node:assert/strict";
const app=createRequire(resolve("package.json"));
const [origin,out]=process.argv.slice(2);
assert.equal(origin,"http://127.0.0.1:4197");
mkdirSync(out,{recursive:true});
const browser=await app("playwright").chromium.launch({executablePath:process.env.CHROME_BIN||"/usr/bin/chromium"});
try{
 for(const width of [390,1280]){
  const page=await browser.newPage({viewport:{width,height:1000}});
  page.setDefaultTimeout(8500);
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  await page.route("**/*",route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin||route.request().method()!=="GET") return route.abort();
    if(url.pathname.startsWith("/api/")) return route.fulfill({json:{opportunities:[],mentors:[]}});
    return route.continue();
  });
  for(const [path,name] of [["scholarships","Checklist Before Searching"],["mentor-connect","Check Mentor Fit"],["intelligence-platform","Scenario Lab Scholarship Estimate"]]){
    const response=await page.goto(origin+"/"+path,{waitUntil:"load"});
    assert.equal(response.status(),200);
    await page.waitForURL(origin+"/login");
    console.log("PASS anonymous login redirect",width,path);
    await page.goto("about:blank");
    const bundle=await app("esbuild").build({
      stdin:{resolveDir:process.cwd(),loader:"tsx",contents:`import {createRoot} from "react-dom/client";
        import Route from "./app/${path}/page.tsx";
        createRoot(document.getElementById("root")).render(<Route/>);`},
      bundle:true,write:false,jsx:"automatic"
    });
    await page.setContent('<style>body{font-family:system-ui}</style><div id="root"></div>');
    await page.evaluate(()=>{window.process={env:{}};window.fetch=async()=>Response.json({opportunities:[],mentors:[]});});
    await page.addScriptTag({content:bundle.outputFiles[0].text});
    const panel=page.locator("details").filter({hasText:name});
    const toggle=panel.locator("summary");
    await toggle.press("Enter");
    if(path==="intelligence-platform"){
      const cards=page.getByRole("article").filter({has:page.getByRole("button",{name:/accept/i})});
      assert.equal(await cards.count(),3);
      const first=cards.first().getByRole("button");
      await first.press("Enter");
      await first.filter({hasText:/undo/i}).waitFor();
      assert.equal(await cards.nth(1).getByRole("button").innerText(),"Accept");
      await cards.first().screenshot({path:join(out,"recommendations-"+width+".png")});
      await first.press("Space");
      await first.filter({hasText:/^Accept$/i}).waitFor();
      const estimates=new Set();
      for(const label of ["Submit FAFSA","Raise Algebra from B to A","Verify Biology Evidence","Complete Internship","Add Mentor"]){
        await page.getByRole("button",{name:label,exact:true}).click();
        await panel.getByText(label,{exact:false}).first().waitFor();
        const estimate=await page.locator("strong").filter({hasText:"estimated scholarship potential"}).innerText();
        assert((await panel.innerText()).includes(estimate));
        estimates.add(estimate);
      }
      assert.equal(estimates.size,5);
    }else{
      const boxes=panel.getByRole("checkbox");
      assert.equal(await boxes.count(),3);
      await boxes.first().press("Space");
      await boxes.nth(1).click();
      await boxes.first().press("Space");
      assert(!await boxes.first().isChecked()&&await boxes.nth(1).isChecked());
    }
    await panel.screenshot({path:join(out,path+"-"+width+".png")});
    await toggle.click();
    assert.equal(await panel.getAttribute("open"),null);
    console.log("PASS isolated route",width,path);
  }
  assert.deepEqual(errors,[]);
  await page.close();
 }
}finally{await browser.close();}
