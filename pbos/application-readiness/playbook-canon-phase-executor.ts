import { readFile, stat } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { spawn } from "node:child_process";
import { ActionRisk, BuildAction, BuildAuthorityDecision } from "../autonomous-authority";
import { GenesisBuildSession } from "../genesis-console/genesis-control-plane";
import { CommandRunner, GitHubRepositoryGateway, governedBuildReference, NodeCommandRunner, PullRequestReference } from "../platform";
import { ApplicationAcceptanceDimension, ApplicationAcceptanceEvidence, FunctionalAcceptancePlan,
    ProductionMissionExecutor } from "../production-runtime";
import { ResumableRemediationEngine } from "../validation-automation";
import { PLAYBOOK_SCHOLAR_ACCEPTANCE_ENVIRONMENT, playbookScholarProtectedEnvironmentFiles } from "./playbook-functional-acceptance";
import { PLAYBOOK_CANON_SOURCES, parsePlaybookCanonPhases } from "./playbook-canon-product-graph";

const SYSTEM_ID = "PLAYBOOK-SYSTEM-001";
const REPOSITORY = "sgwalton87/playbook-platform";
const MASTER_CHECKLIST = "docs/MASTER_CHECKLIST.md";
const ACCEPTANCE_BASE_URL = "http://127.0.0.1:4319";
const requiredDimensions: readonly ApplicationAcceptanceDimension[] = ["ROUTE", "USER_INTERFACE", "DURABLE_DATA", "AUTHORITY",
    "PBOS_INTEGRATION", "ACCEPTANCE_TEST", "ACCESSIBILITY", "SECURITY"];
const browserVerifiedDimensions = ["ROUTE", "DURABLE_DATA", "AUTHORITY", "PBOS_INTEGRATION", "SECURITY"] as const;

export const DISPOSABLE_CODEX_SANDBOX_CONFIG = [
    "--config", "sandbox_workspace_write.exclude_slash_tmp=true",
    "--config", "sandbox_workspace_write.exclude_tmpdir_env_var=true",
    "--config", "sandbox_workspace_write.network_access=false"
] as const;

export interface CanonPhaseImplementationRequest { readonly missionId: string; readonly title: string; readonly rationale: string;
    readonly repository: string; readonly revision: string; readonly workingDirectory: string; readonly manifestPath: string;
    readonly disposableCore?: Readonly<{ allowedPaths: readonly string[]; home: string; codexHome: string; temporaryDirectory: string;
        rehearsalEdit?: Readonly<{ before: string; after: string }> }>;
    readonly report?: (message: string) => void; readonly signal?: AbortSignal; }
export interface CanonPhaseImplementationAgent { execute(request: CanonPhaseImplementationRequest): Promise<Readonly<{ summary: string }>>; }

export interface CodexWorkerProcess { run(args: readonly string[], workingDirectory: string,
    onActivity: (event: string) => void, timeoutMs: number, signal?: AbortSignal): Promise<Readonly<{ stdout: string; stderr: string }>>; }

export class SpawnCodexWorkerProcess implements CodexWorkerProcess {
    constructor(private readonly isolatedHome?: Readonly<{ home: string; codexHome: string; temporaryDirectory: string }>) {}

