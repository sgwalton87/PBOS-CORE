// Run only against a trusted local Playbook checkout. No hosted credentials or remote requests.
import { createRequire } from "node:module";
import { resolve, join } from "node:path";
import { mkdirSync, readFileSync } from "node:fs";
import assert from "node:assert/strict";

const [checkout, evidence] = process.argv.slice(2);
assert(checkout && evidence, "Pass the Playbook checkout and an output directory");
const root = resolve(checkout);
const app = createRequire(join(root, "package.json"));
const { chromium } = app("playwright");
const { PGlite } = app("@electric-sql/pglite");
const { buildSync } = app("esbuild");
const file = name => readFileSync(join(root, name), "utf8");
const sql = name => file("supabase/migrations/" + name + ".sql");
const owner = "00000000-0000-0000-0000-000000000001";

const { outputFiles } = buildSync({
  stdin: {
    contents: `import {createRoot} from "react-dom/client";
      import {useState} from "react";
      import Summary from "./components/playbook-record/SummaryReview";
      import Form from "./components/playbook-record/CreateAchievementForm";
      import Saved from "./components/playbook-record/SavedAchievements";
      function App(){
        const [key,refresh]=useState(0);
        return <><Summary owner="${owner}"/><Form profileId="${owner}" onSaved={()=>refresh(key+1)}/><Saved owner="${owner}" key={key}/></>;
      }
      createRoot(document.getElementById("root")).render(<App/>);`,
    resolveDir: root, loader: "tsx",
  },
  define: { "process.env": "{}" },
  bundle: true, write: false, outfile: "app.js", jsx: "automatic",
  loader: { ".module.css": "local-css" },
});
const bundle = ext => outputFiles.find(f => f.path.endsWith(ext)).text;
const html = `<!doctype html><meta charset="utf-8"><title>Record verification</title>
<style>${file("styles/playbook-tokens.css")}
body{margin:0;padding:36px;background:#f8f7f4;font:16px system-ui}
*{box-sizing:border-box}button,textarea{font:inherit}${bundle(".css")}</style>
<main id="root" style="max-width:760px;margin:auto"></main>`;

const db = new PGlite();
async function prepare() {
  await db.exec(`create role anon; create role authenticated; create schema auth; create schema private;
    grant usage on schema auth,private to authenticated;
    create function auth.uid() returns uuid language sql as $$ select '${owner}'::uuid $$;
    create table profiles(id uuid primary key, role text, profile_mode text, onboarding_completed boolean);
    insert into profiles values ('${owner}','scholar',null,true);`);
  await db.exec(sql("20260701_playbook_graph").replace("create extension if not exists pgcrypto;", ""));
  const authority = sql("202608160022_application_workspace_authority_hardening");
  const start = authority.indexOf("create or replace function private.current_user_is_onboarded_learner()");
  assert(start >= 0);
  await db.exec(authority.slice(start, authority.indexOf("$$;", start) + 3));
  await db.exec(sql("20261214080000_record_summary_command"));
  await db.exec(sql("20261214160000_record_claim_profile_retention"));
  const migrations = ["20261021023624_achievement_atomic_command","20261214190000_reviewed_achievement",
    "20261214200000_record_evidence_authority","20261214210000_current_achievement_evidence",
    "20261214220000_revise_achievement"].map(sql).join("\n");
  await db.exec("begin;"+migrations+"\nrollback;");
  assert.equal((await db.query("select to_regclass('private.achievement_command_receipts') as receipt")).rows[0].receipt,null);
  await db.exec("begin;"+migrations+"\ncommit;");
  await db.exec("grant select on playbook_records,achievements to authenticated");
}

