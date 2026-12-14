import {createRequire} from "node:module";
import {resolve} from "node:path";
import {readFileSync} from "node:fs";
import assert from "node:assert/strict";
const [folder,url]=process.argv.slice(2);
const {chromium}=createRequire(resolve(folder,"package.json"))("playwright");
const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||"/usr/bin/chromium"});
try{
  for(const width of [390,1150]){
    const page=await browser.newPage({viewport:{width,height:840}});
    page.setDefaultTimeout(6000);
    const errors=[];
    page.on("pageerror",e=>errors.push(e.message));
    page.on("request",req=>{if(new URL(req.url()).origin!==new URL(url).origin)errors.push("External request")});
    await page.goto(url);
    const download=page.waitForEvent("download");
    await page.locator("#download").click();
    const file=await download;
    assert.equal(file.suggestedFilename(),"Playbook-preview.html");
    assert(readFileSync(await file.path(),"utf8").includes("window.mount(index)"));
    const ids=["role-intelligence","network-intelligence","albums","recruiting","badges","certificates","community-events","events","mentorship","store"];
    for(const [i,id] of ids.entries()){
      await page.locator("#bar select").selectOption(id);
      await page.waitForFunction(s=>document.querySelector("#hint")?.textContent.includes(s),["Accept","Defer one","Campus","Valley","Service","Leadership","Saturday","availability","circles","balance"][i]);
      const control=page.locator(i<2?'[aria-label^="Choice for"] button':i<7?'input[type=search]':'input[type=checkbox]').first();
      await control.waitFor();
      await page.locator("#jump").click();
      if(i<2){
        await control.click();
        assert.equal(await control.getAttribute("aria-pressed"),"true");
        await control.press("Enter");
        assert.equal(await control.getAttribute("aria-pressed"),"false");
      }else if(i<7){
        await control.fill(["Campus","Valley","Service","Leadership","Saturday"][i-2]);
        await page.getByText(/1 of 2/).first().waitFor();
        await page.getByRole("button",{name:"Clear search"}).click();
        await page.getByText(/2 of 2/).first().waitFor();
      }else{
        const hidden=page.getByText(["Portfolio workshop","Career mentors","Team sweatshirt"][i-7],{exact:true}).first();
        await hidden.waitFor();
        await control.check();
        await hidden.waitFor({state:"hidden"});
        await control.uncheck();
        await hidden.waitFor();
      }
      assert.deepEqual(errors,[]);
      console.log("PASS",width,id);
    }
    if(await page.locator('option[value="resume"]').count()){
      await page.locator("#bar select").selectOption("resume");
      await page.getByText("Edit Experience",{exact:true}).click();
      await page.getByLabel("Experience details").fill("Volunteer tutor");
      const result=page.waitForEvent("download");
      await page.getByRole("button",{name:"Download text draft"}).click();
      assert.equal(readFileSync(await (await result).path(),"utf8"),"Experience\nVolunteer tutor");
      assert.deepEqual(errors,[]);
      console.log("PASS",width,"resume");
    }
    if(await page.locator('option[value="career"]').count()){
      await page.locator("#bar select").selectOption("career");
      await page.getByLabel("Career path 1").fill("Nursing");
      await page.getByLabel("Career path 2").fill("Teaching");
      await page.getByText("Choose option 1",{exact:true}).click();
      await page.getByText("Choose option 2",{exact:true}).click();
      await page.getByText("Undo choice",{exact:true}).click();
      await page.getByText("Current choice: Nursing",{exact:true}).waitFor();
      const result=page.waitForEvent("download");
      await page.getByText("Download goal",{exact:true}).click();
      const text=readFileSync(await (await result).path(),"utf8");
      assert.match(text,/Nursing/);
      assert.doesNotMatch(text,/Teaching/);
      assert.deepEqual(errors,[]);
      console.log("PASS",width,"career");
    }
    await page.close();
  }
}finally{await browser.close()}
