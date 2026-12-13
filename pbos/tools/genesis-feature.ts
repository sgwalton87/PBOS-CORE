// Local proposal generation only. Use the original Genesis queue and Git gateway.
// No operator credentials, issued permissions, remote writes or mission transitions.
import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {readFileSync, writeFileSync} from "node:fs";
import {join, resolve} from "node:path";
import {GenesisStateRepository} from "../genesis-state";
import {GovernedMissionQueue} from "../production-runtime";
import {GitHubRepositoryGateway, NodeCommandRunner} from "../platform";

const supported = "048-requirement-sch-05";
const ref = {owner:"sgwalton87", name:"playbook-platform", defaultBranch:"main"};
const hash = (data: Buffer) => createHash("sha256").update(data).digest("hex");
function replaceOnce(source: string, start: string, replacement: string) {
    if (source.split(start).length !== 2) throw Error("Scholarship page changed. Inspect before regenerating.");
    return source.replace(start, () => replacement);
}

async function generate(root: string) {
    const statePath = join(root,"genesis-state.json");
    const receipt = JSON.parse(readFileSync(join(root,"receipt.json"),"utf8"));
    const state = new GenesisStateRepository(statePath);
    const system = "PLAYBOOK-SYSTEM-001";
    if (receipt.mode !== "planning-only" || receipt.systemId !== system ||
        receipt.repository !== ref.owner + "/" + ref.name || receipt.stateSha256 !== hash(readFileSync(statePath)) ||
        state.productionRuns().length || state.sessions().length) throw Error("Expected fresh planning state");
    const planner = new GovernedMissionQueue();
    const queue = planner.reconcile(state.missionQueue(system));
    if (queue.some(x=>x.status==="ACTIVE" || x.executionBlocker)) throw Error("Queue has an active hold");
    const mission = queue.find(x=>x.status==="ELIGIBLE" && x.missionId===supported);
    if (!mission) throw Error("No supported eligible feature");
    const gateway = new GitHubRepositoryGateway(join(root,"repositories"), new NodeCommandRunner(),
        {name:"PBOS Genesis",email:"pbos-genesis@users.noreply.github.com"});
    const cwd = await gateway.workingDirectory(ref);
    const git = (...args:string[]) => execFileSync("git",args,{cwd,encoding:"utf8"}).trim();
    if (git("remote","get-url","origin") !== "https://github.com/sgwalton87/playbook-platform.git" ||
        git("status","--porcelain") || git("rev-parse","HEAD") !== receipt.revision)
        throw Error("Require clean original Playbook checkout");
    const {revision,files} = await gateway.inspectRepository(ref);
    if (revision !== receipt.revision || !files) throw Error("Source moved");
    const page = "app/scholarships/page.tsx";
    const docs = "app/scholarships/README.md";
    const read = (path:string)=>gateway.readFileAtRevision(ref,path,revision);
    const template = (name:string)=>readFileSync(join(__dirname,"../application-readiness/scholarship",name+".tpl"),"utf8");
    const component = "app/scholarships/ScholarshipCheck.tsx";
    const test = "tests/unit/academic/scholarship-check.test.tsx";
    if ([component,test].some(path=>files.includes(path))) throw Error("Feature already present or conflicting");
    let source = await read(page);
    source = replaceOnce(source,'import Link from "next/link";',
        'import Link from "next/link";\nimport { ScholarshipCheck, useScholarshipChecks } from "./ScholarshipCheck";');
    source = replaceOnce(source,"export default function ScholarshipsPage(){",
        "export default function ScholarshipsPage(){\n const checkFor = useScholarshipChecks();");
    source = replaceOnce(source,
        '{item.eligibility?.length?<section><h3 style={subhead}>Eligibility</h3><ul style={list}>{item.eligibility.map(value=><li key={value}>{value}</li>)}</ul></section>:null}',
        '<ScholarshipCheck title={item.title} criteria={item.eligibility} topics={item.tags} query={query} {...checkFor(item.id)} />');
    const changes = [
        {path:page,content:source}, {path:component,content:template("check.tsx")},
        {path:test,content:template("check.test.tsx")},
        {path:docs,content:(await read(docs)).trimEnd()+
            "\n\n## Eligibility self-check\n\nAnswers stay in page memory per listing across searches. Leaving or reloading clears them. Sponsor criteria are separate from topic matches. Answers never determine eligibility or restrict the application workspace.\n"}
    ];
    const branch = "agent/genesis-sch-05-" + revision.slice(0,12);
    await gateway.createBranch(ref,branch,revision);
    await gateway.applyChange(ref,changes);
    const commit = await gateway.commitWorkingDirectory(cwd,"feat: add private scholarship eligibility self-checks",changes.map(c=>c.path));
    const paths = git("diff","--name-only",revision,commit).split("\n");
    if (git("rev-parse","HEAD^") !== revision || paths.length !== changes.length ||
        !changes.every(c=>paths.includes(c.path)) || hash(readFileSync(statePath))!==receipt.stateSha256)
        throw Error("Unexpected changes");
    const patch = execFileSync("git",["diff","--binary",revision,commit],{cwd});
    writeFileSync(join(root,"feature.patch"),patch,{flag:"wx",mode:0o600});
    const proof = {mode:"local-proposal", mission:mission.missionId, revision, commit, branch, paths,
        patchSha256:hash(patch), dispatched:false, published:false};
    writeFileSync(join(root,"feature.json"),JSON.stringify(proof,null,2),{flag:"wx",mode:0o600});
    console.log(JSON.stringify(proof,null,2));
}
generate(resolve(process.argv[2])).catch(error=>{console.error(error.message);process.exitCode=1;});
