// Local phone layout and interaction check. GitHub's isolated Supabase test checks storage and review state.
import {createRequire} from "node:module";
import {resolve,join} from "node:path";
import {mkdirSync,readFileSync} from "node:fs";
import assert from "node:assert/strict";
const [folder,output]=process.argv.slice(2);
const root=resolve(folder);
const app=createRequire(join(root,"package.json"));
const {build}=app("esbuild");
const {chromium}=app("playwright");
const files=await build({
  stdin:{contents:`import {createRoot} from "react-dom/client";
    import Verification from "./components/community/CommunityPartnerVerificationExperience";
    createRoot(document.getElementById("root")).render(<Verification/>);`,resolveDir:root,loader:"tsx"},
  bundle:true,write:false,jsx:"automatic",
  alias:{"@/components/ui":join(root,"components/ui/PlaybookPage.tsx")},
  plugins:[{name:"local-fixture",setup(b){
    b.onResolve({filter:/^@\/(lib\/supabaseClient|components\/experience\/ExperienceModeBanner)$/},args=>({path:args.path,namespace:"fixture"}));
    b.onLoad({filter:/.*/,namespace:"fixture"},()=>({contents:`
      let docs=[];
      export default function Banner(){return null}
      export const supabase={
        auth:{getUser:async()=>({data:{user:{id:"sample"}}})},
        storage:{from:()=>({upload:async name=>{docs.push({name});return {}}})},
        rpc:async()=>({data:docs})
      };`}));
  }}],
});
const html=`<!doctype html><meta charset="utf-8"><title>Sample account</title>
<style>${readFileSync(join(root,"styles/playbook-tokens.css"),"utf8")}
body{font:16px system-ui;margin:0}button,input{font:inherit}*{box-sizing:border-box}</style>
<div style="background:#071a35;color:white;padding:14px;text-align:center">Sample account · Preview only</div><div id="root"></div>`;
mkdirSync(output,{recursive:true});
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined});
try {
  for(const width of [375,390,1280]){
    let submitted=false;
    const page=await browser.newPage({viewport:{width,height:844}});
    page.setDefaultTimeout(4500);
    await page.route("**/*",route=>{
      const request=route.request();
      if(request.url()==="http://localhost/")return route.fulfill({body:html,contentType:"text/html"});
      if(request.url()!=="http://localhost/api/community-partner-verification")return route.abort();
      if(request.method()==="PUT"){
        assert.equal(request.headers()["x-verification-request"],"example");
        submitted=true;
        return route.fulfill({status:202,json:{ok:true}});
      }
      const status=submitted?"pending":"rejected";
      return route.fulfill({json:{onboardingCompleted:true,request:{id:"example",status,service_scope_status:status,
        organization_name:"Sample Community Center",organization_type:"Nonprofit",service_area:"Bay Area",
        official_email:"example@example.org",created_at:"2026-01-01",updated_at:"2026-01-02",
        submitted_at:submitted?"2026-01-03":"2026-01-01",review_notes:submitted?null:"No uploaded evidence found. Approval must remain unavailable; request documents from the applicant."}}});
    });
    await page.goto("http://localhost/");
    await page.addScriptTag({content:files.outputFiles[0].text});
    const input=page.getByLabel("Upload Community Partner verification evidence");
    await input.waitFor();
    const button=page.getByRole("button",{name:"Submit for another review"});
    assert(await button.isDisabled());
    assert.equal(await page.getByText(/request documents from the applicant/).count(),0);
    const upload=page.locator("#organization-documents");
    const box=await upload.boundingBox();
    assert(box && box.x>=0 && box.width+box.x<=width);
    await page.screenshot({path:join(output,"community-"+width+".png"),fullPage:true});
    await input.setInputFiles({name:"invalid.txt",mimeType:"text/plain",buffer:Buffer.from("sample")});
    await page.getByText(/Choose a PDF/).waitFor();
    assert(await button.isDisabled());
    await input.setInputFiles({name:"registration.pdf",mimeType:"application/pdf",buffer:Buffer.from("%PDF-1.4")});
    await page.getByText(/Document uploaded/).waitFor();
    assert(!submitted);
    await button.click();
    await page.getByText(/updated documents are in the review queue/).waitFor();
    assert(submitted);
    console.log(width,"passed empty, invalid, private selection, explicit submit and pending view");
    await page.close();
  }
} finally {await browser.close()}