async function exercise(browser,width) {
  await db.exec("reset role; delete from playbook_records; set role authenticated");
  const page = await browser.newPage({viewport:{width,height:844},serviceWorkers:"block"});
  page.on("pageerror",error=>console.error(error.message));
  page.setDefaultTimeout(10000);
  const requests=[];
  // Use local HTTP fixtures for identity and list transport. The component,
  // transaction, RLS reads, Blob download and retry use the release code.
  await page.route("**/*",async route=>{
    const req=route.request();
    if(req.url()==="http://localhost/")return route.fulfill({body:html,contentType:"text/html"});
    if(!req.url().startsWith("http://localhost/api/record/"))return route.abort();
    assert.equal(req.headers()["x-record-owner"],owner);
    if(req.url()==="http://localhost/api/record/summary"){
      if(req.method()==="POST"){
        const b=req.postDataJSON();
        await db.query("select public.correct_record_summary($1,$2,$3,$4,$5)",[b.id,b.revision,b.requestId,b.summary,b.consent]);
        return route.fulfill({json:{}});
      }
      const record=(await db.query("select id,summary,updated_at::text revision from playbook_records")).rows[0]??null;
      return route.fulfill({json:{record}});
    }
    if(req.method()==="PATCH"){
      const b=req.postDataJSON();
      const result=await db.query("select public.revise_achievement($1,$2,$3,$4,$5,$6,$7) saved",
        [b.requestId,b.id,b.revision,b.remove,b.title,b.description,b.consent]);
      return route.fulfill({json:result.rows[0]});
    }
    if(req.method()==="POST"){
      const body=req.postDataJSON();
      requests.push(body);
      const result=await db.query("select public.save_reviewed_achievement($1,$2,$3) receipt",
        [body.requestId,JSON.stringify(body.proposed),body.consent]);
      assert.equal(result.rows[0].receipt.created,requests.length===1);
      if(requests.length===1)return route.abort();
      return route.fulfill({json:result.rows[0].receipt});
    }
    const items=(await db.query('select id as "sourceId",title,description,category,updated_at::text as revision,created_at as "savedAt" from achievements')).rows;
    return route.fulfill({json:{version:1,items,next:null}});
  });
  const open=async()=>{
    await page.goto("http://localhost/");
    await page.addScriptTag({content:bundle(".js")});
    await page.getByLabel("Achievement title").waitFor();
  };
  const click=name=>page.getByRole("button",{name,exact:true}).click();
  const fits=async()=>assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await open();
  await page.getByLabel("Achievement title").fill("Community garden");
  await page.getByLabel("Category").selectOption("service");
  await page.getByLabel("Evidence link").fill("https://example.org/private");
  await page.getByLabel("Reflection").fill("Private reflection");
  await click("Review achievement");
  assert.equal(requests.length,0);
  await fits();
  await page.screenshot({path:join(evidence,"review-"+width+".png"),fullPage:true});
  await click("Confirm and save achievement");
  await page.getByRole("alert").waitFor();
  await click("Confirm and save achievement");
  await page.getByText("Achievement saved to the Playbook Record.").waitFor();
  assert.equal(requests.length,2);
  assert.deepEqual(requests[0],requests[1]);
  await page.getByRole("searchbox").waitFor();
  await open();
  await page.getByRole("searchbox").fill("garden");
  await fits();
  const [download]=await Promise.all([page.waitForEvent("download"),page.getByRole("link",{name:/Download 1 achievement/}).click()]);
  const text=readFileSync(await download.path(),"utf8");
  assert.doesNotMatch(text,/private|reflection|example.org/i);
  assert.deepEqual(JSON.parse(text).achievements.map(a=>a.title),["Community garden"]);
  await page.screenshot({path:join(evidence,"saved-"+width+".png"),fullPage:true});
  await click("Suggest wording from an achievement");
  const pick=page.getByLabel("Pick a saved achievement");
  await pick.selectOption({label:"Community garden"});
  await page.getByLabel("Edit suggestion").fill("I planted a garden.");
  await click("Use in draft");await click("Review change");
  assert.deepEqual((await db.query("select summary from playbook_records")).rows,[{summary:null}]);
  await click("Confirm and save");
  await page.getByText("Summary saved.").waitFor();
  await open();
  await page.getByText("I planted a garden.",{exact:true}).first().waitFor();
  assert.deepEqual((await db.query("select summary from playbook_records")).rows,[{summary:"I planted a garden."}]);
  await page.addScriptTag({path:app.resolve("axe-core/axe.min.js")});
  const audit=async()=>assert.deepEqual(await page.evaluate(async()=>(
    await window.axe.run(document.querySelector("[aria-labelledby=saved-title]"))).violations
    .filter(v=>["serious","critical"].includes(v.impact)).map(v=>[v.id,v.nodes.map(n=>n.target)])),[]);
  await click("Edit achievement");await audit();
  await page.getByRole("group",{name:"Community garden"}).getByLabel("Achievement title").fill("School garden");
  await fits();
  await click("Confirm edits");
  await page.getByRole("heading",{name:"School garden"}).waitFor();
  await open();
  await page.getByRole("heading",{name:"School garden"}).waitFor();
  await page.addScriptTag({path:app.resolve("axe-core/axe.min.js")});
  await click("Remove achievement");await audit();
  await fits();
  await page.screenshot({path:join(evidence,"remove-"+width+".png"),fullPage:true});
  await click("Confirm removal");
  await page.getByText("Your first saved achievement will appear here.").waitFor();
  await open();
  await page.getByText("Your first saved achievement will appear here.").waitFor();
  await page.close();
  console.log(width,"passed review, lost response, replay, reload, filtered download privacy, summary confirmation, edits, removal and scoped accessibility checks");
}

mkdirSync(evidence,{recursive:true});
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined});
try{
  await prepare();
  for(const width of [390,1280])await exercise(browser,width);
}finally{
  await browser.close();
  await db.close();
}
