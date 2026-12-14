import {coverageMarkdown} from "./mission-coverage.mjs";
import {linkFeatures} from "./feature-missions.mjs";
import {compile} from "./mission-plan.mjs";
import {execFileSync} from "node:child_process";
import {dirname,join,resolve} from "node:path";
import {existsSync,readFileSync,writeFileSync,mkdirSync,renameSync} from "node:fs";
import {fileURLToPath,pathToFileURL} from "node:url";
import {createHash} from "node:crypto";
import {queuePRs,reviewState,summarize} from "./review-report.mjs";

const here=dirname(fileURLToPath(import.meta.url));
const repo="sgwalton87/playbook-platform", github="https://github.com/"+repo,site="https://app.playbookseriesinc.org";
const releases=[
  [333,"Recommendation acceptance and undo","intelligence-platform",["Undo Accept"]],
  [333,"Scenario Lab estimate explanation","intelligence-platform",["Scenario Lab Scholarship Estimate","The estimated scholarship impact for"]],
  [333,"Scholarship safety checklist","scholarships",["Checklist Before Searching","Avoid upfront fees"]],
  [333,"Mentor fit checklist","mentor-connect",["Check Mentor Fit","Mentors available at my preferred times"]],
  [336,"Badge search","badges",["Search Badges","Clear search"]],
  [337,"Certificate search","certificates",["Search Certificates","Clear search"]],
  [338,"Community event search","community-events",["Search Events","Clear search"]],
  [340,"Affordable in-stock rewards","store",["Only show items that are in-stock and affordable","hasAvailability"]],
  [341,"Mentorship open seats","mentorship",["Only show circles with available seats","hasAvailability"]],
  [342,"Events with spare capacity","events",["Only show events with spare capacity","hasAvailability"]]
];
const labels={
  "private-support":"Protect private inbox and support responses",
  "transcript-recovery":"Retry incomplete Transcript reads",
  "summary-conflict":"Keep summary drafts after conflicting saves",
  "issuer-expiry":"Expire open issuer confirmations",
  "record-download":"Validate Record downloads before saving",
  "reset-retry":"Renew recovery checks after interrupted requests",
  "network-recovery":"Recover network suggestions on reconnect",
  "achievement-retry":"Prevent duplicate saves after reopening a draft",

  "transcript-design":"Align Transcript with Playbook dashboards",
  "network-counts":"Correct network helper counts and task permissions",
  "learner-screens":"Limit learner forms to eligible accounts",
  "relationship-withdrawal":"Honor withdrawn support access",
  "earned-credit-sources":"Exclude unearned course credit",
  "authorized-suggestions":"Authorized network suggestions",
  "academic-unknowns":"Preserve unknown credits and A–G totals",
  "profile-revision":"Confirmed profile edits",
  "issuer-decisions":"Assigned issuer decisions",
  "record-link-controls":"Expiring portfolio links",
  "portable-record":"Six-section Record download",
  "proposal-controls":"Editable role and network recommendations",
  "identity-boundary":"Private session guard",
  "summary-suggestions":"Achievement summary suggestions",
  "current-trust":"Current issuer evidence",
  "record-sources":"Record sources and portfolio projections",
  "achievement-edits":"Achievement revisions and removal",
  "recovery-links":"Account recovery and expired links",
  "achievement-review":"Reviewed achievement saves",
  "record-projections":"Learning download and trust limits",
  "evidence-authority":"Evidence issuer authority",
  "community-resubmission":"Community Partner document resubmission","record-achievements":"Saved achievement search and download","record-privacy":"Record history privacy and authenticated verification (Codex)","trust-wave-one":"Scholar Record corrections and claim history (Codex)","edit-res-06":"Résumé number reminder","career-aspiration":"Career aspiration and evidence labels","albums":"Photo album search","recruiting":"Recruiting target search","choice-network-intelligence":"Network recommendation choices","choice-role-intelligence":"Role recommendation choices","resume-draft":"Résumé editor and text download","career-comparison":"Career comparison and goal history"};