    run(args: readonly string[], workingDirectory: string, onActivity: (event: string) => void,
        timeoutMs: number, signal?: AbortSignal): Promise<Readonly<{ stdout: string; stderr: string }>> {
        return new Promise((resolvePromise, reject) => {
            signal?.throwIfAborted();
            const inherited = process.env; const environment: NodeJS.ProcessEnv = {};
            ["PATH", "HOME", "CODEX_HOME", "TMPDIR", "LANG", "LC_ALL", "USER", "SHELL"].forEach(name => {
                if (inherited[name]) environment[name] = inherited[name];
            });
            if (this.isolatedHome) {
                environment.HOME = this.isolatedHome.home;
                environment.CODEX_HOME = this.isolatedHome.codexHome;
                environment.TMPDIR = this.isolatedHome.temporaryDirectory;
            }
            const child = spawn("codex", [...args], { cwd: workingDirectory, env: environment, stdio: ["ignore", "pipe", "pipe"] });
            let stdout = ""; let stderr = ""; let settled = false; let activitySeen = false; let lastActivity = Date.now();
            let deadline: NodeJS.Timeout | undefined; let progress: NodeJS.Timeout | undefined;
            const abort = (): void => {
                child.kill("SIGKILL");
                finish(new Error("Disposable Codex worker cancelled."));
            };
            const finish = (error?: Error): void => {
                if (settled) return; settled = true; if (deadline) clearTimeout(deadline); if (progress) clearInterval(progress);
                signal?.removeEventListener("abort", abort);
                if (error) reject(error); else resolvePromise({ stdout, stderr });
            };
            const observe = (stream: "stdout" | "stderr", chunk: Buffer): void => {
                activitySeen = true; lastActivity = Date.now(); const value = chunk.toString("utf8");
                if (stream === "stdout") stdout = `${stdout}${value}`.slice(-10 * 1024 * 1024);
                else stderr = `${stderr}${value}`.slice(-2 * 1024 * 1024);
                const events = value.split(/\r?\n/).filter(Boolean).map(line => {
                    try { const event = JSON.parse(line) as { type?: unknown; item?: { type?: unknown } };
                        return typeof event.type === "string" ? event.type : typeof event.item?.type === "string" ? event.item.type : "activity";
                    } catch { return "activity"; }
                });
                [...new Set(events)].forEach(event => onActivity(`Codex worker event: ${event}.`));
            };
            child.stdout.on("data", chunk => observe("stdout", chunk)); child.stderr.on("data", chunk => observe("stderr", chunk));
            child.on("error", error => finish(error)); child.on("close", code => finish(code === 0 ? undefined
                : new Error(this.isolatedHome ? `Disposable Codex worker exited ${code ?? "without a code"}.`
                    : `Codex worker exited ${code ?? "without a code"}: ${stderr.slice(-4_000)}`)));
            signal?.addEventListener("abort", abort, { once: true });
            deadline = setTimeout(() => { child.kill("SIGTERM"); finish(new Error(`Codex worker exceeded ${timeoutMs}ms.`)); }, timeoutMs);
            progress = setInterval(() => {
                const idle = Date.now() - lastActivity;
                if ((!activitySeen && idle > 60_000) || (activitySeen && idle > 5 * 60_000)) {
                    child.kill("SIGTERM"); finish(new Error(`Codex worker made no observable progress for ${idle}ms.`));
                }
            }, 5_000);
        });
    }
}

