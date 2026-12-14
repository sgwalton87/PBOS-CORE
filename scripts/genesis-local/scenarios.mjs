import assert from "node:assert/strict";
import {join} from "node:path";

export function scenarioProfile(title, screens, cwd, readFile){
  if(!/scenarios/i.test(title)||!/advice/i.test(title)) return;
  const path=screens.find(s=>s.path.endsWith("/ScenarioLab.tsx"))?.path;
  if(!path) return;
  const source=readFile(join(cwd,path),"utf8");
  const anchor=source.split("\n").find(line=>line.trim().startsWith("<ExplanationPanel "));
  if(!anchor||source.split(anchor).length!==2||!source.includes("scenario.title")||!source.includes("impact.scholarshipImpact")) return;
  return {kind:"scenario",path,anchor,context:title,topics:[]};
}
export function scenarioPrompt(profile,feedback){
  return `Write a small interactive Next.js JSX disclosure for students exploring Scenario Lab. Requirement: ${profile.context}. This is an educational explanation of a simulated scholarship estimate.
Return a short plain title and one complete JSX details element with a concise summary and two short paragraphs. The panel appears immediately after the impact metrics. Display the selected scenario title using the exact JSX expression {scenario.title} and the current engine estimate using {impact.scholarshipImpact}. Use both in the body. These are the only two allowed expressions. They are strings. Do not hardcode amounts or claims.
Say clearly that the estimate is not a guaranteed award and this is not financial advice. Suggest checking with the financial aid office. Use concise, natural language. Only details, summary, p and strong tags with no attributes. No other code, links, entities, apostrophes, Markdown or styles. ${feedback}`;
}
export function checkScenario(code){
  for(const key of ["{scenario.title}","{impact.scholarshipImpact}"]) assert(code.includes(key),"Missing "+key);
  assert(/not (?:a )?guarantee/i.test(code),"Include the words not a guaranteed award");
  assert(/not financial advice/i.test(code),"State that this is not financial advice");
  assert(/financial aid office/i.test(code),"Mention the financial aid office");
  assert(!/[$%0-9]/.test(code),"No hard-coded amounts or percentages");
}
export async function exerciseScenario(page,details,summary,root,n,width){
  const answer=details.locator("p").first();
  assert(!await answer.isVisible());
  await summary.press("Enter");
  await answer.waitFor();
  const buttons=page.getByRole("button");
  const labels=await buttons.allTextContents();
  assert(labels.length>=5);
  const observed=[];
  for(const [i,label] of labels.entries()){
    if(i%2) await buttons.nth(i).click();
    else await buttons.nth(i).press("Enter");
    const metric=await page.locator("strong").evaluateAll(nodes=>nodes.find(x=>!x.closest("details")&&x.textContent.includes("estimated scholarship potential"))?.textContent);
    assert(metric,"Existing estimate missing");
    const body=(await details.locator("p").allInnerTexts()).join(" ");
    assert(body.includes(label.trim())&&body.includes(metric),"Body must show the selected scenario title and exact live estimate inside paragraphs");
    observed.push(metric);
  }
  assert(new Set(observed).size>1,"Estimate did not change");
  await details.screenshot({path:join(root,"check-"+n+"-"+width+".png")});
  await summary.click();
  assert(!await answer.isVisible());
  await summary.press("Space");
  await answer.waitFor();
  console.log("Verified live estimates",width,labels);
}
