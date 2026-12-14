// Offline interaction preview. No production data, credentials or write endpoints.
import {createRequire} from "node:module";
import {resolve,join} from "node:path";
import {readFileSync,writeFileSync,mkdirSync} from "node:fs";
import {execFileSync} from "node:child_process";
import assert from "node:assert/strict";
const [folder,output,albums,recruiting,role,network,resume]=process.argv.slice(2);
const root=resolve(folder), app=createRequire(join(root,"package.json"));
const screens=[
 ["role-intelligence","Role Intelligence","Try Accept, Defer or Dismiss. Press again to undo, or switch roles.","components/role-intelligence/RoleIntelligenceCenter.tsx"],
 ["network-intelligence","Network Intelligence","Defer one recommendation, then change your choice.","components/network-intelligence/NetworkIntelligenceDashboard.tsx"],
 ["albums","Photo albums","Search for Campus, then clear the search."],
 ["recruiting","Recruiting","Search for Valley, then clear the search."],
 ["badges","Badges","Search for Service, then clear the search."],
 ["certificates","Certificates","Search for Leadership, then clear the search."],
 ["community-events","Community events","Search for Saturday or Oakland."],
 ["events","Events","Select the availability filter to hide the full workshop."],
 ["mentorship","Mentorship","Filter to circles with open seats."],
 ["store","Store","Filter to rewards within your 80-point balance."]
];
const overrides=new Map();
if(role&&network){
  for(const [i,ref] of [[0,role],[1,network]]){
    assert(/^[a-f0-9]{40}$/.test(ref));
    const path=screens[i][3];
    overrides.set(join(root,path),execFileSync("git",["show",ref+":"+path],{cwd:root,encoding:"utf8"}));
  }
}
const resumePath="components/opportunity-toolkit/OpportunityToolkitDashboard.tsx";
if(resume){
  assert(/^[a-f0-9]{40}$/.test(resume));
  overrides.set(join(root,resumePath),execFileSync("git",["show",resume+":"+resumePath],{cwd:root,encoding:"utf8"}));
}
if((overrides.get(join(root,resumePath))??readFileSync(join(root,resumePath),"utf8")).includes("<ResumeDraft />")){
  screens.push(["resume","Résumé editor","Edit Experience or Leadership. Download your text before switching views.",resumePath]);
}
const careerPath="app/journey/page.tsx";
if(readFileSync(join(root,careerPath),"utf8").includes("<CareerComparison />")){
  screens.push(["career","Career paths","Enter two career paths. Tap Add to my goals to see your choice below. Download or copy it before leaving.",careerPath]);
}
for(const [name,ref] of [["albums",albums],["recruiting",recruiting]]){
  assert(/^[a-f0-9]{40}$/.test(ref));
  const path="app/"+name+"/page.tsx";
  overrides.set(join(root,path),execFileSync("git",["show",ref+":"+path],{cwd:root,encoding:"utf8"}));
}
const build=await app("esbuild").build({
 stdin:{resolveDir:root,loader:"tsx",contents:screens.map(([id,,,path],i)=>'import Screen'+i+' from "./'+(path||"app/"+id+"/page.tsx")+'";').join("\n")+
 '\nimport {createRoot} from "react-dom/client";window.mount=(i)=>{const View=['+screens.map((_,i)=>'Screen'+i).join(",")+'][i];createRoot(document.getElementById("app")).render(<View/>);};'},
 bundle:true,write:false,jsx:"automatic",minify:true,tsconfig:join(root,"tsconfig.json"),
 define:{"process.env":"{}","process.env.NODE_ENV":JSON.stringify("production")},
 plugins:[{name:"offline",setup(b){
   b.onLoad({filter:/\.tsx$/},a=>overrides.has(a.path)?{loader:"tsx",contents:overrides.get(a.path)}:undefined);
   b.onResolve({filter:/supabaseClient$|^next\/(navigation|link|image)$|ExperienceModeBanner$/},a=>({path:a.path,namespace:"fixture"}));
   b.onLoad({filter:/.*/,namespace:"fixture"},()=>({contents:`
    const router={replace(){},push(){}};
    export const useRouter=()=>router;
    export default function Stub({children}){return children??null}
    export const supabase={auth:{getUser:async()=>({data:{user:{id:"sample"}}})},
      from(table){return {select(){return this},eq(){return this},in(){return this},order(){return {data:table==="learning_courses"?[]:window.rows}}}}};
   `}));
 }}]
});
const page=`<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'">
<title>Playbook · Interactive preview</title>
<style>${readFileSync(join(root,"styles/playbook-tokens.css"),"utf8")}
body{margin:0;background:#eef4fb;color:#071a35;font:16px/1.5 system-ui,sans-serif}
*{box-sizing:border-box}button,select,input{font:inherit}button,select{cursor:pointer}
#bar{background:#071a35;color:white;padding:14px max(16px,4vw);position:sticky;top:0;z-index:1000;box-shadow:0 4px 16px #0002}
#bar>div{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
#bar a{font-size:13px;color:#fff;text-underline-offset:4px;margin-left:auto}#bar b{letter-spacing:-.04em;font-size:18px}#bar b span{color:#fdba74}
#bar select,#bar button{border:1px solid #94a3b8;background:white;color:#071a35;font-size:15px;font-weight:600;padding:8px 12px;border-radius:10px;min-height:42px;max-width:100%}
#bar button{background:#fdba74;border-color:#fdba74}
#bar p{margin:8px 0 0;font-size:15px}#bar small{color:#ced9ea}
#app {max-width:1180px;margin:auto;overflow-wrap:anywhere}#app :focus-visible{outline:3px solid #2563eb;outline-offset:2px}
#app a:not([download]){pointer-events:none}#bar :focus-visible{outline:3px solid #ffb566;outline-offset:2px}
@media(max-width:660px){#bar{padding:10px 12px}#bar>div{gap:6px}#bar b{font-size:14px}#bar small{font-size:12px}#bar p{font-size:13px}#bar select{width:64%;min-width:0}#bar button{width:32%;padding:4px;font-size:13px}#app{overflow-x:auto}}
</style>
<div id="bar"><div><b>PLAYBOOK <span>/ Preview</span></b><small>Sample data · No changes saved</small><a id="progress" href="./progress.html" target="_blank" rel="noopener">Checklist</a><a href="./index.html" download="Playbook-preview.html" id="download">Save offline</a></div>
<div style="margin-top:8px"><select aria-label="Choose a Playbook feature"></select><button id="jump">Show control</button></div><p id="hint"></p></div><div id="app"></div>
<script>
const screens=${JSON.stringify(screens.map(s=>s.slice(0,3)))};
if(location.protocol==="file:"){document.getElementById("download").hidden=true;document.getElementById("progress").hidden=true;}
const menu=document.querySelector("select");
for(const [i,s] of screens.entries())menu.add(new Option((s[0]==="career"?"Build":s[0]==="resume"?(${Boolean(resume)}?"Draft":"Build"):i<2&&!${Boolean(role&&network)}?"Build":i<4?"Draft":"Released")+" · "+s[1],s[0]));
const index=Math.max(0,screens.findIndex(s=>s[0]===location.hash.slice(1)));
menu.selectedIndex=index;
menu.onchange=()=>{location.hash=menu.value};
window.onhashchange=()=>location.reload();
document.querySelector("#hint").textContent=screens[index][2];
const names=[["Planning","Coaching"],["Mentors","Peers"],["Campus tour","Team showcase"],["Valley College","Lakeside University"],["Service leader","Peer mentor"],["Leadership lab","College readiness"],["Saturday study group","Financial aid basics"],["Campus tour","Portfolio workshop"],["First generation scholars","Career mentors"],["Campus notebook","Team sweatshirt"],[]][index]??[];
window.rows=names.map((name,i)=>({id:String(i+1),title:name,name,badge_name:name,credential_name:name,school_name:name,
 category:"Learning",description:i?"Student resources":"Community learning",source_type:"course",source_id:name,
 course_slug:i?"biology":"french",issued_at:"2026-01-01",awarded_at:"2026-01-01",location:i?"Boston":"Oakland",stage:"researching",athletic_program:i?"Tennis":"Track",event_type:"workshop",
 capacity:5,going_count:i?5:4,active_count:i?5:4,waitlist_count:0,mentor_name:"Taylor Reed",interested_count:1,
 starts_at:"2030-01-01T12:00:00Z",xp_reward:1,coin_reward:1,inventory:1,coin_price:i?120:50,active:true,hasAvailability:!i,pillar:"Leadership"}));
window.fetch=async(url,init)=>init?.method&&init.method!=="GET"?Response.json({error:"Preview only. No changes saved."},{status:403}):Response.json({events:rows,albums:rows,circles:rows,items:rows,balance:80,redemptions:[],xp:0});
document.addEventListener("click",e=>{if(!e.target.download&&e.target.closest("#app a"))e.preventDefault()},true);
function jump(){const target=document.querySelector(menu.value==='career'?'#career-heading':menu.value==='resume'?'#draft-heading':index<2?'[aria-label^="Choice for"]':index<7?'input[type=search]':'input[type=checkbox]');if(target){target.scrollIntoView({block:"center"});target.style.outline="3px solid #c2410c";target.style.outlineOffset="3px";setTimeout(()=>target.style.removeProperty("outline"),1400)}}
document.querySelector("#jump").onclick=jump;
</script>
<script>${build.outputFiles[0].text.replace(/<\/script/gi,"<\\/script")}</script>
<script>window.mount(index);setTimeout(jump,350)</script></html>`;
mkdirSync(output,{recursive:true});
writeFileSync(join(output,"index.html"),page);
