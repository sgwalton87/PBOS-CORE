// Read-only report. Never submits a review or changes a PR.
import {readFileSync} from "node:fs";
import {execFileSync} from "node:child_process";
import {pathToFileURL} from "node:url";
import {missions} from "./missions.mjs";
const repo="sgwalton87/playbook-platform";
const launch=JSON.parse(readFileSync(new URL("./launch-reviews.json",import.meta.url),"utf8"));
const specs=new Map([
  ["edit-res-06",["components/opportunity-toolkit/OpportunityToolkitDashboard.tsx","The résumé editor should prompt for a number check only when an included section contains digits. Keep the exported text unchanged. This reminder cannot verify a claim."]],
  ["career-aspiration",["app/journey/page.tsx",missions.get("aspiration").scope]],
  ["albums",["app/albums/page.tsx","Search already-loaded albums by title, category or description. Clearing must restore the full list without changing album permissions."]],
  ["recruiting",["app/recruiting/page.tsx","Filter loaded recruiting targets by school, program, division or coach. Clearing must restore the original ranking."]],
  ["choice-network-intelligence",["components/network-intelligence/NetworkIntelligenceDashboard.tsx",missions.get("choice").scope]],
  ["choice-role-intelligence",["components/role-intelligence/RoleIntelligenceCenter.tsx","Local accept, defer, dismiss and undo must stay independent and reset when switching roles. No role access changes. Partial ARCH-08."]],
  ["resume-draft",["components/opportunity-toolkit/OpportunityToolkitDashboard.tsx",missions.get("resume").scope+" Exclude hidden sections from text downloads."]],
  ["career-comparison",["app/journey/page.tsx",missions.get("career").scope+" Only the selected snapshot belongs in the text download."]]
]);
export function reviewState(pr){
  const id=pr.headRefName.slice("agent/pbos-queue-".length);
  const spec=specs.get(id);
  const approved=pr.reviewDecision==="APPROVED"&&pr.latestReviews.some(r=>r.author?.login?.toLowerCase()==="playbooknoreply"&&r.state==="APPROVED"&&pr.reviews.some(full=>full.author?.login===r.author.login&&full.submittedAt===r.submittedAt&&full.state==="APPROVED"&&full.commit?.oid===pr.headRefOid));
  const known=spec&&pr.headRefName==="agent/pbos-queue-"+id&&pr.files.length===1&&pr.files[0].path===spec[0]&&pr.changedFiles===1&&!pr.isCrossRepository&&pr.baseRefName==="main";
  const checks=pr.statusCheckRollup;
  const green=["validate","Public browser QA","Dependency security audit"].every(name=>checks.some(c=>c.name===name&&c.conclusion==="SUCCESS"))
    && checks.every(c=>["SUCCESS","SKIPPED","NEUTRAL"].includes(c.conclusion??c.state));
  return {approved,known,green,id,spec};
}
export function summarize(pr){
  const {approved,known,green,id,spec}=reviewState(pr);
  const sha=pr.headRefOid.slice(0,8);
  const candidate=launch[id];
  const verified=candidate && pr.number===candidate.number && pr.headRefName==="agent/pbos-queue-"+id &&
    pr.baseRefName==="main" && pr.isCrossRepository===false && pr.headRefOid===candidate.commit &&
    pr.changedFiles===candidate.paths.length && JSON.stringify(pr.files.map(f=>f.path).sort())===JSON.stringify(candidate.paths);
  const canSuggest=(known||verified)&&green&&!approved&&pr.reviewDecision==="REVIEW_REQUIRED"&&pr.state==="OPEN"&&pr.mergeable==="MERGEABLE";
  const lines=["### [#"+pr.number+" · "+(verified?candidate.title:spec?id:"Review scope manually")+"](https://github.com/"+repo+"/pull/"+pr.number+"/files)",
    [sha,pr.isDraft?"Draft":"Ready for review",approved?"PlaybookNoReply approved this commit":"No current PlaybookNoReply approval confirmed",green?"Applicable checks passed":approved?"Check validation before merge":"Check validation before approval"].join(" · ")];
  if(pr.statusCheckRollup.some(c=>(c.name?.includes("E2E")||c.name==="Trusted localhost Scholar QA")&&c.conclusion==="SKIPPED"))lines.push("Signed-in CI checks skipped.");
  if(canSuggest)lines.push("> I approve merging #"+pr.number+" at "+sha+". "+(verified?candidate.review:spec[1])+" Production deployment remains subject to existing protections.");
  return lines.join("\n\n");
}
export function queuePRs(previous=[]){
  const gh=(...args)=>execFileSync("gh",args,{encoding:"utf8",timeout:60000}).trim();
  const numbers=gh("api","--paginate","repos/"+repo+"/pulls?state=open&per_page=100","--jq",'.[] | select(.head.ref|startswith("agent/pbos-queue-")) | .number').split("\n").filter(Boolean);
  return [...new Set([...numbers,...previous.map(String)])].map(n=>JSON.parse(gh("pr","view",n,"-R",repo,"--json","number,state,isDraft,headRefName,headRefOid,reviewDecision,latestReviews,reviews,files,changedFiles,baseRefName,isCrossRepository,statusCheckRollup,mergeable")));
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const rows=queuePRs();
  console.log("# Playbook review queue\n\nSnapshot "+new Date().toISOString()+". Suggested text is for independent review after checking each diff. This report never submits approvals.\n");
  console.log(rows.filter(r=>r.state==="OPEN").map(summarize).join("\n\n")||"No open queue PRs.");
}
