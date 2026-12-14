// Untrusted model output is a proposal. Apply exact edits in a new local branch;
// publish only the explicitly pinned commit after separate checks, never merge.
import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {existsSync,readFileSync,writeFileSync,realpathSync} from "node:fs";
import {join,resolve} from "node:path";
import {GitHubRepositoryGateway,NodeCommandRunner} from "../platform";
import {GenesisStateRepository} from "../genesis-state";
import {GovernedMissionQueue} from "../production-runtime";

const [directory,mode,attempt,pin] = process.argv.slice(2);
const root=resolve(directory);
const read=(file:string)=>JSON.parse(readFileSync(join(root,file),"utf8"));
const digest=(input:string|Buffer)=>createHash("sha256").update(input).digest("hex");
const ref={owner:"sgwalton87",name:"playbook-platform",defaultBranch:"main"};
const repo=ref.owner+"/"+ref.name;
async function main(){
    if(!/^\d+$/.test(attempt) || !["prepare","publish"].includes(mode)) throw Error("Expected prepare or publish and a numeric attempt");
    const receipt=read("receipt.json"), selection=read("selection.json"), response=read("change-"+attempt+".json");
    const {id,path}=selection.result;
    const statePath=join(root,"genesis-state.json");
    const base=receipt.revision;
    if(receipt.mode!=="planning-only" || receipt.repository!==repo || !/^[0-9a-f]{40}$/.test(base) ||
        receipt.stateSha256!==digest(readFileSync(statePath)) || selection.revision!==base || response.revision!==base ||
        selection.modelSha!==response.modelSha || !read("inbox.json").files.includes(path) ||
        !read("inbox.json").tasks.some((t:{id:string})=>t.id===id) ||
        !/^(app|components)\/[a-zA-Z0-9_/-]+\.tsx$/.test(path)) throw Error("Unexpected source or worker input");
    const state=new GenesisStateRepository(statePath);
    const queue=new GovernedMissionQueue().reconcile(state.missionQueue("PLAYBOOK-SYSTEM-001"));
    const task=queue.find(m=>m.missionId===id && m.status==="ELIGIBLE" && m.completionPolicy?.kind==="FUNCTIONAL_APPLICATION");
    if(!task || state.sessions().length || state.productionRuns().length || queue.some(m=>m.status==="ACTIVE"||m.executionBlocker))
        throw Error("Expected fresh planning state and eligible task");
    const gateway=new GitHubRepositoryGateway(join(root,"repositories"),new NodeCommandRunner(),
        {name:"PBOS Genesis",email:"pbos-genesis@users.noreply.github.com"});
    const cwd=await gateway.workingDirectory(ref);
    const git=(...args:string[])=>execFileSync("git",args,{cwd,encoding:"utf8"}).trim();
    const branch="agent/genesis-"+id+"-"+base.slice(0,10);
    if(git("remote","get-url","origin")!=="https://github.com/"+repo+".git" ||
       git("remote","get-url","--push","origin")!==git("remote","get-url","origin") ||
       git("ls-remote","origin","refs/heads/main").split(/\s/)[0]!==base ||
       realpathSync(join(cwd,path))!==join(cwd,path) || realpathSync(join(cwd,"vercel.json"))!==join(cwd,"vercel.json"))
        throw Error("Checkout drift");
    const original=await gateway.readFileAtRevision(ref,path,base);
    let content=original;
    const edits=response.result.edits;
    if(!Array.isArray(edits)||!edits.length||edits.length>6) throw Error("Expected bounded edits");
    for(const {search,replacement} of edits){
        if(typeof search!=="string" || !search.trim() || typeof replacement!=="string" ||
           original.split(search).length!==2 || content.split(search).length!==2)
            throw Error("Nonunique or missing original text: "+String(search).slice(0,120));
        content=content.replace(search,()=>replacement);
    }
    if(content===original || content.length>original.length+8000) throw Error("No bounded change");
    const config=JSON.parse(await gateway.readFileAtRevision(ref,"vercel.json",base));
    // Suppress Vercel Git deployments for this exact draft only.
    config.git.deploymentEnabled[branch]=false;
    const changes=[{path,content},{path:"vercel.json",content:JSON.stringify(config,null,2)+"\n"}];
    const checklist=existsSync(join(root,"verified.json"));
    if(checklist){
        const proof=read("verified.json");
        if(proof.id!==id||proof.attempt!==Number(attempt)||proof.path!==path||
           !/^048-requirement-[a-z]{3,4}-[0-9]{2}$/.test(id)) throw Error("Wrong checklist evidence");
        const scenario=existsSync(join(root,"target.json"))&&read("target.json").kind==="scenario";
        const code=id.replace("048-requirement-","").toUpperCase();
        const doc="docs/INTELLIGENCE/"+code+"_SELF_CHECK.md";
        if(realpathSync(join(cwd,"docs/INTELLIGENCE"))!==join(cwd,"docs/INTELLIGENCE")||
           git("ls-tree",base,"--",doc)||(mode==="prepare"&&existsSync(join(cwd,doc)))) throw Error("Unexpected documentation path");
        changes.push({path:doc,content:[
            "# "+code+(scenario?" scenario estimates":" student self-check"),
            "Playbook OS Engineering · Updated "+receipt.generatedAt.slice(0,10),
            "## Purpose",
            scenario ? "Help students distinguish simulated scholarship estimates from confirmed awards." : existsSync(join(root,"target.json")) ? "Help students consider "+task.title.split(": ").slice(1).join(": ")+". This optional checklist does not verify information or change records." : code==="SCH-06" ? "Help students spot scholarship scam risks in Scholarship Finder before applying. Checking items does not certify a listing." :
            "Help students interpret the educational estimates in Scenario Lab. Checking items does not validate a financial aid award.",
            "## Behavior",
            scenario ? "Open the explanation in Scenario Lab with Enter or Space. Changing the selected scenario updates the title and estimate in the open panel. The calculation is unchanged." : "Open the checklist with Enter and toggle individual items with Space. Collapsing the checklist keeps the current selections while the component stays mounted. Playbook does not save or submit these choices.",
            "## Related documents",
            "[Requirement matrix](PLAYBOOK_TRACEABILITY_MATRIX.md) · [Implementation](../../"+path+")",""
        ].join("\n")});
    }
    if(mode==="prepare"){
        if(git("rev-parse","HEAD")!==base || git("status","--porcelain")) throw Error("Dirty checkout");
        await gateway.createBranch(ref,branch,base);
        await gateway.applyChange(ref,changes);
        git("diff","--check");
        const commit=await gateway.commitWorkingDirectory(cwd,"feat: "+response.result.title.replace(/[\r\n]/g," ").slice(0,110),changes.map(c=>c.path));
        console.log({branch,commit,sourceSha256:digest(content)});
        return;
    }
    if(!/^[0-9a-f]{40}$/.test(pin) || git("rev-parse","HEAD")!==pin || git("rev-parse","HEAD^")!==base ||
       git("branch","--show-current")!==branch || git("diff","--name-only",base,pin)!==changes.map(c=>c.path).sort().join("\n") ||
       git("ls-remote","origin","refs/heads/"+branch)) throw Error("Publication boundary changed");
    for(const change of changes) if(await gateway.readFileAtRevision(ref,change.path,pin)!==change.content)
        throw Error("Commit differs from worker output");
    const checks=read("checks.json");
    if(checks.commit!==pin || !checks.summary || !checks.proof) throw Error("Missing validation record");
    const body=[
        "## "+task.title,
        "Genesis selected this eligible requirement for a bounded implementation with a local "+selection.model+" worker. This draft carries no certification or release authority.",
        "### Validation and scope",checks.summary,
        "### Release notes",
        checklist ? "Includes UI behavior documentation and a branch-only deployment exclusion. Remove the exclusion before merge. No migration. Revert this commit to roll back." : "Only the selected UI file and the Vercel deployment exclusion for this branch change. No migration or production deployment. Remove the branch exclusion before merge. Documentation impact is limited to the behavior described here.",
        "### Evidence",checks.proof,
        "Base `"+base+"` · head `"+pin+"`",
        "Generated file SHA-256 `"+digest(content)+"`"
    ].join("\n\n");
    await gateway.push(ref,branch);
    if(git("ls-remote","origin","refs/heads/"+branch).split(/\s/)[0]!==pin) throw Error("Remote head mismatch");
    const pr=await gateway.openDraftPullRequest(ref,branch,"[Genesis] "+response.result.title.replace(/[\r\n]/g," ").slice(0,110),body);
    writeFileSync(join(root,"published.json"),JSON.stringify(pr,null,2),{flag:"wx",mode:0o600});
    console.log(pr);
}
main().catch(error=>{console.error(error.message); process.exitCode=1;});
