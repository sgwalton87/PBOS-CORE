import {checkScenario,scenarioPrompt,exerciseScenario} from "./scenarios.mjs";
import {join} from "node:path";
import {createRequire} from "node:module";
import {readFileSync} from "node:fs";
import {execFileSync,spawnSync} from "node:child_process";
import assert from "node:assert/strict";
import {discoverEligible} from "./backlog.mjs";
import ts from "typescript";

// Map eligible requirements to testable UI boundaries. No feature markup is supplied.
const legacyProfiles={
  "048-requirement-sch-06":{
    path:"app/scholarships/page.tsx", anchor:"  <section style={section}>",
    context:"Before searching, help students spot scholarship scams. Include checking the official sponsor independently, avoiding upfront fees and protecting sensitive information. Do not imply a listing is safe.",
    topics:["sponsor|official","fees?|pay|money","personal|sensitive|bank|private"]
  },
  "048-requirement-fin-06":{
    path:"components/intelligence-platform/ScenarioLab.tsx",anchor:"      <div style={buttons}>",
    context:"Help students interpret hypothetical scholarship estimates before running scenarios. Make clear that estimates are educational, not financial advice or guaranteed awards. Include verifying information with the financial aid office.",
    topics:["advice","guarantee|guaranteed","aid office","estimate|hypothetical"]
  }
};
export function inspect(code,profile){
  assert(!/javascript:|www\.|https?:|\b[A-Za-z0-9-]+\.(com|net|org|io)\b/i.test(code),"No external references");
  const scenario=profile.kind==="scenario";
  const literal=scenario?code.replaceAll("{scenario.title}","").replaceAll("{impact.scholarshipImpact}",""):code;
  assert(code.length<2400 && !/[{}&\\\x60]|https?:|@/i.test(literal),"Use short literal JSX without expressions, entities or links");
  const tree=ts.createSourceFile("view.tsx",code,ts.ScriptTarget.Latest,true);
  assert(!tree.parseDiagnostics.length && tree.statements.length===1,"Provide exactly one valid JSX element");
  const node=tree.statements[0].expression;
  assert(node && ts.isJsxElement(node)&&node.openingElement.tagName.getText()==="details","Root must be details");
  function walk(n){
    if(ts.isJsxText(n)) return;
    if(scenario && ts.isJsxExpression(n)){
      assert(["{scenario.title}","{impact.scholarshipImpact}"].includes(n.getText()),"Invalid expression");
      return;
    }
    assert(ts.isJsxElement(n)||ts.isJsxSelfClosingElement(n),"Use literal elements only");
    const tag=n.openingElement??n;
    const name=tag.tagName.getText();
    assert(["details","summary","p","ul","li","label","input","strong","small","div","span","fieldset","legend","br"].includes(name),"Unexpected tag "+name);
    if(scenario) assert(["details","summary","strong","p"].includes(name),"Use disclosure elements only");
    if(name==="input") assert(/^<input\s+type=["']checkbox["']\s*\/>$/.test(tag.getText()),"Only self-closing checkbox inputs allowed");
    else assert(!tag.attributes.properties.length,"No attributes except checkbox type");
    n.children?.forEach(walk);
  }
  walk(node);
  if(scenario) return checkScenario(code);
  assert((code.match(/<input\s/g)??[]).length>=3,"Missing inputs. Each label MUST contain a native checkbox input element, not just text.");
  assert(/reload|refresh/i.test(code),"Mention selection reset on reload.");
  for(const term of profile.topics) assert(new RegExp(term,"i").test(code),"Missing topic "+term);
}
async function verify(cwd,root,profile,content,n){
  const lint=spawnSync(join(cwd,"node_modules/.bin/eslint"),["--stdin","--stdin-filename",profile.path,"--format","json"],{cwd,input:content,encoding:"utf8",timeout:60000});
  if(lint.status!==0){
    const message=JSON.parse(lint.stdout)[0].messages.find(m=>m.severity===2);
    throw Error("ESLint "+message.ruleId+" "+message.message+" Avoid punctuation needing escaping. Rephrase using first-person language.");
  }
  const app=createRequire(join(cwd,"package.json"));
  const bundle=await app("esbuild").build({
    stdin:{resolveDir:cwd,loader:"tsx",contents:`import {createRoot} from "react-dom/client";
      import Screen from "./${profile.path}";
      createRoot(document.getElementById("root")).render(<Screen/>);`},
    plugins:[{name:"candidate",setup(build){
      build.onLoad({filter:/\.tsx$/},a=>a.path===join(cwd,profile.path)?{contents:content,loader:"tsx"}:undefined);
    }}],bundle:true,write:false,jsx:"automatic"
  });
  const browser=await app("playwright").chromium.launch({executablePath:process.env.CHROME_BIN||"/usr/bin/chromium"});
  try{
    for(const width of [390,1100]){
      const page=await browser.newPage({viewport:{width,height:1000}});
      const errors=[];
      page.on("pageerror",e=>errors.push(e.message));
      page.setDefaultTimeout(3500);
      await page.route("**/*",route=>route.abort());
      await page.setContent('<div id="root"></div>');
      await page.evaluate(()=>{window.process={env:{}};window.fetch=async()=>Response.json({opportunities:[]});});
      await page.addScriptTag({content:bundle.outputFiles[0].text});
      const details=page.locator("details").first(),summary=details.locator("summary");
      await summary.waitFor();
      assert((await summary.innerText()).trim().length>5,"Use a descriptive summary");
      if(profile.kind==="scenario"){
        await exerciseScenario(page,details,summary,root,n,width);
        assert.deepEqual(errors,[]);
        await page.close();
        continue;
      }
      const boxes=details.getByRole("checkbox",{includeHidden:true});
      assert(await boxes.count()>=3,"Include at least three checkboxes");
      assert(!await boxes.first().isVisible(),"Checklist must start collapsed");
      await summary.press("Enter");
      await boxes.first().waitFor();
      const names=await boxes.evaluateAll(nodes=>nodes.map(x=>x.labels[0]?.innerText.trim()));
      assert(names.every(x=>x?.length>6)&&new Set(names).size===names.length,"Wrap each checkbox in its own descriptive label");
      await boxes.first().press("Space");
      await boxes.nth(1).click();
      await boxes.first().press("Space");
      assert(!await boxes.first().isChecked()&&await boxes.nth(1).isChecked(),"Independent toggles failed");
      await summary.click();
      assert(!await boxes.first().isVisible());
      await summary.press("Enter");
      assert(await boxes.nth(1).isChecked());
      assert.deepEqual(errors,[]);
      await details.screenshot({path:join(root,"check-"+n+"-"+width+".png")});
      await page.close();
    }
  }finally{await browser.close();}
}
export async function run({ask,root,inbox,save,read,dynamic=false}){
  const cwd=join(root,"repositories","sgwalton87--playbook-platform");
  const git=(...args)=>execFileSync("git",args,{cwd,encoding:"utf8"}).trim();
  assert(git("rev-parse","HEAD")===inbox.revision&&!git("status","--porcelain"));
  const {profiles,audit}=dynamic?discoverEligible(cwd,inbox,read("occupied.json").paths):{profiles:legacyProfiles};
  if(dynamic) save("coverage.json",audit);
  const compatible=inbox.tasks.filter(t=>profiles[t.id]&&inbox.files.includes(profiles[t.id].path));
  assert(compatible.length>=(dynamic?1:2),"No supported unclaimed work");
  const text={type:"string"};
  const history=[];
  let choices=compatible, pick, decision, feedback="";
  for(let n=0;n<3;n++){
    if(!pick){
      const contextual=choices.filter(t=>profiles[t.id].kind==="scenario");
      const options=contextual.length?contextual:choices;
      decision=n?"decision-"+n:"decision";
      pick=await ask(decision,"Choose the most useful student safety improvement to implement as a native interactive self-check. Return its id and a concise reason.\n"+options.map(t=>t.id+" "+t.title+" "+profiles[t.id].context).join("\n"),{id:{enum:options.map(t=>t.id)},reason:text},180,76+n);
      assert(options.some(t=>t.id===pick.id),"Unexpected selection");
    }
    const profile=profiles[pick.id];
    const {path,anchor}=profile;
    const original=readFileSync(join(cwd,path),"utf8");
    assert(original.split(anchor).length===2);
    const prompt=profile.kind==="scenario"?scenarioPrompt(profile,feedback):`Write an interactive checklist with three real checkbox inputs and a reload notice in JSX for ${path}. ${profile.context}
Insertion immediately before: ${anchor}
Use a closed-by-default native details panel with a clear summary and at least three distinct actionable checkboxes. Wrap each self-closing input of type checkbox inside its own label with descriptive text. Put each label in a separate paragraph or list item. Use concise plain English for students. Mention that checks reset on reload. No JavaScript, expressions, links, styles, IDs, entities, markdown, apostrophes, claims of verification or attributes except input type. Use only details, summary, p, ul, li, label, input and strong. You must include three input tags inside label tags. Include a final paragraph about reset on reload. Return a concise feature title and the complete JSX starting with the details tag. ${feedback}`;
    const proposal=await ask("proposal-"+n,prompt,{title:text,jsx:text},800,79+n);
    try{
      inspect(proposal.jsx,profile);
      assert(/^[A-Za-z0-9 ,!?()–-]{3,100}$/.test(proposal.title),"Use a short plain text title");
      const replacement=proposal.jsx+"\n"+anchor;
      await verify(cwd,root,profile,original.replace(anchor,()=>replacement),n);
      if(dynamic) save("target.json",profile);
      save("selection.json",{...read(decision+".json"),result:{...pick,path}});
      save("change-"+n+".json",{...read("proposal-"+n+".json"),result:{title:proposal.title,edits:[{search:anchor,replacement}]}});
      save("verified.json",{id:pick.id,path,attempt:n,history,widths:[390,1100]});
      return;
    }catch(e){
      const previous=feedback;
      feedback="Previous failure: "+e.message.slice(0,280);
      history.push(feedback);
      save("failure-"+n+".json",{id:pick.id,path,feedback});
      console.log(feedback);
      // Only a repeated topic mismatch may park a screen. Other failures stay failures.
      if(dynamic && n<2 && previous===feedback && e.code==="ERR_ASSERTION" &&
          profile.topics.some(term=>e.message==="Missing topic "+term)){
        save("parked-"+n+".json",{id:pick.id,path,feedback});
        choices=choices.filter(t=>profiles[t.id].path!==path);
        if(!choices.length){
          save("no-work.json",{reason:"No remaining compatible screen",history});
          return;
        }
        pick=undefined;
        feedback="";
      }
    }
  }
  throw Error("Validation exhausted");
}
