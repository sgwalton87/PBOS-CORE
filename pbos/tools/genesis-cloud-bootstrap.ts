// Initialize a separate Linux planning directory. Never import operator credentials,
// run a worker, or treat a rebuilt queue as authority to resume an old run.
import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {mkdirSync, readFileSync, writeFileSync} from "node:fs";
import {isAbsolute, join} from "node:path";
import {ensureReadinessQueue} from "../genesis-console/pbos-cli";
import {REFERENCE_SYSTEMS} from "../genesis-console/system-definition";
import {GenesisStateRepository} from "../genesis-state";
import {AutonomousBatchService} from "../operator-continuity";
import {GitHubRepositoryGateway, NodeCommandRunner} from "../platform";
import {GovernedMissionQueue} from "../production-runtime";
import {PLAYBOOK_CANON_SOURCES} from "../application-readiness/playbook-canon-product-graph";

async function bootstrap() {
    const [root, revision] = process.argv.slice(2);
    if (!root || !isAbsolute(root) || !/^[0-9a-f]{40}$/.test(revision ?? "")) {
        throw new Error("Expected a fresh absolute destination and full Playbook main SHA");
    }
    const system = REFERENCE_SYSTEMS.find(s => s.systemId === "PLAYBOOK-SYSTEM-001")!;
    if (system.repository !== "sgwalton87/playbook-platform" || system.defaultBranch !== "main")
        throw new Error("Unexpected Playbook repository");
    const origin = "https://github.com/" + system.repository + ".git";
    const git = (...args: string[]) => execFileSync("git", args, {encoding:"utf8",timeout:120000}).trim();
    const checkMain = () => {
        if (git("ls-remote", origin, "refs/heads/main") !== revision + "\trefs/heads/main")
            throw new Error("Playbook main changed. Reconcile before using this snapshot.");
    };
    checkMain();
    mkdirSync(root, {mode:0o700}); // exclusive, including against existing state or symlinks
    const repositories = join(root,"repositories");
    const checkout = join(repositories,system.repository.replace("/", "--"));
    git("clone","--quiet","--depth=1","--branch","main",origin,checkout);
    if (git("-C",checkout,"rev-parse","HEAD") !== revision) throw new Error("Checkout drift");
    const path = join(root,"genesis-state.json");
    const state = new GenesisStateRepository(path);
    state.saveSystem(system);
    const messages: string[] = [];
    const inspection = await ensureReadinessQueue({
        state, batches:new AutonomousBatchService(state),
        gateway:new GitHubRepositoryGateway(repositories,new NodeCommandRunner())
    },system.systemId, message => messages.push(message));
    if (inspection?.revision !== revision) throw new Error("Inspection drift");
    checkMain();
    const reopened = new GenesisStateRepository(path);
    const queue = reopened.missionQueue(system.systemId);
    if (!queue.length || reopened.productionRuns().length || reopened.sessions().length)
        throw new Error("Unexpected planning state");
    const next = new GovernedMissionQueue().next(queue);
    const receipt = {
        mode:"planning-only", systemId:system.systemId, repository:system.repository,
        revision, generatedAt:new Date().toISOString(), platform:process.platform, node:process.version,
        sourceCount:PLAYBOOK_CANON_SOURCES.length, files:inspection.files?.length, messages,
        stateSha256:createHash("sha256").update(readFileSync(path)).digest("hex"),
        count:queue.length, byStatus:queue.reduce<Record<string,number>>((counts,item)=>{
            counts[item.status]=(counts[item.status]??0)+1;
            return counts;
        },{}), next:next && {id:next.missionId,title:next.title,approvalRequired:next.approvalRequired},
        runs:reopened.productionRuns().length, sessions:reopened.sessions().length
    };
    const json=JSON.stringify(receipt,null,2)+"\n";
    writeFileSync(join(root,"receipt.json"),json,{flag:"wx",mode:0o600});
    process.stdout.write(json);
}
bootstrap().catch(error => { console.error(error.message); process.exitCode=1; });
