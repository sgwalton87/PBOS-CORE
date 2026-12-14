const fs = require("node:fs");
const crypto = require("node:crypto");
const plan = require("node:path").resolve(process.argv[2]);
const read = name=>JSON.parse(fs.readFileSync(plan+"/"+name+".json","utf8"));
const result = read("retry-20");
if(!result.passed || result.path!=="components/intelligence-platform/RecommendationCenter.tsx") throw Error("No candidate");
const last=result.history.at(-1);
const edit=read("change-"+last.attempt).result.edits[0];
const content=fs.readFileSync(result.path,"utf8").replace(edit.search,()=>edit.replacement);
if(crypto.createHash("sha256").update(content).digest("hex")!==last.sha256) throw Error("Unexpected component");
const plugin={name:"candidate",setup(build){
  build.onLoad({filter:/\/RecommendationCenter\.tsx$/},()=>({contents:content,loader:"tsx"}));
}};
const {createRequire} = require("node:module");
const {resolve} = require("node:path");
const assert = require("node:assert/strict");
const app = createRequire(resolve("package.json"));
const {chromium} = app("playwright");

async function main() {
  const bundle = await app("esbuild").build({
    stdin:{loader:"tsx",resolveDir:process.cwd(),contents:`
      import {createRoot} from "react-dom/client";
      import Component from "./components/intelligence-platform/RecommendationCenter";
      createRoot(document.getElementById("root")).render(<Component/>);
    `},
    plugins:[plugin], jsx:"automatic", bundle:true, write:false
  });
  const browser = await chromium.launch({executablePath:process.env.CHROME_BIN || "/usr/bin/chromium"});
  try {
    for (const width of [390,800]) {
      const page = await browser.newPage({viewport:{width,height:1100}});
      const errors=[];
      page.on("pageerror",e=>errors.push(e.message));
      page.setDefaultTimeout(4000);
      let requests = 0;
      await page.route("**/*", route=>{ requests++; return route.abort(); });
      await page.setContent('<style>body{font-family:system-ui;background:#f8f7f4;margin:16px}</style><div id="root"></div>');
      await page.addScriptTag({content:bundle.outputFiles[0].text});
      const cards=page.getByRole("article");
      await cards.first().waitFor();
      assert.equal(await cards.count(),3);
      const buttons=page.getByRole("button");
      const actions=["Meet with counselor about next course.","Add or verify one evidence item.","Save one opportunity and complete the first step."];
      for (let i=0;i<3;i++) assert((await cards.nth(i).innerText()).includes(actions[i]));
      const expectState=async expected=>{
        await page.waitForFunction(want=>JSON.stringify(Array.from(document.querySelectorAll("button"),b=>/undo/i.test(b.textContent)))===JSON.stringify(want),expected);
        for (let i=0;i<3;i++) assert.match(await buttons.nth(i).textContent(),expected[i]?/undo/i:/^accept$/i);
      };
      await expectState([false,false,false]);
      assert.match(await page.locator("body").innerText(),/reload|refresh/i);
      const capture=async stage=>{
        if (process.env.CAPTURE) await page.locator("section").first().screenshot({path:process.env.CAPTURE+"/"+stage+"-"+width+".png"});
      };
      await capture("before");
      await buttons.first().focus();
      await page.keyboard.press("Enter");
      await expectState([true,false,false]);
      await buttons.nth(1).click();
      await expectState([true,true,false]);
      await buttons.first().focus();
      await page.keyboard.press("Space");
      await expectState([false,true,false]);
      await capture("after");
      await page.reload();
      await page.setContent('<div id="root"></div>');
      await page.addScriptTag({content:bundle.outputFiles[0].text});
      await expectState([false,false,false]);
      console.log("PASS",width,"three action texts, reset notice, Enter accept, independent click, Space undo, reload resets");
      assert.equal(requests,0);
      assert.deepEqual(errors,[]);
      await page.close();
    }
  } finally {await browser.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
