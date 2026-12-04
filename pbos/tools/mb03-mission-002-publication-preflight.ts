import { execFileSync } from "node:child_process";
import { generateHostedPlaybookProposal } from "../master-builder/hosted-playbook-proposal";
import { MB03_MISSION_SCOPES, MB03_PLAYBOOK_REPOSITORY, MB03_PLAYBOOK_SOURCE_SHA } from "./mb03-sign-mission";
import { hostedMissionScopeDigest, type HostedMissionScope } from "../production-runtime/hosted-signed-mission-approval";

const missionId = "MB03-MISSION-002";
const repository = "sgwalton87/playbook-platform";
const origin = `https://github.com/${repository}.git`;
const source = "1c313d5f1ce98569a2db940ee7a64e311459c1bf";
const target = "docs/pbos-missions/MB03-MISSION-002.md";
const preimage = "1b305e9a01b56297392a837a647b835147616f2e";
const canon = "c56071d0e56b6064b0748f2f35a11771dc87dec60b3432c134112d50c28257a0";
const expectedOutput = "bec98022808201b5c8a6188ab6283ee45c6fc34d0770d937db728d649bd0758e";

interface ReadOnlyGit {
    readMain(): string;
    readTreeEntry(path: string): string;
    readFile(path: string): Promise<string>;
}

export function compareMission002Signer(candidateRepository: string, candidateCommit: string, candidateScope: HostedMissionScope) {
    const registered = MB03_MISSION_SCOPES[missionId];
    const differences: string[] = [];
    if (candidateRepository !== MB03_PLAYBOOK_REPOSITORY) differences.push("repository");
    if (candidateCommit !== MB03_PLAYBOOK_SOURCE_SHA) differences.push("commit");
    for (const field of ["branch", "path", "contentSha256"] as const) {
        if (candidateScope[field] !== registered[field]) differences.push(field);
    }
    return {
        status: differences.length ? "SCOPE_REVIEW_REQUIRED" : "SCOPE_MATCH",
        source: MB03_PLAYBOOK_SOURCE_SHA, scopeDigest: hostedMissionScopeDigest(registered), differences,
    };
}

/** Build a candidate for review without reading credentials or accessing mission state. */
export async function verifyMission002PublicationCandidate(git: ReadOnlyGit) {
    if (git.readMain() !== source) throw new Error("MISSION_002_PUBLICATION_BASE_CHANGED");
    if (git.readTreeEntry(target) !== `100644 blob ${preimage}\t${target}`) {
        throw new Error("MISSION_002_TRACKED_PREIMAGE_CHANGED");
    }
    const candidate = await generateHostedPlaybookProposal(missionId, source, canon, path => git.readFile(path));
    if (candidate.contentSha256 !== expectedOutput) throw new Error("MISSION_002_OUTPUT_PIN_CHANGED");
    if (git.readMain() !== source) throw new Error("MISSION_002_PUBLICATION_BASE_CHANGED");
    const { branch, path } = candidate.proposal;
    const scope = { branch, path, contentSha256: candidate.contentSha256 };
    return {
        status: "MISSION_002_CANDIDATE_VERIFIED_OFFLINE",
        missionId, repository, source, preimage, ...scope, scopeDigest: hostedMissionScopeDigest(scope),
        proposalCanonManifestSha256: canon,
        verifiedCanonDocuments: candidate.provenance.canonDependencies.length,
        signerComparison: compareMission002Signer(repository, source, scope),
        missionExecutionAuthorized: false,
    };
}

async function main() {
    const [checkout] = process.argv.slice(2);
    if (!checkout || process.argv.length !== 3) throw new Error("Supply one local Playbook checkout.");
    const git = (...args: string[]) => execFileSync("git", args, {
        cwd: checkout,
        encoding: "utf8", maxBuffer: 1024 * 1024, timeout: 20_000,
    });
    const result = await verifyMission002PublicationCandidate({
        readMain: () => {
            const ref = git("ls-remote", "--exit-code", origin, "refs/heads/main").trim();
            const match = /^([a-f0-9]{40})\trefs\/heads\/main$/.exec(ref);
            if (!match) throw new Error("MISSION_002_PUBLICATION_BASE_UNAVAILABLE");
            return match[1];
        },
        readTreeEntry: path => git("ls-tree", source, "--", path).trimEnd(),
        readFile: async path => git("show", `${source}:${path}`),
    });
    process.stdout.write(JSON.stringify(result) + "\n");
}

if (require.main === module) {
    main().catch(error => {
        process.stderr.write((error instanceof Error ? error.message : "Mission 002 preflight failed.") + "\n");
        process.exitCode = 1;
    });
}