export class CodexCanonPhaseImplementationAgent implements CanonPhaseImplementationAgent {
    constructor(private readonly process?: CodexWorkerProcess) {}
    async execute(request: CanonPhaseImplementationRequest): Promise<Readonly<{ summary: string }>> {
        if (request.disposableCore) {
            const { allowedPaths, rehearsalEdit } = request.disposableCore;
            if (rehearsalEdit) {
                const { before, after } = rehearsalEdit;
                if (allowedPaths.length !== 1 || !before.endsWith("\n") || !after.endsWith("\n")) {
                    throw Error("The disposable rehearsal requires one exact tracked file with newline-terminated contents.");
                }
                const patch = ["*** Begin Patch", `*** Update File: ${allowedPaths[0]}`, "@@",
                    ...before.slice(0, -1).split("\n").map(line => "-" + line),
                    ...after.slice(0, -1).split("\n").map(line => "+" + line), "*** End Patch"].join("\n");
                // The reviewed bytes travel as tool environment data. The model only supplies
                // a short command; Markdown never has to survive a second round of shell quoting.
                const prompt = `You are the bounded PBOS disposable rehearsal worker for ${request.repository}@${request.revision}.
The controller verified the preimage for ${request.missionId} and supplied the approved patch for ${allowedPaths[0]} in the tool environment.
Use the shell tool once. Run this command exactly as written, including the double quotes:

/usr/local/bin/apply_patch "$PBOS_REHEARSAL_PATCH"

Finish with the tool result. Leave the edit unstaged. The controller independently checks the complete change set and exact file bytes.`;
                return this.runWorker(request, prompt, this.process ?? new SpawnCodexWorkerProcess(request.disposableCore), patch);
            }
            const prompt = `You are the bounded PBOS implementation worker for ${request.repository}@${request.revision}.
Execute only mission ${request.missionId}: ${request.title}.
Reason: ${request.rationale}
Read applicable repository instructions. Edit only these exact tracked files: ${JSON.stringify(allowedPaths)}.
Do not modify Git metadata, state, credentials, or any other path. Do not create files, stage, commit, push, open a PR, merge, or deploy.
Leave the scoped edit unstaged and summarize the diff and any checks you actually ran. PBOS runs independent tests and scope verification.`;
            return this.runWorker(request, prompt, this.process ?? new SpawnCodexWorkerProcess(request.disposableCore));
        }
        const journeyId = request.missionId.toUpperCase();
        const artifactRoot = `artifacts/pbos-acceptance/${request.missionId}`;
        const prompt = `You are the bounded PBOS implementation worker for ${request.repository}@${request.revision}.
Read AGENTS.md, CODEX.md, and every canonical authority below completely before editing:
${PLAYBOOK_CANON_SOURCES.map(path => `- ${path}`).join("\n")}
Execute only mission ${request.missionId}: ${request.title}.
Reason: ${request.rationale}
Complete the scoped mission as one cohesive, reviewable work package. Implement its actual application behavior end to end. Reuse existing architecture; do not create parallel runtimes, demo data, placeholders, false completion, secrets, production deployment, or unrelated changes.
Run the repository's lint, tests, build, and relevant browser/mobile acceptance. Do not commit, push, open a PR, merge, or deploy.
Create or update one Playwright acceptance spec that exercises real desktop and mobile behavior. Exercise every listed API route in the spec with its actual HTTP method and assert the expected response and authority checks. PBOS independently probes UI routes with GET. When PBOS later runs it with PBOS_ACCEPTANCE_COMMIT, it must create these nonempty exact-revision artifacts:
- ${artifactRoot}-desktop.png
- ${artifactRoot}-mobile.png
- ${artifactRoot}-trace.zip
- ${artifactRoot}-accessibility.json
- ${artifactRoot}.json with {"schemaVersion":1,"journeyId":"${journeyId}","commit":process.env.PBOS_ACCEPTANCE_COMMIT,"checks":[{"dimension":"ROUTE","passed":true,"detail":"executed evidence"}, ...]} for ROUTE, DURABLE_DATA, AUTHORITY, PBOS_INTEGRATION, and SECURITY.
Update only canonical checklist or roadmap items proven by this package and recalculate affected percentages honestly. Do not set completionClaim true while any mission-scoped item remains. Write ${request.manifestPath} as JSON with:
{"schemaVersion":1,"missionId":"${request.missionId}","completionClaim":true,"completedItems":["exact checklist item"],"remainingItems":["still unfinished"],"routes":["/concrete-route"],"browserSpec":"tests/acceptance/spec.ts","acceptance":[{"dimension":"ROUTE","behavior":"specific behavior","artifact":"path","source":"IMPLEMENTATION"}]}
completionClaim means the selected implementation package is ready for PBOS Kernel's later exact-revision functional acceptance; it is not certification and does not claim that protected or external acceptance has already run. Do not withhold implementation completion merely because PBOS_ACCEPTANCE_COMMIT, protected credentials, a live preview, or external providers are unavailable inside this secret-isolated worker. PBOS Kernel owns those later gates. Do withhold completion when scoped behavior, local deterministic validation, the browser specification, or required implementation artifacts are incomplete. completedItems must be nonempty. For phase missions they must exactly match checklist items moved to complete; for OS, onboarding, or domain missions they must name the exact canon-scoped behaviors completed. remainingItems must be empty whenever completionClaim is true. Acceptance must contain all of: ${requiredDimensions.join(", ")}. Every referenced implementation artifact must exist. Never claim evidence you did not execute.`;
        return this.runWorker(request, prompt, this.process ?? new SpawnCodexWorkerProcess());
    }