const run=(bin,args)=>execFileSync(bin,args,{encoding:"utf8",timeout:65000,maxBuffer:16777216}).trim();
const get=url=>execFileSync("curl",["--max-time","15","--retry","1","--fail","-sS",url],{maxBuffer:16777216});
const pendingReleases=new Map([
  ["edit-res-06",["opportunity-toolkit",["Please verify numbers in your draft.","This is a draft.","resume-draft.txt"]]],
  ["career-aspiration",["journey",["No verified skill claimed.","data-career-evidence"]]],
  ["albums",["albums",["Search Albums","Search by title, category, or description"]]],
  ["recruiting",["recruiting",["Search Targets","School, Program, Division, Coach"]]],
  ["choice-network-intelligence",["network-intelligence",["Choice for ","Press again to undo.","Refresh network"]]],
  ["choice-role-intelligence",["role-intelligence",["Choice for ","Press again to undo."]]],
  ["resume-draft",["opportunity-toolkit",["Download text draft","resume-draft.txt"]]],
  ["career-comparison",["journey",["Compare career paths","career-goal.txt"]]]
]);
export function published(read=get,inventory=releases){
  const cache=new Map();
  const rows=inventory.map(([number,name,route,markers])=>{
    const url=site+"/"+route;
    try{
      if(!cache.has(route)){
        const html=read(url).toString();
        const deployment=html.match(/data-dpl-id="(dpl_[A-Za-z0-9]+)"/)?.[1];
        if(!deployment)throw Error("Deployment unavailable");
        const assets=Array.from(html.matchAll(/src="(\/_next\/static\/chunks\/[^"]+\.js[^"]*)"/g),m=>m[1]).filter(path=>path.includes("/"+route+"/"));
        cache.set(route,{deployment,bundles:assets.map(path=>({url:site+path,data:read(site+path)}))});
      }
      const {deployment,bundles}=cache.get(route);
      const match=bundles.find(b=>markers.every(m=>b.data.includes(m)));
      if(match)return {number,name,route,url,status:"Live",reason:"Production bundle verified. Signed-in behavior unverified.",deployment,asset:match.url,hash:createHash("sha256").update(match.data).digest("hex")};
    }catch{/* No positive evidence means no green status. */}
    return {number,name,route,url,status:"Blocked",reason:"Could not confirm current production code. Recheck the deployment."};
  });
  return rows;
}
// Pinned observations for the December 14 deployment. A new release needs fresh database evidence.
const releaseNine = new Map([
  [362,["02bb82ce34e0827d7afabcd6d217bcd20a77242c","record",["My saved achievements","playbook-achievements.json"],"f09f2b537c4396399b288c81a92a2fa09707b45287d96af0b9af3b013b1f42a8"]],
  [361,["88a19f46b9b17265f39d720c5008bb07658aef45","transcript",["/api/record/learning","credentials and badges"],"bc5d02c0b2647ad9595008bba60992694eefd3b5a812fc7fbe238f9dcaaf0c60"]],
  [360,["3f8ca1945e5b7bb136c7d8f826a0bc0f092e93b9","record",["Confirm and save achievement","/api/record/achievement-command"],"f09f2b537c4396399b288c81a92a2fa09707b45287d96af0b9af3b013b1f42a8"]],
  [359,["f101d82dd7bf0530f26a8963ac4bfe02277611a9","reset-password",["error_code","invalid or has expired"],"8d45e9e11785d996dc055c76fdda00fdce3e448584e6b16cb365fbc2fbeff06c"]],
  [358,["b34d25056a9eb1a0cdbbd0773fc3a16a96972e37","record",["My saved achievements","playbook-achievements.json"],"f09f2b537c4396399b288c81a92a2fa09707b45287d96af0b9af3b013b1f42a8"]]
]);
const wave=JSON.parse(readFileSync(join(here,"../../docs/operations/playbook-progress/mission-plan/fifth-wave/live.json"),"utf8"));
function confirmedWave(pr,id,read) {
  const entry=wave.changes[pr.number];
  if(!entry || pr.state!=="MERGED" || entry.commit!==pr.headRefOid) return;
  try {
    for(const proof of entry.assets){
      const page=read(site+"/"+proof.route).toString();
      if(!page.includes('data-dpl-id="'+wave.deployment+'"') || !proof.asset.startsWith(site+"/_next/static/chunks/") ||
         !page.includes(proof.asset.slice(site.length)) || createHash("sha256").update(read(proof.asset)).digest("hex")!==proof.hash) return;
    }
    if(!entry.assets.length)return;
    const first=entry.assets[0];
    return {number:pr.number,name:labels[id],...first,assets:entry.assets,commit:entry.commit,deployment:wave.deployment,
      url:site+"/"+first.route,status:"Live",...(entry.migration?{migration:entry.migration}:{}),
      reason:"Verified production deployment and asset hashes. See the mission checklist for role-specific evidence."};
  }catch{return;}
}
export function feature(pr,read=get){
  const {approved,green,id}=reviewState(pr);
  const current=confirmedWave(pr,id,read);
  if(current)return current;
  const proof=releaseNine.get(pr.number);
  if(proof && pr.state==="MERGED" && pr.headRefOid===proof[0]){
    const [row]=published(read,[[pr.number,labels[id],proof[1],proof[2]]]);
    if(row.deployment==="dpl_547V2rZeN9ap7887ygcmPKr796ry" && row.hash===proof[3]){
      const database=[360,362].includes(pr.number);
      return {...row,commit:pr.headRefOid,...(database?{migration:"20261214175608"}:{}),
        reason:database?"Production migration 20261214175608 and permissions verified December 14. No issuers assigned.":"Live bundle and signed-out browser checks passed. Signed-in tests used isolated accounts."};
    }
  }
  if(pr.state==="MERGED"&&pendingReleases.has(id)){
    const [live]=published(read,[[pr.number,labels[id],...pendingReleases.get(id)]]);
    if(live.status==="Live")return {...live,commit:pr.headRefOid};
  }
  if (pr.state==="MERGED" && pr.number===357 && pr.headRefOid==="610db689cbecfbecf9149e87a203b5af1fe9a6a3") {
    const [row]=published(read,[[357,labels[id],"community-partner-os",["Submit for another review","Upload verification documents","x-verification-revision"]]]);
    if(["dpl_EKMz7tsjupmmmCMQFtgXUAmdtcdZ","dpl_547V2rZeN9ap7887ygcmPKr796ry"].includes(row.deployment) &&
      row.hash==="31e5158cb46ed58aec21341c9a850b896e2e2738601087bf55766f06bed13bf1") {
      return {...row,commit:pr.headRefOid,migration:"20261214170905",
        reason:"Production upload controls, private storage and anonymous denials verified. A disposable account passed signed-in resubmission in isolation."};
    }
  }
  // The database observation applies only to the release checked on December 14.
  const recordHeads = new Map([
    [355,"8e8a5c180eee4fb39a31eb7639be5ad9295c69dc"],
    [356,"3c2c74f19156bd924680b197f40f561f7bed6152"]
  ]);
  if (pr.state==="MERGED" && recordHeads.has(pr.number) && recordHeads.get(pr.number)===pr.headRefOid) {
    const [row]=published(read,[[pr.number,labels[id],"record",["My record summary","/api/record/summary","Confirm removal","playbook-summary.json"]]]);
    const verified=(row.deployment==="dpl_547V2rZeN9ap7887ygcmPKr796ry" && row.hash==="f09f2b537c4396399b288c81a92a2fa09707b45287d96af0b9af3b013b1f42a8") || ["dpl_36T14sme98oUUz541FYyKsxzqdPS","dpl_EKMz7tsjupmmmCMQFtgXUAmdtcdZ"].includes(row.deployment) &&
      row.hash==="ae95659fef41c7311fa191bd0536d5beafeebf6fcf0c766d832be077c24530fd";
    if(verified)return {...row,commit:pr.headRefOid,migration:"20261214162220",
      reason:"Combined release #355 and #356 verified on December 14. Production schema and signed-out boundary checked. Signed-in testing used isolated accounts."};
    return {...row,commit:pr.headRefOid,status:"In progress",reason:"Recheck the Record release and database before carrying forward the December 14 verification."};
  }
  const failed=pr.statusCheckRollup.some(c=>["FAILURE","CANCELLED","TIMED_OUT","ACTION_REQUIRED","ERROR"].includes(c.conclusion??c.state));
  const blocked=failed||pr.mergeable==="CONFLICTING"||pr.reviewDecision==="CHANGES_REQUESTED"||pr.state==="CLOSED";
  const reason=pr.state==="MERGED"?"Merged. Production verification pending.":pr.state==="CLOSED"?"Closed without merge.":failed?"A GitHub check failed or stopped.":pr.mergeable==="CONFLICTING"?"Merge conflict.":pr.reviewDecision==="CHANGES_REQUESTED"?"Changes requested.":
    [approved?"PlaybookNoReply approved":"Independent review pending",green?"applicable checks passed":"checks incomplete",pr.isDraft?"draft":"open"].join(" · ");
  return {number:pr.number,name:labels[id]??("Queue change #"+pr.number),status:blocked?"Blocked":"In progress",reason,commit:pr.headRefOid,url:github+"/pull/"+pr.number+"/files"};
}
export function firstNine(source,features){
  const rows=source.split("\n").filter(line=>/^\| [🔴🟡🟢] /u.test(line)).slice(0,9);
  if(!rows.length)return [];
  if(rows.length!==9)throw Error("Expected nine mission evidence rows");
  return rows.map((line,i)=>{
    const [title,work,proof,gap]=line.split("|").slice(1,5).map(x=>x.trim().replace(/\[([^\]]+)\]\([^)]+\)/g,"$1"));
    const refs=[...new Set([...work.matchAll(/#(\d+)/g)].map(m=>Number(m[1])))];
    const live=refs.filter(n=>features.some(f=>f.number===n&&f.status==="Live"));
    const status=title.startsWith("🔴")?"Blocked":title.startsWith("🟢")&&live.length===refs.length?"Complete":"In progress";
    return {name:title.slice(3),id:["PHASE-01","ARCH-10","ARCH-02","CSR-04","ARCH-03","ARCH-05","CSR-05","ARCH-09","CSR-06"][i],status,reason:work,proof,gap,live,refs};
  });
}
export function markdown(data){
  const stamp={"Complete":"🟢","Live":"🟢","Blocked":"🔴","In progress":"🟡","Eligible":"⚪"};
  const escape=s=>s.replaceAll("|"," / ").replaceAll("\n"," ");
  const counts=rows=>[...new Set(rows.map(r=>r.status))].map(key=>stamp[key]+" "+rows.filter(r=>r.status===key).length+" "+key).join(" · ");
  return ["# Playbook progress","",data.at+" · [Playbook main]("+github+"/commit/"+data.main+")","",
    "[Launch readiness](launch-readiness.md) · [All mission checklists](mission-coverage.md) · [Missions 1–9 · What shipped and what remains](mission-plan/first-nine.md) · [43-mission plan](mission-plan/README.md) · [Review queue](reviews.md) · [Release evidence and hashes](progress.json)","","## Tracked feature changes","",counts(data.features),"",
    "Green means code was found on the production domain. See the first nine mission rows for signed-in checks by role. Yellow means a draft, review or release is still pending. Red means a failed check, conflict or missing release evidence. The list covers tracked PBOS changes only.","",
    "A feature is one change. A mission can span many changes and needs separate acceptance evidence. Suggested areas group searches and filters by product area. These links do not award completion credit.","",
    "| Status | Feature | Mission and remaining work | Evidence |","|---|---|---|---|",
    ...data.features.map(r=>"| "+stamp[r.status]+" "+r.status+" | ["+r.name+"]("+r.url+") | "+(r.contribution?r.contribution+". "+r.remaining:"Unmapped")+" | "+(r.number?"[#"+r.number+"]("+github+"/pull/"+r.number+") · ":"")+r.reason+" |"),
    "","## Launch missions","",counts(data.missions),"",
    "The PBOS planner evaluates dependencies separately. Eligible means available for consideration. A partial feature does not complete a mission. This is a fresh plan based on main, not a percentage of app readiness.","",
    "| Status | Mission | Criteria or dependency |","|---|---|---|",
    ...data.missions.map(r=>"| "+stamp[r.status]+" "+r.status+" | "+r.id+" · "+escape(r.name)+" | "+escape(r.reason)+" |"),""].join("\n");
}
export function refresh(root,output,report){
  const main=run("gh",["api","repos/"+repo+"/commits/main","--jq",".sha"]);
  const missions=JSON.parse(run(join(here,"../../node_modules/.bin/tsx"),[join(here,"progress-plan.ts"),resolve(root),main]));
  const snapshot=join(output,"progress.json");
  const previous=existsSync(snapshot)?JSON.parse(readFileSync(snapshot,"utf8")).features.filter(f=>f.commit).map(f=>f.number):[];
  const prs=queuePRs([...previous,363,364,365,366,367,368,369,370,371,372,373,374]);
  const cache=new Map();
  const read=url=>{if(!cache.has(url))cache.set(url,get(url));return cache.get(url);};
  const features=linkFeatures([...prs.map(pr=>feature(pr,read)),...published(read)],missions);
  for(const job of report?.jobs??[]){
    if(job.url||prs.some(p=>p.headRefName==="agent/pbos-queue-"+job.id))continue;
    const failed=report.status==="failed";
    features.push({name:labels[job.id]??job.id,status:failed?"Blocked":"In progress",reason:failed?"Run stopped during "+report.failedDuring:"Local build only. No PR yet.",url:github+"/tree/"+main});
  }
  const plan=compile(missions).filter(r=>r.status==="Eligible");
  const evidence=join(here,"../../docs/operations/playbook-progress/mission-plan/first-nine.md");
  const nine=firstNine(readFileSync(evidence,"utf8"),features);
  const data={at:new Date().toISOString(),main,features,missions,plan,nine};
  if(run("gh",["api","repos/"+repo+"/commits/main","--jq",".sha"])!==main)throw Error("Main changed during snapshot");
  const reviews=prs.filter(p=>p.state==="OPEN").map(summarize).join("\n\n")||"No open PBOS feature reviews in this snapshot.";
  const html=readFileSync(join(here,"progress.html"),"utf8").replace("/*SNAPSHOT*/",()=>JSON.stringify(data).replaceAll("<","\\u003c"));
  mkdirSync(output,{recursive:true});
  for(const [file,contents] of Object.entries({"mission-coverage.md":coverageMarkdown(data),"progress.json":JSON.stringify(data,null,2)+"\n","README.md":markdown(data),"reviews.md":"# Independent review queue\n\n"+data.at+" · Suggested wording only after inspecting the diff.\n\n"+reviews+"\n","progress.html":html})){
    const path=join(output,file);
    writeFileSync(path+"."+process.pid+".tmp",contents,{flag:"wx"});
    renameSync(path+"."+process.pid+".tmp",path);
  }
  return data;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const data=refresh(process.argv[2],process.argv[3]);
  console.log(data.at,data.features.map(r=>[r.name,r.status]),data.missions.length);
}
