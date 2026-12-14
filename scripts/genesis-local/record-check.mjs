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
const record = "00000000-0000-0000-0000-000000000002";
const initial = "I want to explore sports medicine.";
const change = "I want to shadow an athletic trainer this summer.";
const { outputFiles } = buildSync({
  stdin: {
    contents: `import {createRoot} from "react-dom/client";
      import SummaryReview from "./components/playbook-record/SummaryReview";
      createRoot(document.getElementById("root")).render(<SummaryReview owner="${owner}"/>);`,
    resolveDir: root, loader: "tsx",
  },
  bundle: true, write: false, outfile: "app.js", jsx: "automatic",
  loader: { ".module.css": "local-css" },
});
const bundle = ext => outputFiles.find(f => f.path.endsWith(ext)).text;
const html = `<!doctype html><meta charset="utf-8"><title>Record verification</title>
<style>${file("styles/playbook-tokens.css")}
body{margin:0;padding:36px;background:#f8f7f4;font:16px system-ui}
button,textarea{font:inherit}${bundle(".css")}</style>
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
  const verifier = "00000000-0000-0000-0000-000000000003";
  await db.exec(`insert into profiles values ('${verifier}','mentor',null,true);
    insert into playbook_records(id,profile_id) values ('${record}','${owner}');
    insert into achievements(record_id,title) values ('${record}','Local example');
    insert into verifications(achievement_id,status,verified_by,verified_at)
      select id,'verified','${verifier}',now() from achievements;
    delete from profiles where id='${verifier}';`);
  const events = await db.query("select actor,reported_verifier,event_kind from private.record_claim_events order by event_id");
  assert.deepEqual(events.rows, ["reported","withdrawn","reported"].map(event_kind => ({
    actor:owner, reported_verifier:null, event_kind,
  })));
  console.log("Deleted verifier cleared from history and withdrawal. Actor preserved.");
  await db.exec("grant select on playbook_records to authenticated");
}

async function exercise(browser, width) {
  await db.exec(`reset role; delete from playbook_records;
    insert into playbook_records(id,profile_id,summary) values ('${record}','${owner}','${initial}');
    set role authenticated;`);
  const read = async () => (await db.query("select id,summary,updated_at::text revision from playbook_records")).rows[0];
  const page = await browser.newPage({ viewport: { width, height: 840 }, serviceWorkers: "block" });
  page.setDefaultTimeout(6000);
  let writes = 0;
  // Replace HTTP transport, not the write transaction. API validation is tested separately.
  await page.route("**/*", async route => {
    const req = route.request();
    if (req.url() === "http://localhost/") return route.fulfill({contentType:"text/html", body:html});
    if (req.url() !== "http://localhost/api/record/summary") return route.abort();
    assert.equal(req.headers()["x-record-owner"], owner);
    if (req.method() === "POST") {
      const b = req.postDataJSON();
      await db.query("select public.correct_record_summary($1,$2,$3,$4,$5)",
        [b.id, b.revision, b.requestId, b.summary, b.consent]);
      writes++;
      return route.fulfill({json:{}});
    }
    return route.fulfill({json:{record:await read()}});
  });
  const open = async () => {
    await page.goto("http://localhost/");
    await page.addScriptTag({content:bundle(".js")});
    await page.getByLabel("Draft a correction").waitFor();
  };
  const click = text => page.getByText(text, {exact:true}).click();
  await open();
  await page.getByLabel("Draft a correction").fill(change);
  await click("Review change");
  assert.equal(writes, 0);
  assert.equal((await read()).summary, initial);
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.screenshot({path:join(evidence, "record-" + width + ".png"), fullPage:true});
  await click("Confirm and save");
  await page.getByText("Summary saved.").waitFor();
  assert.equal((await read()).summary, change);
  await open();
  assert.equal(await page.getByLabel("Draft a correction").inputValue(), change);
  const [download] = await Promise.all([page.waitForEvent("download"), click("Export saved summary (JSON)")]);
  const exported = JSON.parse(readFileSync(await download.path(), "utf8"));
  assert.deepEqual(exported, {version:1,summary:change,updatedAt:(await read()).revision});
  await click("Remove summary");
  await click("Confirm removal");
  await page.getByText("Summary removed.").waitFor();
  await open();
  assert.equal((await read()).summary, null);
  assert.equal(await page.getByLabel("Draft a correction").inputValue(), "");
  assert.equal(writes, 2);
  await page.close();
  console.log(width, "passed review, confirm, reload, export, remove and reload");
}

mkdirSync(evidence, {recursive:true});
const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH || undefined});
try {
  await prepare();
  for (const width of [375,1280]) await exercise(browser,width);
} finally {
  await browser.close();
  await db.close();
}