    private async runWorker(request: CanonPhaseImplementationRequest, prompt: string,
        worker: CodexWorkerProcess, rehearsalPatch?: string): Promise<Readonly<{ summary: string }>> {
        const result = await worker.run(["exec", "--ephemeral", "--json", "--sandbox", "workspace-write",
            "--config", 'approval_policy="never"',
            ...(request.disposableCore ? ["--config", 'cli_auth_credentials_store="file"',
                ...DISPOSABLE_CODEX_SANDBOX_CONFIG] : []),
            ...(rehearsalPatch === undefined ? [] : ["--config",
                "shell_environment_policy.set.PBOS_REHEARSAL_PATCH=" + JSON.stringify(rehearsalPatch)]),
            "--color", "never",
            "--cd", request.workingDirectory, prompt], request.workingDirectory,
        message => request.report?.(message), 45 * 60 * 1000, request.signal);
        return { summary: result.stdout.slice(-20_000) };
    }
}

interface PhaseManifest { readonly schemaVersion: 1; readonly missionId: string; readonly completionClaim: boolean;
    readonly completedItems: readonly string[]; readonly remainingItems: readonly string[];
    readonly routes: readonly string[]; readonly browserSpec: string; readonly acceptance: readonly Readonly<{
        dimension: ApplicationAcceptanceDimension; behavior: string; artifact: string;
        source: ApplicationAcceptanceEvidence["source"]; }>[]; readonly blockers?: readonly string[]; }

export interface PlaybookCanonPhaseExecutorDependencies {
    readonly gateway: GitHubRepositoryGateway; readonly remediation: Pick<ResumableRemediationEngine, "start">;
    readonly session: GenesisBuildSession; readonly authorize: (action: BuildAction, risk: ActionRisk, branch: string) => BuildAuthorityDecision;
    readonly agent?: CanonPhaseImplementationAgent; readonly commands?: CommandRunner;
}

function changedPaths(status: string): readonly string[] {
    return status.split(/\r?\n/).filter(Boolean).map(line => line.slice(3).split(" -> ").at(-1)!.trim());
}

function assertSafePaths(paths: readonly string[]): void {
    const forbidden = paths.find(path => /(^|\/)(\.env($|\.)|node_modules|\.next|secrets?)(\/|$)/i.test(path));
    if (forbidden) throw new Error(`Canon phase worker changed a protected path: ${forbidden}.`);
}

function publishablePath(path: string): boolean {
    return path !== "next-env.d.ts" && !/^(artifacts\/|\.next\/|\.vercel\/|playwright-report\/|test-results\/)/.test(path);
}

function phaseItems(source: string, missionId: string): readonly Readonly<{ label: string; status: string; missionId: string }>[] {
    const phaseId = `PHASE-${missionId.match(/^048-phase-(\d{2})/)?.[1]}`;
    const blockers: string[] = [];
    const phase = parsePlaybookCanonPhases(source, blockers).find(item => item.phaseId === phaseId);
    if (blockers.length || !phase?.items?.length) {
        throw new Error(`${phaseId} has no usable item-level checklist evidence in ${MASTER_CHECKLIST}.`);
    }
    return phase.items;
}

