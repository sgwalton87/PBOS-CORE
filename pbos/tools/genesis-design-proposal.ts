// Produce a private, unapplied proposal using the original Playbook adapter.
// Read only committed inputs. No session, mission transition, Git writes or publication.
import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {readFileSync, writeFileSync} from "node:fs";
import {join} from "node:path";
import {compileCanonicalDesignRouteMap} from "../application-readiness/playbook-canon-design-executor";
import {PlaybookCanonMissionPlanner} from "../application-readiness/playbook-canon-mission-planner";
import {PLAYBOOK_CANON_SOURCES, PlaybookCanonProductGraphCompiler} from "../application-readiness/playbook-canon-product-graph";
import {GenesisStateRepository} from "../genesis-state";
import {GovernedMissionQueue} from "../production-runtime";

const root = process.argv[2];
const path = join(root, "genesis-state.json");
const receipt = JSON.parse(readFileSync(join(root,"receipt.json"),"utf8"));
const hash = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");
const repo = "sgwalton87/playbook-platform";
const revision: string = receipt.revision;
if (receipt.repository !== repo || receipt.systemId !== "PLAYBOOK-SYSTEM-001" ||
    receipt.mode !== "planning-only" || !/^[a-f0-9]{40}$/.test(revision) ||
    hash(readFileSync(path)) !== receipt.stateSha256) throw new Error("Planning receipt mismatch");
const state = new GenesisStateRepository(path);
const next = new GovernedMissionQueue().next(state.missionQueue(receipt.systemId));
if (next?.missionId !== "048-canon-design" || state.productionRuns().length)
    throw new Error("Design proposal is not the next planning task");
const cwd = join(root,"repositories",repo.replace("/", "--"));
const git = (...args:string[]) => execFileSync("git",args,{cwd,encoding:"utf8",maxBuffer:10*1024*1024});
if (git("rev-parse","HEAD").trim() !== revision ||
    git("remote","get-url","origin").trim() !== "https://github.com/"+repo+".git")
    throw new Error("Unexpected Playbook checkout");
const files = git("ls-tree","-r","--name-only","-z",revision).split("\0").filter(Boolean);
const sources = PLAYBOOK_CANON_SOURCES.map(path=>({path,content:git("show",revision+":"+path)}));
const routeMap = sources.find(s=>s.path==="docs/design/CANONICAL_ROUTE_MAP.md")!;
const generated = compileCanonicalDesignRouteMap(routeMap.content, files, revision);
// Static pages can move behind a dynamic route. Preserve old inventory rows
// separately until their current destinations have been established.
function screens(content: string) {
    const section = content.split("## Canonical Screens")[1].split("## Existing Design System Inventory")[0];
    return section.split(/\r?\n/).flatMap(row => {
        const route = row.split("|")[2]?.trim().match(/^`(\/[^`]+|\/)`$/)?.[1];
        return route ? [{route,row}] : [];
    });
}
const generatedRoutes = new Set(screens(generated).map(x=>x.route));
const retained = screens(routeMap.content).filter(x=>!generatedRoutes.has(x.route));
const proposal = retained.length ? generated.trimEnd() + [
    "", "", "## Prior routes pending reconciliation", "",
    "These historical entries need a destination check before publication.", "",
    ...retained.map(x=>x.row), ""
].join("\n") : generated;
const compiler = new PlaybookCanonProductGraphCompiler();
const planner = new PlaybookCanonMissionPlanner();
function summarize(content:string) {
    const graph = compiler.compile(revision, files, sources.map(s=>s===routeMap ? {...s,content}:s));
    const design = planner.compile(graph).find(item=>item.missionId===next?.missionId)!;
    return {routes:graph.routes.length,blockers:graph.blockers.length,reason:design.rationale};
}
const before = summarize(routeMap.content);
const projection = summarize(proposal);
if (hash(readFileSync(path)) !== receipt.stateSha256) throw new Error("Planning state moved");
writeFileSync(join(root,"route-map.proposed.md"),proposal,{flag:"wx",mode:0o600});
console.log(JSON.stringify({revision,mission:next.missionId,before,projection,
    retainedRoutes:retained.map(x=>x.route),candidateSha256:hash(proposal),applied:false,dispatched:false},null,2));