function assertChecklistTransition(before: string, after: string, missionId: string, manifest: PhaseManifest): void {
    const prior = phaseItems(before, missionId); const current = phaseItems(after, missionId);
    const priorById = new Map(prior.map(item => [item.missionId, item]));
    const newlyComplete = current.filter(item => item.status === "🟩" && priorById.get(item.missionId)?.status !== "🟩");
    if (/^048-phase-\d{2}-item-/.test(missionId)) {
        const target = priorById.get(missionId);
        if (!target || newlyComplete.length !== 1 || newlyComplete[0]?.missionId !== missionId ||
            manifest.completedItems.length !== 1 || manifest.completedItems[0] !== target.label) {
            throw new Error("Canon checklist-item mission changed work outside its exact item boundary.");
        }
        return;
    }
    const declaredComplete = [...manifest.completedItems].sort();
    const actualComplete = newlyComplete.map(item => item.label).sort();
    if (JSON.stringify(actualComplete) !== JSON.stringify(declaredComplete)) {
        throw new Error("Canon phase checklist transition does not match completedItems.");
    }
    const actualRemaining = current.filter(item => item.status !== "🟩").map(item => item.label).sort();
    const declaredRemaining = [...manifest.remainingItems].sort();
    if (JSON.stringify(actualRemaining) !== JSON.stringify(declaredRemaining)) {
        throw new Error("Canon phase remainingItems do not match the governed checklist.");
    }
}

function safeArtifactPath(workingDirectory: string, path: string): string {
    if (!path.trim() || isAbsolute(path)) throw new Error(`Canon phase evidence path is invalid: ${path || "EMPTY"}.`);
    const target = resolve(workingDirectory, path);
    const inside = relative(workingDirectory, target);
    if (!inside || inside.startsWith("..") || isAbsolute(inside)) throw new Error(`Canon phase evidence escaped the repository: ${path}.`);
    return target;
}

async function assertManifestArtifacts(manifest: PhaseManifest, workingDirectory: string): Promise<void> {
    const artifacts = [...manifest.acceptance.map(item => item.artifact), manifest.browserSpec];
    for (const artifact of artifacts) {
        const metadata = await stat(safeArtifactPath(workingDirectory, artifact));
        if (!metadata.isFile() || metadata.size === 0) throw new Error(`Canon phase evidence is missing or empty: ${artifact}.`);
    }
}

export function playbookCanonPhaseExecutor(dependencies: PlaybookCanonPhaseExecutorDependencies): ProductionMissionExecutor {
    return async context => {
        const phaseMission = /^048-phase-\d{2}(?:-item-[a-z0-9-]+)?$/.test(context.mission.missionId);
        const roadmapMission = /^048-(os|onboarding|domain|requirement)-[a-z0-9-]+$/.test(context.mission.missionId);
        if ((!phaseMission && !roadmapMission) || context.run.systemId !== SYSTEM_ID || context.run.repository !== REPOSITORY) {
            throw new Error("The Playbook canon implementation adapter is restricted to phase, OS, onboarding, and domain missions.");
        }
        if (dependencies.session.system.systemId !== SYSTEM_ID || dependencies.session.system.repository !== REPOSITORY) throw new Error("Session does not authorize Playbook phase execution.");
        const reference = governedBuildReference({ owner: "sgwalton87", name: "playbook-platform", defaultBranch: "main" }, context.run.startingBranch);
        const branch = `agent/pbos-playbook-system-001-${context.mission.missionId}-${context.run.runId.slice(0, 8)}`;
        for (const [action, risk] of [["INSPECT_REPOSITORY", "LOW"], ["PROPOSE_CHANGE", "MEDIUM"], ["MODIFY_APPLICATION_CODE", "MEDIUM"],
            ["CREATE_TESTS", "MEDIUM"], ["UPDATE_DOCUMENTATION", "MEDIUM"], ["CREATE_COMMIT", "MEDIUM"], ["PUSH_BRANCH", "MEDIUM"],
            ["OPEN_DRAFT_PR", "MEDIUM"]] as readonly (readonly [BuildAction, ActionRisk])[]) {
            const decision = dependencies.authorize(action, risk, branch); if (!decision.allowed) throw new Error(`${action} denied: ${decision.reason}`);
        }
        const inspection = await dependencies.gateway.inspectRepository(reference);
        if (inspection.revision !== context.run.startingCommit) throw new Error("Governed Playbook revision advanced; re-plan phase execution.");
        const checklistBefore = await dependencies.gateway.readFileAtRevision(reference, MASTER_CHECKLIST, inspection.revision);
        if (phaseMission) phaseItems(checklistBefore, context.mission.missionId);
        const workingDirectory = await dependencies.gateway.createIsolatedBranch(reference, branch, inspection.revision);
        const manifestPath = `pbos/readiness/${context.mission.missionId}.json`;
        context.report("IMPLEMENTING", `PBOS implementation worker is executing ${context.mission.title} inside ${branch}.`);
        const agent = dependencies.agent ?? new CodexCanonPhaseImplementationAgent();
        const heartbeat = setInterval(() => context.report("IMPLEMENTING",
            `${context.mission.title} is still executing inside the governed Playbook checkout.`), 30_000);
        let agentResult: Readonly<{ summary: string }>;
        try {
            agentResult = await agent.execute({ missionId: context.mission.missionId, title: context.mission.title,
                rationale: context.mission.rationale, repository: REPOSITORY, revision: inspection.revision, workingDirectory, manifestPath,
                report: message => context.report("IMPLEMENTING", message) });
        } finally { clearInterval(heartbeat); }
        const commands = dependencies.commands ?? new NodeCommandRunner();
        const paths = changedPaths((await commands.run("git", ["status", "--porcelain"], workingDirectory)).stdout);
        assertSafePaths(paths);
        const publishablePaths = paths.filter(publishablePath);
        if (!publishablePaths.includes(manifestPath)) throw new Error(`Implementation worker did not produce ${manifestPath}.`);
        const manifest = JSON.parse(await readFile(join(workingDirectory, manifestPath), "utf8")) as PhaseManifest;
        if (manifest.schemaVersion !== 1 || manifest.missionId !== context.mission.missionId || !manifest.completionClaim) {
            throw new Error(`Canon phase remains incomplete: ${(manifest.blockers ?? ["completion claim withheld"]).join(", ")}.`);
        }
        if (manifest.remainingItems.length) {
            throw new Error(`Canon mission cannot complete with ${manifest.remainingItems.length} remaining item(s).`);
        }
        const dimensions = new Set(manifest.acceptance.map(item => item.dimension));
        const missing = requiredDimensions.filter(dimension => !dimensions.has(dimension));
        if (missing.length || !manifest.completedItems?.length || !Array.isArray(manifest.remainingItems) ||
            !manifest.routes.length || !manifest.browserSpec || !paths.length ||
            manifest.routes.some(route => !route.startsWith("/") || route.startsWith("//") || route.includes("\\") ||
                route.includes("[") || route.includes("]") || new URL(route, ACCEPTANCE_BASE_URL).origin !== ACCEPTANCE_BASE_URL)) {
            throw new Error(`Canon phase evidence contract incomplete: ${missing.join(", ")}.`);
        }
        await assertManifestArtifacts(manifest, workingDirectory);
        if (phaseMission) {
            const checklistAfter = await readFile(join(workingDirectory, MASTER_CHECKLIST), "utf8");
            assertChecklistTransition(checklistBefore, checklistAfter, context.mission.missionId, manifest);
        }
        const substantive = publishablePaths.filter(path => path !== manifestPath && path !== MASTER_CHECKLIST);
        if (!substantive.length) throw new Error("Canon phase worker produced no substantive implementation or acceptance-test change.");
        const revision = await dependencies.gateway.commitWorkingDirectory(workingDirectory,
            `feat: advance ${context.mission.title}`, publishablePaths);
        await dependencies.gateway.pushWorkingDirectory(workingDirectory, branch);
        const pullRequest: PullRequestReference = await dependencies.gateway.openDraftPullRequest(reference, branch,
            `feat: advance ${context.mission.title}`, `PBOS canon phase \`${context.mission.missionId}\` advanced one bounded package at \`${inspection.revision}\`: ${manifest.completedItems.join(", ")}. ${manifest.remainingItems.length} checklist item(s) remain. PBOS owns independent validation and certification.\n\nGenerated revision: \`${revision}\`.`);
        const remediation = dependencies.remediation.start(SYSTEM_ID, pullRequest);
        const acceptanceEvidence: readonly ApplicationAcceptanceEvidence[] = manifest.acceptance.map(item => ({ ...item,
            evidenceId: `${context.mission.missionId}:${item.dimension.toLowerCase()}:${revision}`, repository: REPOSITORY,
            commit: revision, passed: true }));
        // API routes may be mutation-only. The mandatory exact-revision browser spec
        // tests those routes with their method and authority context.
        const pageRoutes = manifest.routes.filter(route => {
            const { pathname } = new URL(route, ACCEPTANCE_BASE_URL);
            return pathname !== "/api" && !pathname.startsWith("/api/");
        });
        const functionalAcceptancePlan: FunctionalAcceptancePlan = { planId: `${context.mission.missionId}:${revision}`,
            systemId: SYSTEM_ID, productNodeId: context.mission.missionId, journeyId: context.mission.missionId.toUpperCase(),
            repository: REPOSITORY, branch, commit: revision, workingDirectory,
            protectedEnvironmentFiles: playbookScholarProtectedEnvironmentFiles(workingDirectory), minimumFreeBytes: 1024 * 1024 * 1024,
            prerequisites: [{ command: "npm", args: ["ci", "--no-audit", "--no-fund"], timeoutMs: 600_000 }],
            launch: { command: "npm", args: ["run", "dev", "--", "--hostname", "127.0.0.1", "--port", "4319"], baseUrl: ACCEPTANCE_BASE_URL,
                healthPath: "/login", startupTimeoutMs: 120_000,
                requiredEnvironmentVariables: PLAYBOOK_SCHOLAR_ACCEPTANCE_ENVIRONMENT },
            probes: pageRoutes.map((path, index) => ({ probeId: `${context.mission.missionId}-route-${index + 1}`,
                dimension: "ROUTE" as const, behavior: `${context.mission.title} exposes ${path}.`, path, expectedStatus: 200 })),
            browserJourneys: [{ journeyId: context.mission.missionId.toUpperCase(), persona: "canonical Playbook user",
                behavior: `${context.mission.title} works with real authority and durable state on desktop and mobile.`,
                route: pageRoutes[0] ?? "/login", engine: "PLAYWRIGHT",
                command: { command: "npx", args: ["playwright", "test", manifest.browserSpec, "--project=chromium"],
                    requiredEnvironmentVariables: PLAYBOOK_SCHOLAR_ACCEPTANCE_ENVIRONMENT,
                    publicEnvironment: { PLAYWRIGHT_BASE_URL: ACCEPTANCE_BASE_URL, PBOS_ACCEPTANCE_COMMIT: revision } },
                viewports: ["DESKTOP_1440X900", "MOBILE_390X844"],
                screenshotArtifacts: [`artifacts/pbos-acceptance/${context.mission.missionId}-desktop.png`, `artifacts/pbos-acceptance/${context.mission.missionId}-mobile.png`],
                traceArtifact: `artifacts/pbos-acceptance/${context.mission.missionId}-trace.zip`,
                accessibilityArtifact: `artifacts/pbos-acceptance/${context.mission.missionId}-accessibility.json`,
                acceptanceArtifact: `artifacts/pbos-acceptance/${context.mission.missionId}.json`,
                verifiedDimensions: browserVerifiedDimensions }] };
        return { outputs: { branch, revision, pullRequest, remediationRunId: remediation.runId }, evidenceIds: [`commit:${revision}`, `pull-request:${pullRequest.number}`],
            files: { modified: publishablePaths }, commands: [{ command: "bounded PBOS implementation worker", exitCode: 0, durationMs: 0, output: agentResult.summary }],
            validations: [{ name: "Bounded canon phase increment published for independent validation", passed: true, durationMs: 0, evidenceId: `pull-request:${pullRequest.number}` }],
            deferredValidation: { remediationRunId: remediation.runId, pullRequestUrl: pullRequest.url }, acceptanceEvidence, functionalAcceptancePlan };
    };
}
