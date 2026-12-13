import {checkStateTransition} from "../../../scripts/mb03_review/a1/mutation-service";
import * as forwardCoordinator from "../hosted-forward-continuation";
import { constructForwardDeploymentDecision } from "../mission-forward-decision";
import { dispatchProtectedForwardContinuation } from "../../tools/mb03-protected-playbook-codex";
import { verifyForwardCandidateDeliveryClaims } from "../../tools/mb03-verify-terminal-delivery";
import forwardCandidate from "../../../infra/mb03/mission-001-forward-candidate.json";
import * as forwardClaims from "../mission-forward-claim";
import * as hostedComposition from "../hosted-playbook-codex-composition";
import { forwardCandidateWorkerExecutor } from "../hosted-remote-worker-mission";
import { verifyForwardCandidateWorkerLifecycle } from "../../tools/mb03-verify-terminal-delivery";
import type { SignedForwardContinuationApproval } from "../hosted-signed-mission-approval";

import { exactPlaybookCollector } from "./fixtures/exact-playbook-collector";
import reviewed from "../../../infra/mb03/mission-001-continuation-review.json";
import { verifySuccessorWorkerEvidence } from "../../tools/mb03-verify-terminal-delivery";
import { verifyRehearsalWorkerOutput } from "../rehearsal-worker-output";
import { executeTerminalSuccessor } from "../hosted-terminal-successor";
import { makeSuccessorPayload } from "../../tools/mb03-sign-mission";
import type { SignedHostedRehearsalApproval, SignedTerminalSuccessorApproval } from "../hosted-signed-mission-approval";
import { continueHostedRemoteWorkerMission } from "../hosted-remote-worker-mission";
import { publishPlanReadyOutput } from "../hosted-plan-ready-publication";
import type { ProductionMissionSequence } from "../production-mission-runner";
import { createDecipheriv, createHash, randomBytes, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync, realpathSync, rmSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import type { Sandbox } from "@vercel/sandbox";
import { afterEach, describe, expect, it, vi } from "vitest";
import { checkpointSealer } from "../../tools/mb03-hosted-executor";
import { createFencedPlaybookPr } from "../fenced-playbook-pr-executor";
import { GitHubAppPlaybookPrApi } from "../github-app-playbook-pr-api";
import { GenesisStateRepository } from "../../genesis-state";
import { ProductionRuntimeService } from "../production-runtime-service";
import { ProductionMissionRunner } from "../production-mission-runner";
import {
    executeHostedPlaybookCodexMission, executeHostedPlaybookCodexRehearsal, prepareHostedPlaybookCodexMission,
    recoverHostedPlaybookCodexMission
} from "../hosted-playbook-codex-composition";
import { orphan } from "../../tools/tests/fixtures/disposable-gcs-object";
import * as history from "../hosted-plan-ready-inspection";
import { inspectHostedPlanReady, prepareHostedPlanReadyHandoff } from "../hosted-plan-ready-inspection";
import type { NeonLeaseSql } from "../neon-fenced-lease-provider";
import { preparePlanReadyLeaseHandoff } from "../plan-ready-lease-handoff";
import { inspectMb03Recovery } from "../../master-builder/mb03-disposable-mission";
import { hostedMissionScopeDigest, hostedRehearsalScopeDigest, planReadyRecoveryDigest,
    type PlanReadyRecoveryAuthorization, type SignedPlanReadyApproval } from "../hosted-signed-mission-approval";
import { VercelPlaybookProvider } from "../../master-builder/vercel-remote-provider";
import { createRemotePlaybookMission, playbookRemotePath } from "../../master-builder/playbook-remote-mission";
import type { PlaybookMb03MissionId } from "../../master-builder/playbook-remote-mission";
import { RemoteEvidenceArchive } from "../../master-builder/remote-evidence-archive";
import { GcsRemoteDispatchJournal } from "../../master-builder/remote-dispatch-journal";
import { HttpsModelLeaseIssuer } from "../../master-builder/remote-model-credential";
import { CodexModelLeaseBroker } from "../../master-builder/codex-model-lease-broker";
import routes from "../../genesis-state/mb03-storage-routes.json";
import { runHostedApprovedMission, type HostedExecutionDependencies } from "../hosted-approved-mission";
import { grant as rehearsalGrant, output as rehearsalOutput, provider as rehearsalGithub, repo as fixtureRepo } from "./fixtures/disposable-publication-provider";

const temporary: string[] = [];
afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    vi.useRealTimers();
    for (const path of temporary.splice(0)) rmSync(path, { recursive: true, force: true });
});

function fixture(missionId: PlaybookMb03MissionId, openState = GenesisStateRepository.createDisposable, successor = false,
    fixtureEdit?: string, rehearsal = false, forward = false, nonce = randomUUID()) {
    const keys = generateKeyPairSync("ed25519");
    const providerKeys = generateKeyPairSync("ed25519");
    const root = realpathSync(mkdtempSync(join(tmpdir(), "mb03-playbook-hosted-")));
    temporary.push(root);
    const archiveRoot = join(root, "archive");
    mkdirSync(archiveRoot, { mode: 0o700 });
    const namespace = forward
        ? "mb03-stage4-synthetic-20261125"
        : rehearsal ? "mb03-rehearsal-" + nonce
        : "mb03-hosted-staging-fixture";
    const state = openState(join(root, "state.json"), namespace);
    const runtime = new ProductionRuntimeService(state);
    const systemId = "PLAYBOOK-SYSTEM-001";
    runtime.reconcileQueue(systemId, [{
        systemId, missionId, title: "Playbook Codex mission",
        rationale: "One exact file in an isolated staging sandbox",
        status: "QUEUED", dependencies: [], approvalRequired: true, evidenceIds: []
    }]);
    const repository = "sgwalton87/playbook-platform";
    const d = reviewed.decision;
    const reviewedInput = successor || fixtureEdit !== undefined;
    const sourceSha = reviewedInput ? d.originalSource : "a".repeat(40);
    const branch = "pbos/mission-" + missionId;
    const before = reviewedInput ? readFileSync(join(__dirname,"fixtures/mission-001-reviewed-input.md"), "utf8") : "# Tracked synthetic input\n";
    const after = successor ? readFileSync(join(__dirname,"fixtures/mission-001-reviewed-output.md"), "utf8") : fixtureEdit ?? "# Independently review this proposed Codex output\n";
    const target = { missionId, before, after };
    const path = playbookRemotePath(missionId);
    const scope = { branch, path, contentSha256: createHash("sha256").update(after).digest("hex") };
    const payload = {
        schema: "pbos.hosted-mission-approval.v1" as const,
        missionId, repository, commit: sourceSha, operatorId: successor ? "viveca-walton" : "registered-operator",
        scopeDigest: hostedMissionScopeDigest(scope),
        issuedAt: new Date(Date.now() - 1000).toISOString(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(), nonce
    };
    function fixtureApproval<T extends typeof payload | SignedPlanReadyApproval["payload"] |
        SignedTerminalSuccessorApproval["payload"] | SignedHostedRehearsalApproval["payload"] | SignedForwardContinuationApproval["payload"]>(value: T, signingKey = keys.privateKey) {
        const canonical = JSON.stringify([
            value.schema, value.missionId, value.repository, value.commit,
            value.operatorId, value.scopeDigest, value.issuedAt, value.expiresAt, value.nonce
        ]);
        return {
            payload: value,
            signatureBase64: sign(null, Buffer.from(canonical), signingKey).toString("base64")
        };
    }
    const approval = fixtureApproval(payload);
    const request = {
        actorId: payload.operatorId, systemId, authorizationArtifactId: "hosted-approval:" + nonce,
        repository, branch, commit: sourceSha,
        approvedMissionIds: [missionId], maximumMissions: 1, autonomousContinuation: false,
        buildChannel: {
            channelId: "mb03-staging-build-channel", systemId, operatingSystemId: "PBOS",
            connectorId: "sandbox-provider", repository, domainRegistrationIds: ["playbook-staging"]
        }
    };
    const mission = createRemotePlaybookMission(sourceSha,
        forward ? "vercel-pbos-canary-01" : "reviewed-remote-worker",
        namespace, nonce, target);
    const identity = { teamId: successor ? d.laterBoot.teamId : "team_Fixture", projectId: successor ? d.laterBoot.projectId : "prj_Fixture", token: "sandbox-controller-secret" };
    const issued = vi.fn(async () => ({
        id: nonce, token: "scoped-model-secret", expiresAt: new Date(Date.now() + 20_000).toISOString()
    }));
    const revoked = vi.fn(async () => undefined);
    const reserve = vi.fn(async () => undefined);
    const policy = {
        ...identity, providerId: "vercel-playbook-staging", authorityId: "registered-provider-authority",
        sourceSha, workerId: mission.workerId, playbook: target,
        image: successor ? d.laterBoot.image : "vcr.vercel.com/pbos-genesis/the-playbook/pbos-mb03-playbook-worker@sha256:" + "b".repeat(64),
        codexBinaryDigest: "c".repeat(64), model: "reviewed-model",
        credentials: async () => identity,
        signer: providerKeys.privateKey, dispatch: { reserve },
        modelLeases: { modelOrigin: "https://broker.example.invalid", issue: issued, revoke: revoked }
    };
    const vm = {
        name: "",
        image: policy.image, persistent: false, status: "running",
        expiresAt: new Date(Date.now() + 25_000),
        currentSession: () => ({ sessionId: "sandbox-isolated-fixture" }),
        runCommand: vi.fn(async (command: { cmd: string; args?: string[] }) => ({
            exitCode: command.cmd === "curl" ? 6 : 0,
            stdout: async () => Buffer.from(after).toString("base64")
        })),
        updateNetworkPolicy: vi.fn(async () => undefined),
        stop: vi.fn(async () => ({ status: "stopped", id: "sandbox-isolated-fixture" }))
    };
    const api = {
        create: vi.fn(async (options: { name: string }) => {
            vm.name = options.name;
            vm.expiresAt = new Date(Date.now() + 25_000);
            return vm;
        }),
        get: vi.fn(async (_options: object) => vm)
    } as unknown as Pick<typeof Sandbox, "create" | "get">;
    const instance = new VercelPlaybookProvider(policy, api);
    const admission: HostedExecutionDependencies = {
        disposableNamespace: namespace,
        trustedPublicKeyPem: keys.publicKey.export({ type: "spki", format: "pem" }).toString(),
        canonicalStateVerified: vi.fn(async () => true),
        hostAttested: vi.fn(async () => true),
        ...(rehearsal ? { durableStateVerified: vi.fn(async () => true) } : {}),
        acquireFencedLease: vi.fn(async (resource, ownerId) => ({ resource, ownerId, fencingToken: 1n })),
        assertFencedLease: vi.fn(async () => true),
        renewFencedLease: vi.fn(async () => true),
        releaseFencedLease: vi.fn(async () => undefined),
        recordApprovalNonce: vi.fn(async () => true)
    };
    const trust = {
        authorityId: policy.authorityId, providerId: policy.providerId,
        publicKey: providerKeys.publicKey, isolationProfile: instance.isolationProfile,
        archive: new RemoteEvidenceArchive(archiveRoot, 90), timeoutMs: 30_000
    };
    const checkpoints = { commit: vi.fn(async (_lease: unknown, _mission: string,
        _repository: string, version: bigint, _bytes: Uint8Array) => version + 1n) };
    const sealed = vi.fn(async (bytes: Uint8Array) => bytes);
    const composition = {
        input: { request, approval, mission, scope },
        policy,
        adapters: {
            runner: new ProductionMissionRunner(state, runtime),
            admission, trust, checkpoints, sealCheckpoint: sealed
        }
    };
    return { root, composition, state, vm, api, reserve, issued, revoked, sealed, checkpoints, fixtureApproval };
}

describe("MB-03 composed hosted Playbook Codex execution", () => {
    it.each(["published", "A1 state relay", "lost source fence", "corrupt archive", "wrong job", "wrong writer", "ordinary namespace",
        "ordinary journal", "wrong broker origin", "unverified durable state", "ordinary approval",
        "rehearsal approval in mission mode", "malformed writer grant", "wrong writer installation",
        "writer installation changes before publication", "fixture becomes public", "lost provision acknowledgment", "lost draft acknowledgment",
        "PRs disabled before admission", "PRs disabled after worker", "previous draft", "base already moved", "base moves before publication"
    ] as const)("checks the disposable publication handoff: %s", async scenario => {
        const a1 = scenario === "A1 state relay";
        let transitions = 0;
        const f = fixture("MB03-MISSION-001", a1 ? (path, ns) => {
            GenesisStateRepository.createDisposable(path, ns);
            let bytes = readFileSync(path, "utf8"), version = 1;
            return new GenesisStateRepository(path, ns, {managedRemote:true, versionedObject:{
                read: () => ({generation:String(version), bytes}),
                replace(expected, next) {
                    expect(expected).toBe(String(version));
                    // reconcileQueue initially prepares this fixture's seed.
                    if (JSON.parse(bytes).missionQueue?.length) { checkStateTransition(bytes, next); transitions++; }
                    bytes = next; version++;
                }
            }});
        } : GenesisStateRepository.createDisposable, false,
            rehearsalOutput.content, scenario !== "ordinary namespace", false,
            a1 ? "1de355a4-a25a-44bd-8086-ba546b5613b0" : undefined);
        const { input, adapters } = f.composition;
        const admission = { ...adapters.admission, durableStateVerified: vi.fn(async () => scenario !== "unverified durable state") };
        const approval = f.fixtureApproval({ ...input.approval.payload, schema: "pbos.hosted-disposable-rehearsal.v1",
            scopeDigest: hostedRehearsalScopeDigest(input.scope, "mb03-rehearsal-" + input.approval.payload.nonce, rehearsalOutput.writerBotId) });
        const live = new Set<Awaited<ReturnType<typeof adapters.admission.acquireFencedLease>>>();
        vi.mocked(adapters.admission.acquireFencedLease).mockImplementation(async (resource, ownerId) => {
            const lease = { resource, ownerId, fencingToken: resource.includes("mb03-staging-rehearsal") ? 2n : 1n };
            live.add(lease);
            return lease;
        });
        vi.mocked(adapters.admission.assertFencedLease).mockImplementation(async lease => live.has(lease));
        vi.mocked(adapters.admission.releaseFencedLease).mockImplementation(async lease => { live.delete(lease); });
        const github = rehearsalGithub(scenario === "lost draft acknowledgment", `pbos/rehearsal/${input.approval.payload.nonce}/full`);
        let installationReads = 0;
        const githubRequest: typeof fetch = async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (path === "/installation/repositories") {
                expect(init?.method).toBe("GET");
                installationReads++;
                if (installationReads === 1) {
                    expect(admission.recordApprovalNonce).not.toHaveBeenCalled();
                    expect(f.api.create).not.toHaveBeenCalled();
                    expect(live.size).toBe(0);
                } else {
                    expect(live.size).toBe(2);
                }
                if (scenario === "fixture becomes public" && installationReads === 2) {
                    return Response.json({ total_count: 1, repositories: [{ ...fixtureRepo, private: false }] });
                }
                if (scenario === "wrong writer installation" ||
                    (scenario === "writer installation changes before publication" && installationReads === 2)) {
                    return Response.json({ total_count: 0, repositories: [] });
                }
            }
            if (path === "/repos/" + fixtureRepo.full_name && (scenario === "PRs disabled before admission" ||
                (scenario === "PRs disabled after worker" && installationReads === 2))) {
                return Response.json({...fixtureRepo, archived: false, disabled: false, default_branch: "main", has_pull_requests: false});
            }
            if (path.endsWith("/git/matching-refs/heads/pbos")) {
                expect(init?.method).toBe("GET");
                expect(live.size).toBe(0);
                return Response.json([]);
            }
            if (path.endsWith("/pulls") && init?.method === "GET" && scenario === "previous draft") {
                return Response.json([{ number: 6, state: "closed" }]);
            }
            if (path.endsWith("/git/ref/heads/rehearsal/v2") && (scenario === "base already moved" ||
                (scenario === "base moves before publication" && installationReads === 2))) {
                return Response.json({ref: "refs/heads/rehearsal/v2", object: {type: "commit", sha: "a".repeat(40)}});
            }
            return github.request(url, init);
        };
        if (scenario === "lost provision acknowledgment") {
            vi.mocked(f.api.create).mockImplementationOnce(async options => {
                f.vm.name = options?.name ?? "";
                throw Error("fixture lost sandbox creation acknowledgment");
            });
        }
        const journalHttp = vi.fn<typeof fetch>(async (url, init) => {
            const endpoint = new URL(String(url));
            expect(endpoint.pathname).toContain("/b/" + routes.rehearsalJournalBucket);
            if (init?.method === "GET") return Response.json({
                retentionPolicy: { isLocked: true, retentionPeriod: "31536000" },
                iamConfiguration: { publicAccessPrevention: "enforced", uniformBucketLevelAccess: { enabled: true } }
            });
            expect(init?.method).toBe("POST");
            expect(endpoint.searchParams.get("ifGenerationMatch")).toBe("0");
            return Response.json({ kind: "storage#object", bucket: routes.rehearsalJournalBucket,
                name: endpoint.searchParams.get("name"), generation: "1" });
        });
        const journal = new GcsRemoteDispatchJournal(
            scenario === "ordinary journal" ? routes.missionJournalBucket : routes.rehearsalJournalBucket,
            async () => "fixture-journal-token", journalHttp, a1 ? async () => true : undefined, a1 ? async () => "1" : undefined);
        const modelOrigin = f.composition.policy.modelLeases.modelOrigin;
        const adminCredential = "fixture-model-admin".repeat(3);
        const upstream = vi.fn<typeof fetch>();
        const broker = new CodexModelLeaseBroker({ modelOrigin, model: f.composition.policy.model,
            adminCredential, openAiCredential: "fixture-upstream-credential" }, upstream);
        const modelHttp = vi.fn<typeof fetch>(async (url, init) => broker.administer(new Request(url, init)));
        const modelLeases = new HttpsModelLeaseIssuer("https://broker-admin.example.invalid",
            scenario === "wrong broker origin" ? "https://other-broker.example.invalid" : modelOrigin,
            async () => adminCredential, modelHttp);
        const readEvidence = vi.fn(async (digest: string) => {
            expect(f.checkpoints.commit).toHaveBeenCalledOnce();
            expect(live.size).toBe(1);
            const archive = adapters.trust.archive.readBytes(digest);
            if (scenario === "lost source fence") live.clear();
            return scenario === "corrupt archive" ? Buffer.concat([archive, Buffer.from("x")]) : archive;
        });
        const publication = {
            ...rehearsalOutput,
            execution: scenario === "wrong job" ? rehearsalOutput.execution.replaceAll("playbook-rehearsal", "playbook-codex") : rehearsalOutput.execution,
            writerBotId: scenario === "wrong writer" ? rehearsalOutput.writerBotId + 1 : rehearsalOutput.writerBotId,
            executionStartedAt: Date.now(), writerGrant: scenario === "malformed writer grant" ? "{}" : rehearsalGrant(),
            readEvidence, journal, modelLeases
        };
        const approved = { ...f.composition, input: { ...input, approval }, adapters: { ...adapters, admission } };
        if (scenario === "rehearsal approval in mission mode") {
            await expect(executeHostedPlaybookCodexMission(approved as unknown as typeof f.composition, f.api))
                .rejects.toThrow("exact reviewed authority");
        } else {
            const candidate = scenario === "ordinary approval" ? f.composition as unknown as typeof approved : approved;
            const result = executeHostedPlaybookCodexRehearsal(candidate, publication, f.api, githubRequest);
            if (a1 || scenario === "published" || scenario === "lost draft acknowledgment") {
                const expectedDraft = scenario === "lost draft acknowledgment"
                    ? { number: 7, creationAcknowledgment: "RECOVERED_BY_READ_BACK" } : { number: 7 };
                await expect(result).resolves.toMatchObject({ draft: expectedDraft,
                    sequence: { stopReason: "INDEPENDENT_VERIFICATION_REQUIRED", runs: [expect.objectContaining({ status: "PAUSED" })] } });
                expect(github.writes).toHaveLength(3);
                if (a1) expect(transitions).toBeGreaterThan(1);
                expect(journalHttp.mock.calls.map(([, init]) => init?.method)).toEqual(a1 ? [] : ["GET", "POST"]);
                expect(modelHttp).toHaveBeenCalledTimes(2);
                const brokerLease = JSON.parse(String(modelHttp.mock.calls[0][1]?.body));
                expect(brokerLease).toMatchObject({ maxResponses: 3, toolChoicePolicy: "worker", bindingDigest: expect.stringMatching(/^[a-f0-9]{64}$/) });
                expect((await result).modelBindingSha256).toBe(brokerLease.bindingDigest);
                expect(String(modelHttp.mock.calls[1][0])).toMatch(/\/revoke$/);
                expect(upstream).not.toHaveBeenCalled();
                expect(f.reserve).not.toHaveBeenCalled();
                expect(f.issued).not.toHaveBeenCalled();
                const [destination, source] = vi.mocked(adapters.admission.releaseFencedLease).mock.calls.map(([lease]) => lease);
                const checkpointId = "MB03-MISSION-001:rehearsal:" + input.mission.attemptId;
                expect(destination.resource).toBe("pbos:mission:sgwalton87/mb03-staging-rehearsal:MB03-MISSION-001");
                expect(source.resource).toBe("pbos:mission:sgwalton87/playbook-platform:" + checkpointId);
                expect(destination.ownerId).toBe(source.ownerId);
                expect(f.checkpoints.commit).toHaveBeenCalledWith(source, checkpointId, input.mission.repository, 0n, expect.any(Uint8Array));
                expect(installationReads).toBe(2);
                expect(live.size).toBe(0);
                return;
            }
            if (scenario === "lost provision acknowledgment") {
                await expect(result).rejects.toThrow(/fixture lost sandbox creation acknowledgment.*Verified worker disposal [a-f0-9]{64}/);
                const [digest] = readdirSync(join(f.root, "archive"));
                expect(adapters.trust.archive.read(digest)).toMatchObject({
                    schema: "pbos.mb03.failed-provision-disposal.v1",
                    binding: { mission: { attemptId: input.mission.attemptId } },
                    disposal: { payload: { sandboxId: "sandbox-isolated-fixture", status: "STOPPED_AND_REVOKED" } }
                });
                expect(f.api.get).toHaveBeenCalledOnce();
                expect(f.vm.stop).toHaveBeenCalledOnce();
                expect(modelHttp).not.toHaveBeenCalled();
                expect(f.checkpoints.commit).not.toHaveBeenCalled();
                expect(github.writes).toEqual([]);
                expect(live.size).toBe(0);
                return;
            }
            await expect(result).rejects.toThrow();
        }
        expect(github.writes).toEqual([]);
        if (scenario === "lost source fence" || scenario === "corrupt archive" ||
            scenario === "writer installation changes before publication" || scenario === "fixture becomes public" || scenario === "PRs disabled after worker" || scenario === "base moves before publication") {
            expect(readEvidence).toHaveBeenCalledOnce();
            expect(f.checkpoints.commit).toHaveBeenCalledOnce();
            if (scenario === "writer installation changes before publication" || scenario === "fixture becomes public" || scenario === "PRs disabled after worker" || scenario === "base moves before publication") {
                expect(installationReads).toBe(2);
            }
        } else {
            expect(journalHttp).not.toHaveBeenCalled();
            expect(modelHttp).not.toHaveBeenCalled();
            expect(readEvidence).not.toHaveBeenCalled();
            expect(admission.recordApprovalNonce).not.toHaveBeenCalled();
            expect(f.api.create).not.toHaveBeenCalled();
        }
        expect(live.size).toBe(0);
    });

    it("rejects an ordinary hosted checkpoint and archive at the disposable publication boundary", async () => {
        const content = "# Disposable MB-03 worker edit verified\n";
        const f = fixture("MB03-MISSION-001", GenesisStateRepository.createDisposable, false, content);
        const provision = vi.spyOn(VercelPlaybookProvider.prototype, "provision");
        const executionStartedAt = Date.now();
        const result = await executeHostedPlaybookCodexMission(f.composition, f.api);
        expect(result.stopReason).toBe("INDEPENDENT_VERIFICATION_REQUIRED");
        expect(provision).toHaveBeenCalledOnce();
        expect(f.checkpoints.commit).toHaveBeenCalledOnce();
        expect(f.checkpoints.commit.mock.calls[0][1]).toBe("MB03-MISSION-001");
        const checkpoint = Buffer.from(f.checkpoints.commit.mock.calls[0][4]);
        const digest = JSON.parse(checkpoint.toString("utf8")).remoteEvidenceDigest;
        expect(result.runs[0].evidenceIds).toContain(digest);
        const archive = readFileSync(join(f.root, "archive", digest));
        const context = {
            execution: "projects/fixture/locations/us-west1/jobs/rehearsal/executions/rehearsal-simulated",
            executionStartedAt, executionAttemptNonce: f.composition.input.approval.payload.nonce,
            writerBotId: 1, checkpointSha256: createHash("sha256").update(checkpoint).digest("hex"),
            binding: provision.mock.calls[0][0], trust: f.composition.adapters.trust
        };
        expect(() => verifyRehearsalWorkerOutput(context, checkpoint, archive)).toThrow("attempt or state namespace mismatch");
    });

    it.each(["success", "base drift", "existing draft", "lost fence", "wrong nonce", "used slot", "cleanup failed",
        "provision rejected and VM stopped", "provision and cleanup failed", "draft acknowledgment lost"])(
        "rehearses the terminal successor through %s", async scenario => {
            const d = reviewed.decision;
            const f = fixture("MB03-MISSION-001", undefined, true);
            const checkout = process.env.PBOS_MB03_OFFLINE_PLAYBOOK_CHECKOUT;
            if (scenario === "success" && checkout) {
                f.vm.runCommand.mockImplementation(exactPlaybookCollector(f.root, checkout, d.originalSource, d.path, d.beforeBlob,
                    f.composition.policy.playbook.after));
            }
            const { request, approval } = f.composition.input;
            const runtime = new ProductionRuntimeService(f.state);
            const admission = f.composition.adapters.admission;
            Object.assign(admission, { durableStateVerified: async () => true });
            const run = runtime.begin({ ...request, runId: d.runId, mission: f.state.missionQueue(request.systemId)[0].title,
                objective: "fixture", rationale: "terminal fixture", disposableAttempt: {
                    namespace: admission.disposableNamespace, attemptId: approval.payload.nonce, missionId: d.missionId,
                    approvalDigest: createHash("sha256").update(approval.signatureBase64).digest("hex"),
                    scopeDigest: approval.payload.scopeDigest } });
            runtime.transition(run.runId, "QUEUED", "fixture");
            runtime.transition(run.runId, "STARTING", "fixture");
            runtime.transition(run.runId, "FAILED", "historical fixture");
            f.state.saveMissionQueue(f.state.missionQueue(request.systemId).map(q =>
                ({...q, status: "BLOCKED", blockedRunId: run.runId})), request.systemId);
            const previous = readFileSync(join(f.root, "state.json"));
            const signed = f.fixtureApproval(makeSuccessorPayload());
            if (scenario === "lost fence") vi.mocked(admission.assertFencedLease).mockResolvedValue(false);
            if (scenario === "cleanup failed") f.vm.stop.mockRejectedValue(Error("test stop unavailable"));
            const provisionRejected = scenario === "provision and cleanup failed" || scenario === "provision rejected and VM stopped";
            if (provisionRejected) f.vm.image = "wrong-image";
            if (scenario === "provision and cleanup failed") {
                f.vm.stop.mockRejectedValue(Error("fixture stop unavailable"));
                vi.mocked(admission.releaseFencedLease).mockRejectedValue(Error("fixture lease release unavailable"));
            }
            f.sealed.mockImplementation(checkpointSealer(randomBytes(32).toString("base64")));
            const github = new GitHubAppPlaybookPrApi("fixture", () => { throw Error("unexpected GitHub request"); });
            let branch: string | undefined;
            const head = "c".repeat(40);
            vi.spyOn(github, "getBranchSha").mockImplementation(async (_, ref) => {
                if (ref === "main") return scenario === "base drift" ? head : d.candidatePublicationBase;
                if (branch) return branch;
                throw Error("GITHUB_BRANCH_NOT_FOUND");
            });
            const trees = vi.spyOn(github, "assertCommitTree").mockResolvedValue(undefined);
            vi.spyOn(github, "assertUnpublished").mockImplementation(async () => {
                if (scenario === "existing draft") throw Error("SUCCESSOR_PUBLICATION_EXISTS_OR_UNKNOWN");
            });
            vi.spyOn(github, "getTrackedFileBlob").mockResolvedValue(d.beforeBlob);
            vi.spyOn(github, "findPullRequest").mockResolvedValue(null);
            vi.spyOn(github, "assertSingleTrackedEdit").mockResolvedValue(undefined);
            vi.spyOn(github, "createBranch").mockImplementation(async (_, __, from) => { branch = from; });
            vi.spyOn(github, "updateTrackedFile").mockImplementation(async input => {
                expect(createHash("sha256").update(input.content).digest("hex")).toBe(d.contentSha256);
                branch = head;
                return head;
            });
            const createdDrafts: number[] = [];
            const draft = vi.spyOn(github, "createPullRequest").mockImplementation(async () => {
                createdDrafts.push(1);
                if (scenario === "draft acknowledgment lost") throw Error("fixture PR response lost");
                return { number: 1, url: "https://github.com/sgwalton87/playbook-platform/pull/1",
                    baseSha: d.candidatePublicationBase, headSha: head };
            });
            const claim = vi.fn(async () => {
                if (scenario === "used slot") throw Error("fixture existing child");
                return "123";
            });
            const execute = executeTerminalSuccessor(f.composition, signed, scenario === "wrong nonce" ? randomUUID() : signed.payload.nonce,
                github, {claimMission001Continuation: claim}, async () => {}, "pbos-mb03-playbook-codex-fixture", f.api);
            if (scenario === "success") {
                const receipt = await execute;
                expect(receipt).toMatchObject({ executionName: "pbos-mb03-playbook-codex-fixture", draft: { headSha: head }, certificationGranted: false,
                    originalGeneration: d.reservationGeneration, parentGeneration: d.predecessorGeneration, nonce: signed.payload.nonce });
                expect(f.composition.adapters.trust.archive.read(receipt.workerEvidenceSha256)).toMatchObject({
                    binding: {mission: {attemptId: signed.payload.nonce}}, manifest: [{path:d.path, digest:d.contentSha256}]
                });
                const archived = f.composition.adapters.trust.archive.read(receipt.workerEvidenceSha256) as Parameters<typeof verifySuccessorWorkerEvidence>[0];
                const readBack = (record: typeof archived) => verifySuccessorWorkerEvidence(record, signed.payload.nonce,
                    admission.trustedPublicKeyPem, f.composition.adapters.trust,
                    { ...f.composition.input.mission, attemptId: signed.payload.nonce }, Date.parse(signed.payload.issuedAt), Date.now());
                expect(readBack(archived).status).toBe("STOPPED_AND_REVOKED");
                expect(() => readBack({...archived, disposal: {...archived.disposal, signature: "00".repeat(64)}})).toThrow();
                expect(() => readBack({...archived, manifest: [{path: d.path, digest: "0".repeat(64)}]})).toThrow();
                expect(trees).toHaveBeenCalledWith(d.repository, head, d.expectedHeadTree);
                expect(f.checkpoints.commit).toHaveBeenCalledOnce();
                expect(draft).toHaveBeenCalledOnce();
            } else if (provisionRejected) {
                if (scenario === "provision rejected and VM stopped") {
                    await expect(execute).rejects.toThrow(/Sandbox provisioning rejected: IMAGE/);
                    const files = readdirSync(join(f.root, "archive"));
                    expect(files).toHaveLength(1);
                    expect(f.composition.adapters.trust.archive.read(files[0])).toMatchObject({
                        schema: "pbos.mb03.failed-provision-disposal.v1",
                        binding: { mission: { attemptId: signed.payload.nonce } },
                        disposal: { payload: { sandboxId: "sandbox-isolated-fixture", status: "STOPPED_AND_REVOKED" } }
                    });
                } else {
                    await expect(execute).rejects.toThrow(/Sandbox provisioning rejected: IMAGE.*worker cleanup.*lease release/i);
                    expect(readdirSync(join(f.root, "archive"))).toEqual([]);
                }
                expect(f.vm.runCommand).not.toHaveBeenCalled();
                expect(f.issued).not.toHaveBeenCalled();
                expect(f.checkpoints.commit).not.toHaveBeenCalled();
                expect(draft).not.toHaveBeenCalled();
            } else if (scenario === "draft acknowledgment lost") {
                await expect(execute).rejects.toThrow("fixture PR response lost");
                expect(f.checkpoints.commit).toHaveBeenCalledOnce();
                expect(createdDrafts).toEqual([1]);
                expect(branch).toBe(head);
            } else {
                await expect(execute).rejects.toThrow();
                expect(draft).not.toHaveBeenCalled();
                expect(f.checkpoints.commit).not.toHaveBeenCalled();
            }
            const modelIssued = scenario === "success" || scenario === "cleanup failed" || scenario === "draft acknowledgment lost";
            const booted = modelIssued || provisionRejected;
            expect(f.api.create).toHaveBeenCalledTimes(booted ? 1 : 0);
            expect(f.vm.stop).toHaveBeenCalledTimes(booted ? 1 : 0);
            expect(f.revoked).toHaveBeenCalledTimes(modelIssued ? 1 : 0);
            expect(claim).toHaveBeenCalledTimes(booted || scenario === "used slot" ? 1 : 0);
            expect(f.reserve).not.toHaveBeenCalled();
            expect(readFileSync(join(f.root, "state.json"))).toEqual(previous);
        });
    it("passes the plan-ready state write under 429 throttling and hands off exactly once", async () => {
        let injected = false;
        const f = fixture("MB03-MISSION-001", (path, namespace) => {
            GenesisStateRepository.createDisposable(path, namespace);
            let current = { bytes: readFileSync(path, "utf8"), generation: "1" };
            return new GenesisStateRepository(path, namespace, { managedRemote: true, versionedObject: {
                read: () => current,
                replace(expected, bytes) {
                    const previous = JSON.parse(current.bytes);
                    const throttle = !injected && previous.productionRuns?.[0]?.status === "RUNNING" &&
                        previous.productionEvents?.at(-1)?.type === "EXECUTION_PLAN_READY";
                    const reply = execFileSync(process.execPath, [join(__dirname, "fixtures/throttled-state-replace.cjs")], {
                        input: JSON.stringify({ current, expected, bytes, throttle }), encoding: "utf8"
                    });
                    const receipt = JSON.parse(reply);
                    current = receipt.current;
                    if (receipt.throttled) injected = true;
                }
            } });
        });
        const result = await executeHostedPlaybookCodexMission(f.composition, f.api);
        expect(injected).toBe(true);
        expect(f.composition.adapters.admission.recordApprovalNonce).toHaveBeenCalledOnce();
        expect(f.reserve).toHaveBeenCalledOnce();
        expect(f.api.create).toHaveBeenCalledOnce();
        expect(f.checkpoints.commit).toHaveBeenCalledOnce();
        expect(f.state.executionLeases().at(-1)?.status).toBe("RELEASED");
        expect(result.stopReason).toBe("INDEPENDENT_VERIFICATION_REQUIRED");
    }, 45_000);
    it("reopens a plan-ready interruption without spending another nonce or starting a worker", async () => {
        let stateFile = "";
        let saved = { bytes: "", generation: "1" };
        let interrupted = false;
        const open = (path: string, namespace: string) => new GenesisStateRepository(path, namespace, {
            managedRemote: true, versionedObject: {
                read: () => saved,
                replace(expected, bytes) {
                    if (expected !== saved.generation) throw Error("stale fixture generation");
                    const state = JSON.parse(saved.bytes);
                    if (state.productionRuns?.[0]?.status === "RUNNING" &&
                        state.productionEvents?.at(-1)?.type === "EXECUTION_PLAN_READY") {
                        interrupted = true;
                        throw Error("fixture controller stopped after plan persistence");
                    }
                    saved = { bytes, generation: String(Number(expected) + 1) };
                }
            }
        });
        const f = fixture("MB03-MISSION-001", (path, namespace) => {
            GenesisStateRepository.createDisposable(path, namespace);
            stateFile = path;
            saved.bytes = readFileSync(path, "utf8");
            return open(path, namespace);
        });
        await expect(executeHostedPlaybookCodexMission(f.composition, f.api)).rejects.toThrow("after plan persistence");
        expect(interrupted).toBe(true);
        const beforeRestart = { ...saved };
        const admission = f.composition.adapters.admission;
        expect(admission.recordApprovalNonce).toHaveBeenCalledOnce();
        const reopened = open(stateFile, admission.disposableNamespace);
        f.composition.adapters.runner = new ProductionMissionRunner(reopened);
        await expect(executeHostedPlaybookCodexMission(f.composition, f.api)).rejects.toThrow("active run or lease");
        expect(saved).toEqual(beforeRestart);
        expect(f.reserve).not.toHaveBeenCalled();
        expect(f.api.create).not.toHaveBeenCalled();
        expect(admission.recordApprovalNonce).toHaveBeenCalledOnce();
    });

    it("recovers the killed controller through verified worker output and one draft after a lost acknowledgment", async () => {
        const f = fixture("MB03-MISSION-001");
        const { request, approval, scope } = f.composition.input;
        const admission = f.composition.adapters.admission;
        const child = spawnSync(process.execPath, [
            "--import", require.resolve("tsx"), join(__dirname, "fixtures/interrupt-hosted-controller.ts")
        ], {
            cwd: f.root, encoding: "utf8", timeout: 15_000, env: { PATH: process.env.PATH },
            input: JSON.stringify({ request, approval, scope, publicKey: admission.trustedPublicKeyPem })
        });
        expect(child.error).toBeUndefined();
        expect(child.signal, child.stderr).toBe("SIGKILL");
        const file = join(f.root, "state.json");
        const before = readFileSync(file);
        const reopened = new GenesisStateRepository(file, admission.disposableNamespace);
        const runs = reopened.productionRuns();
        expect(runs).toHaveLength(1);
        const [run] = runs;
        expect(run).toMatchObject({ status: "RUNNING", disposableAttempt: { attemptId: approval.payload.nonce } });
        expect(reopened.productionEvents(run.runId).at(-1)?.type).toBe("EXECUTION_PLAN_READY");
        expect(reopened.executionLeases()).toHaveLength(1);
        expect(reopened.executionLeases()[0]).toMatchObject({ runId: run.runId, processId: child.pid, status: "ACTIVE" });
        expect(inspectMb03Recovery(reopened, run.runId)).toMatchObject({ lease: "EXPIRED", phase: "HOSTED_JOURNAL_REQUIRED" });

        const runner = new ProductionMissionRunner(reopened);
        const fresh = f.fixtureApproval({ ...approval.payload, nonce: randomUUID() });
        for (const envelope of [approval, fresh]) {
            const result = runHostedApprovedMission(runner,
                { ...request, authorizationArtifactId: "hosted-approval:" + envelope.payload.nonce },
                envelope, admission, scope, () => { throw Error("Unexpected worker selection"); });
            await expect(result).rejects.toThrow("already has an active run or lease");
        }
        expect(admission.acquireFencedLease).not.toHaveBeenCalled();
        expect(admission.recordApprovalNonce).not.toHaveBeenCalled();
        expect(readFileSync(join(f.root, "nonce.fixture"), "utf8")).toBe(approval.payload.nonce);
        expect(existsSync(join(f.root, "worker-started.fixture"))).toBe(false);
        expect(readFileSync(file).equals(before)).toBe(true);

        // Advance wall time only. The consumed signature is now historical;
        // a current recovery signature must independently authorize the same run.
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(Date.parse(approval.payload.expiresAt) + 1_000);
        const window = { issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString() };
        const old = reopened.executionLeases()[0];
        const pin = { runId: run.runId, missionId: approval.payload.missionId, repository: run.repository,
            commit: run.startingCommit, nonce: approval.payload.nonce, scopeDigest: approval.payload.scopeDigest,
            oldLeaseId: old.leaseId, stateGeneration: "71", lockGeneration: "72",
            stateSha256: createHash("sha256").update(before).digest("hex") };
        const owner = { pid: process.pid, host: hostname(), now: new Date(), expiresAt: new Date(Date.now() + 30_000),
            fence: { ownerId: randomUUID(), resource: "pbos:mission:" + run.repository + ":" + pin.missionId, fencingToken: 2n } };
        const observations = { terminatedController: child.signal === "SIGKILL", journal: "absent" as const,
            checkpointCount: 0, consumedNonce: readFileSync(join(f.root, "nonce.fixture"), "utf8"), fenceCurrent: true };
        for (const journal of ["reserved", "unknown"] as const) {
            expect(() => preparePlanReadyLeaseHandoff(before.toString(), pin, owner, { ...observations, journal }))
                .toThrow("RECOVERY_EXTERNAL_EVIDENCE");
        }
        for (const changed of [{ fenceCurrent: false }, { terminatedController: false }, { checkpointCount: 1 }]) {
            expect(() => preparePlanReadyLeaseHandoff(before.toString(), pin, owner, { ...observations, ...changed }))
                .toThrow("RECOVERY_EXTERNAL_EVIDENCE");
        }
        for (const changed of [{ nonce: randomUUID() }, { stateSha256: "0".repeat(64) },
            { oldLeaseId: randomUUID() }, { commit: "b".repeat(40) }]) {
            expect(() => preparePlanReadyLeaseHandoff(before.toString(), { ...pin, ...changed }, owner, observations)).toThrow(/RECOVERY_/);
        }
        const scratch = orphan(before.toString());
        const execution = { name: "projects/pbos-genesis-staging/locations/us-west1/jobs/pbos-mb03-playbook-codex/executions/pbos-mb03-playbook-codex-fixture", uid: randomUUID() };
        const review = { pin, execution };
        const terminal = { ...execution, job: "pbos-mb03-playbook-codex", taskCount: 1, failedCount: 1,
            completionTime: owner.now.toISOString(), conditions: [{ type: "Completed", state: "CONDITION_FAILED" }] };
        const http = vi.fn(async () => Response.json(terminal));
        const dbResult = { consumed: true, checkpoint_absent: true, fence_matches: true };
        const query = vi.fn(async () => ({ rows: [dbResult] }));
        const reads = { accessToken: async () => "fixture", http, journal: { assertUnreserved: vi.fn(async () => {}) },
            db: { query } as unknown as NeonLeaseSql, readPinnedPair: () => scratch.inspect() };
        await expect(inspectHostedPlanReady(reads, review)).resolves.toMatchObject({
            status: "PLAN_READY_CHECKPOINT_OBSERVED", runId: run.runId, leaseAcquired: false, missionExecutionAuthorized: false
        });
        expect(query.mock.lastCall).toEqual([expect.stringContaining("NOT EXISTS(SELECT 1 FROM pbos_runner.execution_lease"),
            [pin.nonce, pin.missionId, owner.fence.resource]]);
        for (const changed of [{ uid: randomUUID() }, { reconciling: true }, { runningCount: 1 },
            { completionTime: null }, { conditions: [{ type: "Completed", state: "CONDITION_PENDING" }] }]) {
            http.mockResolvedValueOnce(Response.json({ ...terminal, ...changed }));
            await expect(prepareHostedPlanReadyHandoff(reads, owner.fence, review)).rejects.toThrow("RECOVERY_EXECUTION_NOT_TERMINAL");
        }
        http.mockResolvedValueOnce(new Response(null, { status: 403 }));
        await expect(inspectHostedPlanReady(reads, review)).rejects.toThrow("RECOVERY_EXECUTION_HTTP_403");
        for (const changed of [{ consumed: false }, { checkpoint_absent: false }, { fence_matches: false }]) {
            query.mockResolvedValueOnce({ rows: [{ ...dbResult, ...changed }] });
            await expect(prepareHostedPlanReadyHandoff(reads, owner.fence, review)).rejects.toThrow("RECOVERY_NEON_LINEAGE");
        }
        reads.journal.assertUnreserved.mockRejectedValueOnce(Error("RECOVERY_DISPATCH_RESERVED"));
        await expect(prepareHostedPlanReadyHandoff(reads, owner.fence, review)).rejects.toThrow("RECOVERY_DISPATCH_RESERVED");
        expect(scratch.http.mock.calls.every(([, options]) => options.method === "GET")).toBe(true);
        vi.stubEnv("CLOUD_RUN_JOB", "pbos-mb03-playbook-codex");
        vi.stubEnv("CLOUD_RUN_TASK_COUNT", "1");
        vi.stubEnv("CLOUD_RUN_TASK_INDEX", "0");
        vi.stubEnv("CLOUD_RUN_TASK_ATTEMPT", "0");
        vi.stubEnv("CLOUD_RUN_EXECUTION", "pbos-mb03-playbook-codex-fixture");
        await expect(prepareHostedPlanReadyHandoff(reads, owner.fence, review)).rejects.toThrow("RECOVERY_SAME_EXECUTION");
        vi.stubEnv("CLOUD_RUN_EXECUTION", "another-job-123");
        await expect(prepareHostedPlanReadyHandoff(reads, owner.fence, review)).rejects.toThrow("RECOVERY_EXECUTION_IDENTITY");
        vi.stubEnv("CLOUD_RUN_EXECUTION", "pbos-mb03-playbook-codex-new");
        const prepared = await prepareHostedPlanReadyHandoff(reads, owner.fence, review);
        expect(prepared.lease.host).toBe("cloud-run:pbos-mb03-playbook-codex-new");

        // Simulate containers reusing both the legacy host and PID, without
        // changing the interrupted child fixture used by the rest of this test.
        const collision = JSON.parse(before.toString());
        collision.executionLeases[0].processId = process.pid;
        const samePidBytes = JSON.stringify(collision);
        const samePidPin = { ...pin, stateSha256: createHash("sha256").update(samePidBytes).digest("hex") };
        expect(() => preparePlanReadyLeaseHandoff(samePidBytes, samePidPin, owner, observations))
            .toThrow("RECOVERY_NEW_LEASE_SAME_PROCESS");
        for (const [candidate, reason] of [
            [{ ...owner, host: "" }, "RECOVERY_NEW_LEASE_PROCESS"],
            [{ ...owner, fence: { ...owner.fence, fencingToken: 0n } }, "RECOVERY_NEW_LEASE_FENCE"],
            [{ ...owner, expiresAt: new Date(NaN) }, "RECOVERY_NEW_LEASE_LIFETIME"],
            [{ ...owner, expiresAt: new Date(+owner.now + 300_001) }, "RECOVERY_NEW_LEASE_LIFETIME"]
        ] as const) {
            expect(() => preparePlanReadyLeaseHandoff(before.toString(), pin, candidate, observations)).toThrow(reason);
        }
        const reused = await prepareHostedPlanReadyHandoff({ ...reads,
            readPinnedPair: async () => ({ generation: pin.stateGeneration, bytes: samePidBytes })
        }, owner.fence, { ...review, pin: samePidPin });
        expect(reused.lease).toMatchObject({ host: prepared.lease.host, processId: process.pid });

        expect(query.mock.lastCall).toEqual([expect.stringContaining("owner_id=$4::uuid AND fencing_token=$5::bigint"),
            [pin.nonce, pin.missionId, owner.fence.resource, owner.fence.ownerId, owner.fence.fencingToken.toString()]]);
        const receipt = await scratch.transfer(prepared.bytes);
        const readback = await scratch.call("read");
        expect(readback).toEqual({ generation: receipt.generation, bytes: prepared.bytes });
        await expect(scratch.transfer(prepared.bytes)).rejects.toThrow("STATE_RECOVERY_PIN");
        // Reopen the verified scratch bytes through the repository used by the replacement owner.
        writeFileSync(file, readback.bytes);
        const recovered = new GenesisStateRepository(file, admission.disposableNamespace);
        expect(recovered.productionRuns()).toEqual(runs);
        expect(recovered.productionEvents(run.runId)).toEqual(JSON.parse(before.toString()).productionEvents);
        expect(recovered.executionLeases()).toEqual([{ ...old, status: "STALE", releaseMethod: "RECOVERED" }, prepared.lease]);
        expect(() => recovered.renewDisposableLease(run.runId, old.host, child.pid!, owner.now,
            owner.expiresAt.toISOString(), old.leaseId)).toThrow(/lost or expired/);
        expect(() => recovered.renewDisposableLease(run.runId, old.host, owner.pid, owner.now,
            owner.expiresAt.toISOString(), prepared.lease.leaseId)).toThrow(/lost or expired/);
        expect(recovered.renewDisposableLease(run.runId, prepared.lease.host, owner.pid, owner.now,
            owner.expiresAt.toISOString(), prepared.lease.leaseId).runId).toBe(run.runId);
        expect(readFileSync(join(f.root, "nonce.fixture"), "utf8")).toBe(pin.nonce);
        expect(existsSync(join(f.root, "worker-started.fixture"))).toBe(false);

        // Re-enter through the normal hosted composition after verified scratch handoff.
        // A transferred lease alone must never admit a second run or consume a fresh nonce.
        f.composition.adapters.runner = new ProductionMissionRunner(recovered);
        const snapshotAfterHandoff = readFileSync(file);
        for (const envelope of [approval, f.fixtureApproval({ ...fresh.payload, ...window })]) {
            const nonce = envelope.payload.nonce;
            const target = f.composition.policy.playbook;
            const mission = createRemotePlaybookMission(request.commit, f.composition.policy.workerId,
                admission.disposableNamespace, nonce, target);
            const input = { ...f.composition.input, approval: envelope, mission,
                request: { ...request, authorizationArtifactId: "hosted-approval:" + nonce } };
            await expect(executeHostedPlaybookCodexMission({ ...f.composition, input }, f.api))
                .rejects.toThrow(envelope === approval ? "signature or lineage invalid" : "already has an active run or lease");
        }
        expect(readFileSync(file)).toEqual(snapshotAfterHandoff);
        expect(recovered.productionRuns().map(r => r.runId)).toEqual([pin.runId]);
        expect(admission.acquireFencedLease).not.toHaveBeenCalled();
        expect(admission.recordApprovalNonce).not.toHaveBeenCalled();
        expect(f.reserve).not.toHaveBeenCalled();
        expect(f.api.create).not.toHaveBeenCalled();
        expect(f.checkpoints.commit).not.toHaveBeenCalled();

        const publicationBase = "d".repeat(40);
        const recoveryPayload = { ...approval.payload, ...window, schema: "pbos.hosted-plan-ready-recovery.v1" as const,
            nonce: randomUUID(), scopeDigest: planReadyRecoveryDigest(pin, publicationBase) };
        const recovery = { pin, publicationBase, approval: f.fixtureApproval(recoveryPayload) };
        const adapters = prepareHostedPlaybookCodexMission(f.composition, f.api);
        const readGit = vi.fn(async (url: string | URL | Request) => {
            const route = new URL(String(url)).pathname;
            if (route.endsWith("/git/ref/heads/main")) return Response.json({ref: "refs/heads/main", object: {type: "commit", sha: publicationBase}});
            if (route.endsWith("/git/commits/" + pin.commit) || route.endsWith("/git/commits/" + publicationBase)) {
                return Response.json({sha:route.split("/").at(-1),tree:{sha:"e".repeat(40)},parents:[{sha:pin.commit}]});
            }
            throw Error("Unexpected Git read");
        });
        const branchReads = new GitHubAppPlaybookPrApi("fixture", readGit);
        const resume = (auth = recovery, fence = owner.fence) => continueHostedRemoteWorkerMission(f.composition.input,
            adapters, auth, fence, branchReads);
        await expect(resume({ ...recovery, publicationBase: request.commit })).rejects.toThrow("RECOVERY_AUTHORIZATION");
        await expect(resume({ ...recovery, pin: { ...pin, stateGeneration: "101" } })).rejects.toThrow("RECOVERY_AUTHORIZATION");
        await expect(resume({ ...recovery, approval: f.fixtureApproval({ ...recoveryPayload, nonce: pin.nonce }) }))
            .rejects.toThrow("RECOVERY_AUTHORIZATION");
        await expect(resume({ ...recovery, approval: f.fixtureApproval({ ...recoveryPayload,
            issuedAt: new Date(0).toISOString(), expiresAt: new Date(60_000).toISOString() }) })).rejects.toThrow("RECOVERY_AUTHORIZATION");
        await expect(resume()).rejects.toThrow("RECOVERY_HOST_BINDINGS");
        Object.assign(admission, { durableStateVerified: vi.fn(async () => true) });
        await expect(resume(recovery, { ...owner.fence, fencingToken: 1n })).rejects.toThrow("RECOVERY_FENCE");
        readGit.mockResolvedValueOnce(Response.json({ref: "refs/heads/main", object: {type: "commit", sha: "f".repeat(40)}}));
        await expect(resume()).rejects.toThrow("RECOVERY_PUBLICATION_BASE");
        vi.mocked(admission.assertFencedLease).mockResolvedValueOnce(false);
        await expect(resume()).rejects.toThrow("RECOVERY_FENCE_OR_EXPIRY");
        expect(admission.recordApprovalNonce).not.toHaveBeenCalled();
        vi.mocked(admission.recordApprovalNonce).mockResolvedValueOnce(false);
        await expect(resume()).rejects.toThrow("RECOVERY_NONCE_USED");
        expect(readFileSync(file)).toEqual(snapshotAfterHandoff);
        expect(f.api.create).not.toHaveBeenCalled();
        const result = await verifyPublicationFixture(f, resume, recovery);
        const archive = f.composition.adapters.trust.archive.read(result.runs[0].evidenceIds.find(id => /^[a-f0-9]{64}$/.test(id))!);
        expect(archive).toMatchObject({ recovery, binding: { mission: { attemptId: pin.nonce },
            approvalDigest: createHash("sha256").update(recovery.approval.signatureBase64).digest("hex") } });
        expect(result.runs.map(r => r.runId)).toEqual([pin.runId]);
        expect(recovered.productionRuns()).toHaveLength(1);
        expect(result.runs[0].disposableAttempt).toEqual(run.disposableAttempt);
        expect(recovered.productionStages(pin.runId).find(s => s.type === "EXECUTION")?.inputs).toMatchObject({
            planId: run.executionPlan!.planId, originalNonce: pin.nonce, recoveryNonce: recoveryPayload.nonce, publicationBase });
        await expect(resume()).rejects.toThrow("RECOVERY_CHECKPOINT");
        expect(f.reserve).toHaveBeenCalledOnce();
        expect(admission.acquireFencedLease).not.toHaveBeenCalled();
        expect(admission.recordApprovalNonce).toHaveBeenLastCalledWith(recoveryPayload.nonce, pin.missionId, pin.repository, recoveryPayload.expiresAt);
    }, 20_000);

    it.each(["success", "rotated signer", "retired recovery signer", "wrong system", "replayed approval", "lost fence during transfer", "checkpoint failure",
        "lost checkpoint acknowledgement", "lost fence after checkpoint"] as const)(
        "continues the killed run through the recovery controller with %s", async scenario => {
        const f = fixture("MB03-MISSION-001");
        const { request, approval, scope } = f.composition.input;
        let deps = f.composition.adapters.admission;
        const child = spawnSync(process.execPath, ["--import", require.resolve("tsx"), join(__dirname, "fixtures/interrupt-hosted-controller.ts")], {
            cwd: f.root, encoding: "utf8", timeout: 15000, env: { PATH: process.env.PATH },
            input: JSON.stringify({ request, approval, scope, publicKey: deps.trustedPublicKeyPem })
        });
        expect(child.signal, child.stderr).toBe("SIGKILL");
        const file = join(f.root, "state.json");
        const bytes = readFileSync(file, "utf8");
        const state = new GenesisStateRepository(file, deps.disposableNamespace);
        const [original] = state.productionRuns();
        const [old] = state.executionLeases();
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(Date.parse(approval.payload.expiresAt) + 1000);
        const pin = { runId: original.runId, missionId: approval.payload.missionId, repository: request.repository,
            commit: request.commit, nonce: approval.payload.nonce, scopeDigest: approval.payload.scopeDigest,
            oldLeaseId: old.leaseId, stateGeneration: "71", lockGeneration: "72", stateSha256: createHash("sha256").update(bytes).digest("hex") };
        const base = "d".repeat(40);
        const replacement = generateKeyPairSync("ed25519");
        if (scenario === "rotated signer" || scenario === "retired recovery signer") {
            const archived = deps.trustedPublicKeyPem;
            vi.spyOn(history, "originalPlanReadyPublicKey").mockImplementation((observed, active) => {
                expect(observed).toEqual(pin);
                expect(active).toBe(deps.trustedPublicKeyPem);
                return archived;
            });
            deps = { ...deps, trustedPublicKeyPem: replacement.publicKey.export({ type: "spki", format: "pem" }).toString() };
            f.composition.adapters.admission = deps;
        }
        const recovery = { pin, publicationBase: base, approval: f.fixtureApproval({ ...approval.payload,
            schema: "pbos.hosted-plan-ready-recovery.v1", nonce: randomUUID(), scopeDigest: planReadyRecoveryDigest(pin, base),
            issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60000).toISOString() },
            scenario === "rotated signer" ? replacement.privateKey : undefined) };
        const github = new GitHubAppPlaybookPrApi("fixture");
        const head = "c".repeat(40);
        const pr = { number: 1, url: "https://github.com/sgwalton87/playbook-platform/pull/1", headSha: head, baseSha: base };
        vi.spyOn(github, "assertRecoveryPublicationBase").mockResolvedValue();
        vi.spyOn(github, "findPullRequest").mockResolvedValue(null);
        let branch: string | undefined;
        vi.spyOn(github, "getBranchSha").mockImplementation(async (_, name) => {
            if (name === "main") return base;
            if (!branch) throw Error("GITHUB_BRANCH_NOT_FOUND");
            return branch;
        });
        vi.spyOn(github, "getTrackedFileBlob").mockResolvedValue("4".repeat(40));
        vi.spyOn(github, "assertSingleTrackedEdit").mockResolvedValue();
        vi.spyOn(github, "createBranch").mockImplementation(async () => { branch = base; });
        vi.spyOn(github, "updateTrackedFile").mockImplementation(async input => {
            expect(input.content).toBe(f.composition.policy.playbook.after);
            return branch = head;
        });
        vi.spyOn(github, "createPullRequest").mockResolvedValue(pr);
        const scratch = orphan(bytes);
        // Exercise the real target path only in an in-memory HTTP transport.
        const target = "synthetic/genesis-state.json";
        scratch.objects.set(target, scratch.previous);
        scratch.objects.set(target + ".lock", scratch.oldLock);
        const params = { object: target, generation: pin.stateGeneration, recovery: pin, token: "fixture" };
        const { stateRequest } = require("../../genesis-state/gcs-state-request.cjs");
        await expect(stateRequest({ ...params, op: "recover-reviewed", bytes }, scratch.http))
            .rejects.toThrow("STATE_OPERATION");
        Object.assign(deps, { durableStateVerified: async () => true });
        vi.mocked(deps.recordApprovalNonce).mockResolvedValue(scenario !== "replayed approval");
        f.composition.adapters.runner = new ProductionMissionRunner(state);
        f.sealed.mockImplementation(checkpointSealer(randomBytes(32).toString("base64")));
        if (scenario === "checkpoint failure") f.checkpoints.commit.mockRejectedValue(Error("fixture checkpoint failed"));
        const checkpointFile = join(f.root, "recovery-output.sealed");
        const checkpointWritten = scenario === "lost checkpoint acknowledgement" || scenario === "lost fence after checkpoint";
        if (checkpointWritten) {
            f.checkpoints.commit.mockImplementation(async (_lease, missionId, repository, version, ciphertext) => {
                expect([missionId, repository, version]).toEqual([pin.missionId, pin.repository, 0n]);
                writeFileSync(checkpointFile, ciphertext, { flag: "wx", mode: 0o600 });
                if (scenario === "lost checkpoint acknowledgement") throw Error("fixture lost checkpoint acknowledgement");
                vi.mocked(deps.assertFencedLease).mockResolvedValue(false);
                return 1n;
            });
        }
        if (scenario === "wrong system") request.systemId = "fixture-unrelated-system";
        const run = recoverHostedPlaybookCodexMission(f.composition, recovery, github, async fence => {
            const prepared = preparePlanReadyLeaseHandoff(bytes, pin, { pid: process.pid, host: hostname(), fence,
                now: new Date(), expiresAt: new Date(Date.now() + 30000) }, { terminatedController: true, journal: "absent",
                checkpointCount: 0, consumedNonce: approval.payload.nonce, fenceCurrent: true });
            return async guard => {
                expect(deps.recordApprovalNonce).toHaveBeenCalledOnce();
                let mutations = 0;
                await stateRequest({ ...params, op: "recover-reviewed", bytes: prepared.bytes }, scratch.http, scratch.wait, async () => {
                    if (++mutations === 2 && scenario === "lost fence during transfer")
                        vi.mocked(deps.assertFencedLease).mockResolvedValue(false);
                    await guard();
                });
                writeFileSync(file, scratch.objects.get(target)!.bytes);
            };
        }, f.api);
        if (scenario === "success" || scenario === "rotated signer") {
            const result = await run;
            expect(result.draft).toMatchObject(pr);
            expect(result.sequence.stopReason).toBe("INDEPENDENT_VERIFICATION_REQUIRED");
            expect(result.sequence.runs.map(r => r.runId)).toEqual([original.runId]);
            expect(github.createPullRequest).toHaveBeenCalledOnce();
            expect(f.checkpoints.commit).toHaveBeenCalledOnce();
            expect(f.api.create).toHaveBeenCalledOnce();
            expect(scratch.objects.has(target + ".lock")).toBe(false);
        } else {
            if (scenario === "retired recovery signer") {
                await expect(run).rejects.toThrow("RECOVERY_AUTHORIZATION");
                expect(deps.acquireFencedLease).not.toHaveBeenCalled();
                expect(deps.recordApprovalNonce).not.toHaveBeenCalled();
                expect(f.api.create).not.toHaveBeenCalled();
                expect(github.createBranch).not.toHaveBeenCalled();
                return;
            }
            await expect(run).rejects.toThrow(scenario === "wrong system" ? "RECOVERY_CHECKPOINT" : scenario === "replayed approval" ? "RECOVERY_NONCE_USED" :
                scenario === "lost fence during transfer" ? "RECOVERY_FENCE_OR_EXPIRY" :
                scenario === "lost fence after checkpoint" ? /lease lost|RECOVERY_OUTPUT_UNAVAILABLE/i : /checkpoint|RECOVERY_OUTPUT_UNAVAILABLE/i);
            expect(github.createBranch).not.toHaveBeenCalled();
            if (checkpointWritten) {
                expect(readFileSync(checkpointFile)).toEqual(Buffer.from(f.checkpoints.commit.mock.calls[0][4]));
                expect(f.checkpoints.commit).toHaveBeenCalledOnce();
                expect(f.reserve).toHaveBeenCalledOnce();
                expect(f.api.create).toHaveBeenCalledOnce();
                expect(f.vm.stop).toHaveBeenCalledOnce();
                expect(f.revoked).toHaveBeenCalledOnce();
                expect(github.updateTrackedFile).not.toHaveBeenCalled();
                expect(github.createPullRequest).not.toHaveBeenCalled();
            } else if (scenario !== "checkpoint failure") {
                expect(f.api.create).not.toHaveBeenCalled();
                expect(scratch.objects.get(target)).toEqual(scratch.previous);
                expect(scratch.objects.get(target + ".lock")?.generation === pin.lockGeneration).toBe(scenario !== "lost fence during transfer");
                if (scenario === "wrong system") expect(deps.recordApprovalNonce).not.toHaveBeenCalled();
            }
        }
        expect(state.productionRuns().map(r => r.runId)).toEqual([original.runId]);
        expect(deps.acquireFencedLease).toHaveBeenCalledOnce();
        expect(deps.releaseFencedLease).toHaveBeenCalledOnce();
        const fence = vi.mocked(deps.releaseFencedLease).mock.calls[0][0];
        expect(vi.mocked(deps.assertFencedLease).mock.calls.every(([checked]) => checked === fence)).toBe(true);
    }, 20000);

    it("publishes the verified tracked-file bytes once even when the draft PR acknowledgment is lost", async () => {
        const f = fixture("MB03-MISSION-001");
        await verifyPublicationFixture(f, () => executeHostedPlaybookCodexMission(f.composition, f.api));
    });

    it.each(["different tree", "unrelated parent", "wrong SHA", "missing tree"])(
        "rejects a recovery publication base with %s through read-only Git requests", async defect => {
            const source = "a".repeat(40), base = "b".repeat(40), tree = "c".repeat(40);
            const api = new GitHubAppPlaybookPrApi("fixture", async (url, options) => {
                expect(options?.method).toBe("GET");
                const path = new URL(String(url)).pathname;
                if (path.endsWith("/heads/main")) return Response.json({ref: "refs/heads/main", object: {type: "commit", sha: base}});
                if (path.endsWith(source)) return Response.json({ sha: source, tree: { sha: tree } });
                return Response.json({ sha: defect === "wrong SHA" ? source : base,
                    tree: defect === "missing tree" ? {} : { sha: defect === "different tree" ? base : tree },
                    parents: [{ sha: defect === "unrelated parent" ? tree : source }] });
            });
            await expect(api.assertRecoveryPublicationBase("sgwalton87/playbook-platform", source, base))
                .rejects.toThrow("RECOVERY_PUBLICATION_LINEAGE");
        });

    it.each(["MB03-MISSION-001", "MB03-MISSION-002"] as const)(
        "adopts one signed %s provider return, then stops before independent certification",
        async missionId => {
            const f = fixture(missionId);
            const result = await executeHostedPlaybookCodexMission(f.composition, f.api);
            expect(result.stopReason).toBe("INDEPENDENT_VERIFICATION_REQUIRED");
            expect(result.runs).toHaveLength(1);
            expect(result.runs[0].status).toBe("PAUSED");
            expect(f.reserve).toHaveBeenCalledOnce();
            expect(f.issued).toHaveBeenCalledOnce();
            expect(f.revoked).toHaveBeenCalledOnce();
            expect(f.vm.stop).toHaveBeenCalledOnce();
            expect(f.checkpoints.commit).toHaveBeenCalledOnce();
            expect(f.vm.runCommand.mock.calls.some(([command]) => command.cmd === "runuser")).toBe(true);
            expect(f.state.executionLeases().at(-1)?.status).toBe("RELEASED");
            const envelope = JSON.stringify(f.sealed.mock.calls);
            expect(envelope).not.toContain("sandbox-controller-secret");
            expect(envelope).not.toContain("scoped-model-secret");
        }
    );

    it("preserves the Sandbox create error when the cleanup lookup also fails", async () => {
        const f = fixture("MB03-MISSION-001");
        const createError = new Error("Sandbox create returned HTTP 403.");
        vi.mocked(f.api.create).mockRejectedValueOnce(createError);
        vi.mocked(f.api.get).mockRejectedValueOnce(new Error("Sandbox lookup returned HTTP 404."));

        await expect(executeHostedPlaybookCodexMission(f.composition, f.api)).rejects.toMatchObject({
            message: "Sandbox create returned HTTP 403. Remote worker cleanup also failed; reconcile the existing attempt.",
            cause: createError
        });
        expect(f.api.create).toHaveBeenCalledOnce();
        expect(f.api.get).toHaveBeenCalledOnce();
        expect(f.issued).not.toHaveBeenCalled();
        expect(f.checkpoints.commit).not.toHaveBeenCalled();
    });

    it("still blocks the checkpoint when the worker returns but disposal fails", async () => {
        const f = fixture("MB03-MISSION-001");
        const stopError = new Error("Sandbox stop failed.");
        f.vm.stop.mockRejectedValueOnce(stopError);

        await expect(executeHostedPlaybookCodexMission(f.composition, f.api)).rejects.toBe(stopError);
        expect(f.vm.stop).toHaveBeenCalledOnce();
        expect(f.revoked).toHaveBeenCalledOnce();
        expect(f.checkpoints.commit).not.toHaveBeenCalled();
    });

    it("rejects mismatched source image before any external operation", () => {
        const f = fixture("MB03-MISSION-001");
        const altered = { ...f.composition, policy: {
            ...f.composition.policy, sourceSha: "d".repeat(40)
        }};
        expect(() => prepareHostedPlaybookCodexMission(altered, f.api)).toThrow("exact reviewed authority");
        expect(f.reserve).not.toHaveBeenCalled();
        expect(f.checkpoints.commit).not.toHaveBeenCalled();
    });

    it("rejects a provider signing key not matching the independently trusted public key", () => {
        const f = fixture("MB03-MISSION-001");
        const unrelated = generateKeyPairSync("ed25519");
        expect(() => prepareHostedPlaybookCodexMission({
            ...f.composition, policy: { ...f.composition.policy, signer: unrelated.privateKey }
        }, f.api)).toThrow("exact reviewed authority");
        expect(f.reserve).not.toHaveBeenCalled();
    });

    it("rejects forged signed file scope and after digest before acquiring any lease", () => {
        const f = fixture("MB03-MISSION-001");
        const target = { ...f.composition.policy.playbook, after: "# unapproved content\n" };
        expect(() => prepareHostedPlaybookCodexMission({
            ...f.composition, policy: { ...f.composition.policy, playbook: target }
        }, f.api)).toThrow("exact reviewed authority");
        expect(f.checkpoints.commit).not.toHaveBeenCalled();
    });

    it("rejects a third mission, wrong worker identity, and Core image namespace", () => {
        const f = fixture("MB03-MISSION-001");
        expect(() => prepareHostedPlaybookCodexMission({
            ...f.composition, input: {
                ...f.composition.input,
                mission: { ...f.composition.input.mission, missionId: "MB03-MISSION-003" }
            }
        }, f.api)).toThrow("exact reviewed authority");
        expect(() => prepareHostedPlaybookCodexMission({
            ...f.composition, input: {
                ...f.composition.input, mission: { ...f.composition.input.mission, workerId: "wrong-worker" }
            }
        }, f.api)).toThrow("exact reviewed authority");
        expect(() => prepareHostedPlaybookCodexMission({
            ...f.composition, policy: {
                ...f.composition.policy, image: "fixture/core-canary@sha256:" + "b".repeat(64)
            }
        }, f.api)).toThrow("immutable sandbox image namespace");
    });

    it("rejects an unapproved isolation profile even if source and output hashes match", () => {
        const f = fixture("MB03-MISSION-001");
        const altered = {
            ...f.composition, adapters: {
                ...f.composition.adapters,
                trust: { ...f.composition.adapters.trust, isolationProfile: "f".repeat(64) }
            }
        };
        expect(() => prepareHostedPlaybookCodexMission(altered, f.api)).toThrow("isolation profile");
    });
});

async function verifyPublicationFixture(f: ReturnType<typeof fixture>, execute: () => Promise<ProductionMissionSequence>,
    recovery?: PlanReadyRecoveryAuthorization) {
    const checkpointFile = join(f.root, "worker-output.sealed");
    const testKey = randomBytes(32);
    f.sealed.mockImplementation(checkpointSealer(testKey.toString("base64")));
    f.checkpoints.commit.mockImplementation(async (_lease, missionId, repo, version, bytes) => {
        expect(missionId).toBe("MB03-MISSION-001");
        expect(repo).toBe(f.composition.input.request.repository);
        expect(version).toBe(0n);
        writeFileSync(checkpointFile, bytes, { flag: "wx", mode: 0o600 });
        return 1n;
    });
    const workerResult = await execute();
    expect(workerResult.stopReason).toBe("INDEPENDENT_VERIFICATION_REQUIRED");
    const { mission, scope, request, approval } = f.composition.input;
    expect(workerResult.runs[0].disposableAttempt).toMatchObject({
        missionId: mission.missionId, attemptId: approval.payload.nonce, scopeDigest: approval.payload.scopeDigest
    });
    function openCheckpoint(bytes: Buffer) {
        expect(bytes[0]).toBe(1);
        const decipher = createDecipheriv("aes-256-gcm", testKey, bytes.subarray(1, 13));
        decipher.setAuthTag(bytes.subarray(13, 29));
        return Buffer.concat([decipher.update(bytes.subarray(29)), decipher.final()]);
    }
    const ciphertext = readFileSync(checkpointFile);
    const tampered = Buffer.from(ciphertext);
    tampered[13] ^= 1;
    expect(() => openCheckpoint(tampered)).toThrow();
    const plaintext = openCheckpoint(ciphertext);
    const output = JSON.parse(plaintext.toString("utf8"));
    expect(workerResult.runs[0].evidenceIds).toContain(output.remoteEvidenceDigest);
    expect(workerResult.runs[0].evidenceIds).toContain("hosted-remote-checkpoint:v1");
    expect(f.composition.adapters.trust.archive.read(output.remoteEvidenceDigest)).toMatchObject({
        binding: {mission: {missionId: mission.missionId, attemptId: approval.payload.nonce}},
        manifest: [{path: scope.path, digest: scope.contentSha256}]
    });
    const content = Buffer.from(output.contentBase64, "base64");
    expect(output).toMatchObject({ missionId: mission.missionId, repository: request.repository,
        revision: request.commit, path: scope.path });
    expect(createHash("sha256").update(content).digest("hex")).toBe(scope.contentSha256);
    const publicationBase = recovery?.publicationBase ?? request.commit;
    const proposal = { repository: "sgwalton87/playbook-platform" as const, baseSha: publicationBase,
        branch: scope.branch, path: scope.path, missionId: mission.missionId, content: content.toString("utf8"),
        title: "Review fixture change", body: "Fixture proposal from the verified worker output" };
    const blob = (bytes: Buffer) => createHash("sha1").update("blob " + bytes.length + "\0").update(bytes).digest("hex");
    const original = blob(Buffer.from(f.composition.policy.playbook.before));
    const changed = blob(content);
    const newHead = "c".repeat(40);
    let head: string | undefined;
    let draft = false;
    const writes: string[] = [];
    const repoInfo = { full_name: proposal.repository };
    const pr = { number: 1, html_url: "https://github.com/sgwalton87/playbook-platform/pull/1", draft: true,
        head: { ref: scope.branch, sha: newHead, repo: repoInfo },
        base: { ref: "main", sha:publicationBase, repo: repoInfo }, state: "open" };
    let mainHead = publicationBase;
    const github = new GitHubAppPlaybookPrApi("fixture", async (url, options) => {
        const route = new URL(String(url)).pathname.replace("/repos/" + proposal.repository, "");
        const method = options?.method ?? "GET";
        if (method !== "GET") writes.push(method + " " + route);
        const body = options?.body ? JSON.parse(String(options.body)) : {};
        if (method === "GET" && route === "/git/ref/heads/main") return Response.json({ref: "refs/heads/main", object: {type: "commit", sha: mainHead}});
        if (method === "GET" && route === "/git/ref/heads/" + scope.branch) return head ?
            Response.json({ref: "refs/heads/" + scope.branch, object: {type: "commit", sha: head}}) : new Response(null, {status:404});
        if (method === "GET" && route.startsWith("/git/commits/")) {
            const sha = route.slice("/git/commits/".length);
            expect([request.commit, publicationBase]).toContain(sha);
            return Response.json({ sha, tree: { sha: "e".repeat(40) }, parents: [{ sha: request.commit }] });
        }
        if (method === "GET" && route === "/pulls") return Response.json(draft ? [pr] : []);
        if (method === "GET" && route.startsWith("/git/trees/")) {
            const rev = route.slice("/git/trees/".length);
            expect([publicationBase, newHead]).toContain(rev);
            return Response.json({truncated:false, tree:[{type:"blob", mode:"100644", path:scope.path,
                sha: rev === publicationBase ? original : changed}]});
        }
        if (method === "POST" && route === "/git/refs") {
            expect(body).toEqual({ref:"refs/heads/" + scope.branch, sha:publicationBase});
            head = publicationBase;
            return Response.json({});
        }
        if (method === "POST" && route === "/graphql") {
            const patch = body.variables.input;
            expect(patch.branch).toEqual({repositoryNameWithOwner:request.repository, branchName:scope.branch});
            expect(patch.expectedHeadOid).toBe(publicationBase);
            if (patch.expectedHeadOid !== head) return Response.json({errors:[{message:"stale branch"}]});
            expect(patch.fileChanges).toEqual({additions:[{path:scope.path, contents:output.contentBase64}]});
            head = newHead;
            return Response.json({data:{createCommitOnBranch:{commit:{oid:head}}}});
        }
        if (method === "GET" && route === "/commits/" + newHead) return Response.json({
            sha:newHead, parents:[{sha:publicationBase}], files:[{filename:scope.path, status:"modified", sha:changed}] });
        if (method === "GET" && route === "/contents/" + scope.path) return Response.json({encoding:"base64",content:output.contentBase64});
        if (method === "POST" && route === "/pulls") {
            expect(body).toMatchObject({head:scope.branch, base:"main", draft:true});
            draft = true;
            throw Error("fixture lost response after GitHub created draft");
        }
        throw Error("Unexpected fixture request: " + method + " " + route);
    });
    const lease = {resource:"pbos:mission:" + request.repository + ":" + mission.missionId,
        ownerId:"fixture-publisher", fencingToken:2n};
    if (recovery) {
        const attemptPublish = (checkpoint: unknown, current: boolean) => publishPlanReadyOutput(github, lease, async () => current,
            workerResult.runs[0], recovery, scope, f.composition.adapters.admission.trustedPublicKeyPem, Buffer.from(JSON.stringify(checkpoint)));
        await expect(attemptPublish({ ...output, publicationBase: request.commit }, true)).rejects.toThrow("RECOVERY_CHECKPOINT_DIGEST");
        await expect(attemptPublish({ ...output, recoveryNonce: randomUUID() }, true)).rejects.toThrow("RECOVERY_CHECKPOINT_DIGEST");
        await expect(attemptPublish({ ...output, contentBase64: Buffer.from("different").toString("base64") }, true))
            .rejects.toThrow("RECOVERY_CHECKPOINT_DIGEST");
        await expect(attemptPublish(output, false)).rejects.toThrow("Fenced lease lost");
        expect(writes).toEqual([]);
    }
    const publish = () => recovery ? publishPlanReadyOutput(github, lease, async () => true, workerResult.runs[0],
        recovery, scope, f.composition.adapters.admission.trustedPublicKeyPem, plaintext) : createFencedPlaybookPr(github, lease, async () => true, proposal);
    // The file and proposed bytes are unchanged, but an advanced main fails before the first write.
    mainHead = "b".repeat(40);
    await expect(publish()).rejects.toThrow(/Playbook main advanced|RECOVERY_PUBLICATION_BASE/);
    expect(writes).toEqual([]);
    mainHead = publicationBase;
    await expect(publish()).rejects.toThrow("lost response");
    await expect(publish()).resolves.toMatchObject({number:1, branch:scope.branch, headSha:newHead, fileOperation:"modified"});
    expect(writes).toEqual(["POST /git/refs", "POST /graphql", "POST /pulls"]);
    expect(f.api.create).toHaveBeenCalledOnce();
    expect(f.checkpoints.commit).toHaveBeenCalledOnce();
    return workerResult;
}


describe("integrated forward candidate worker", () => {
    it.each(["success", "wrong provider key", "wrong claim"])(
        "checks the fenced forward worker: %s",
        async scenario => {
            const c = forwardCandidate;
            const p = c.deployment;

            const f = fixture(
                "MB03-MISSION-001",
                undefined, true, undefined, false, true
            );

            // Test-only substitutions. No registered credentials
            // or live provider transport are used.
            vi.spyOn(
                forwardClaims,
                "assertForwardExecutionAuthorized"
            ).mockImplementation(() => {});

            vi.spyOn(
                forwardClaims,
                "assertForwardCustodianKey"
            ).mockImplementation(() => {});

            if (scenario !== "wrong provider key") {
                vi.spyOn(
                    forwardClaims,
                    "assertForwardProviderKey"
                ).mockImplementation(() => {});
            }

            const policy = {
                ...f.composition.policy,
                image: p.workerImage,
                teamId: p.sandboxTeam,
                projectId: p.sandboxProject,
                codexBinaryDigest: p.codexBinary,
                model: p.model,
                providerId: p.providerId,
                authorityId: p.providerAuthorityId,
                modelLeases: {
                    ...f.composition.policy.modelLeases,
                    modelOrigin: p.modelOrigin
                }
            };

            f.vm.image = policy.image;

            const provider = new VercelPlaybookProvider(
                policy, f.api
            );

            expect(provider.isolationProfile)
                .toBe(c.missionIsolationProfile);

            const composition = {
                ...f.composition,
                policy,
                adapters: {
                    ...f.composition.adapters,
                    trust: {
                        ...f.composition.adapters.trust,
                        providerId: p.providerId,
                        authorityId: p.providerAuthorityId,
                        isolationProfile: provider.isolationProfile
                    }
                }
            };

            const adapters = prepareHostedPlaybookCodexMission(
                composition, f.api
            );

            const { input } = composition;

            const runtime = new ProductionRuntimeService(f.state);

            const run = runtime.begin({
                ...input.request,
                runId: reviewed.decision.runId,
                mission: f.state.missionQueue(
                    input.request.systemId
                )[0].title,
                objective: "forward fixture",
                rationale: "offline integrated test",
                disposableAttempt: {
                    namespace: adapters.admission.disposableNamespace,
                    attemptId: input.approval.payload.nonce,
                    missionId: c.missionId,
                    approvalDigest: createHash("sha256")
                        .update(input.approval.signatureBase64)
                        .digest("hex"),
                    scopeDigest: input.approval.payload.scopeDigest
                }
            });

            runtime.transition(run.runId, "QUEUED", "fixture");
            runtime.transition(run.runId, "STARTING", "fixture");
            runtime.transition(run.runId, "FAILED", "fixture");

            f.state.saveMissionQueue(
                f.state.missionQueue(input.request.systemId).map(
                    q => ({
                        ...q,
                        status: "BLOCKED",
                        blockedRunId: run.runId
                    })
                ),
                input.request.systemId
            );

            const historical = adapters.runner.terminalSuccessorContext(
                run.runId, input
            );

            const original = readFileSync(
                join(f.root, "state.json")
            );

            const nonce = randomUUID();

            const signed = f.fixtureApproval({
                schema: "pbos.hosted-forward-continuation.v1" as const,
                missionId: c.missionId,
                repository: c.repository,
                commit: c.originalSource,
                operatorId: "viveca-walton",
                scopeDigest: forwardClaims.forwardCandidateDigest,
                issuedAt: new Date(Date.now() - 1000).toISOString(),
                expiresAt: new Date(Date.now() + 60000).toISOString(),
                nonce
            });

            const lease = {
                resource: "pbos:mission:" + c.repository + ":" + c.missionId,
                ownerId: randomUUID(),
                fencingToken: 1n
            };

            const claim = {
                generation: scenario === "wrong claim"
                    ? c.spentGeneration : "123",
                nonce,
                decisionSha256: forwardClaims.forwardCandidateDigest
            };

            const committed = vi.fn((_bytes: Uint8Array) => {});

            const createExecutor = () =>
                forwardCandidateWorkerExecutor(
                    input, adapters, lease,
                    signed, committed, claim
                );

            if (scenario !== "success") {
                expect(createExecutor).toThrow();
                expect(f.api.create).not.toHaveBeenCalled();
                expect(f.issued).not.toHaveBeenCalled();
                expect(f.checkpoints.commit).not.toHaveBeenCalled();
                return;
            }

            const start = Date.now() - 1000;
            const result = await createExecutor()(historical);

            const archive = adapters.trust.archive;
            const digest = result.evidenceIds[0];

            const worker = f.composition.adapters.trust.archive.read(
                digest
            ) as Parameters<typeof verifyForwardCandidateWorkerLifecycle>[0];

            expect(worker.schema)
                .toBe("pbos.mb03.hosted-forward-worker.v1");

            expect(verifyForwardCandidateWorkerLifecycle(
                worker, nonce,
                adapters.admission.trustedPublicKeyPem,
                adapters.trust,
                {...input.mission, attemptId: nonce},
                start, Date.now()
            ).status).toBe("STOPPED_AND_REVOKED");

            expect(f.api.create).toHaveBeenCalledOnce();
            expect(f.vm.stop).toHaveBeenCalledOnce();
            expect(f.revoked).toHaveBeenCalledOnce();
            expect(f.checkpoints.commit).toHaveBeenCalledOnce();
            expect(committed).toHaveBeenCalledOnce();

            expect(readFileSync(
                join(f.root, "state.json")
            )).toEqual(original);
        }
    );
});

describe("integrated forward coordinator", () => {
    it.each([
        "success",
        "concurrent provider reservation",
        "base drift",
        "deployment drift",
        "existing draft",
        "duplicate claim",
        "lost claim acknowledgment",
        "lost draft acknowledgment"
    ])(
        "checks full forward continuation: %s",
        async scenario => {
            const c = forwardCandidate;
            const p = c.deployment;

            const f = fixture(
                "MB03-MISSION-001",
                undefined, true, undefined, false, true
            );

            // Substitute fixture keys and provider transport only. Exercise the real
            // admission guard, signed decision, coordinator, journal and worker checks.
            vi.spyOn(
                forwardClaims,
                "assertForwardCustodianKey"
            ).mockImplementation(() => {});

            if (scenario !== "wrong provider key") {
                vi.spyOn(
                    forwardClaims,
                    "assertForwardProviderKey"
                ).mockImplementation(() => {});
            }

            const policy = {
                ...f.composition.policy,
                image: p.workerImage,
                teamId: p.sandboxTeam,
                projectId: p.sandboxProject,
                codexBinaryDigest: p.codexBinary,
                model: p.model,
                providerId: p.providerId,
                authorityId: p.providerAuthorityId,
                modelLeases: {
                    ...f.composition.policy.modelLeases,
                    modelOrigin: p.modelOrigin
                }
            };

            f.vm.image = policy.image;

            const provider = new VercelPlaybookProvider(
                policy, f.api
            );

            expect(provider.isolationProfile)
                .toBe(c.missionIsolationProfile);

            const composition = {
                ...f.composition,
                policy,
                adapters: {
                    ...f.composition.adapters,
                    trust: {
                        ...f.composition.adapters.trust,
                        providerId: p.providerId,
                        authorityId: p.providerAuthorityId,
                        isolationProfile: provider.isolationProfile
                    }
                }
            };

            const adapters = prepareHostedPlaybookCodexMission(
                composition, f.api
            );

            const { input } = composition;

            const runtime = new ProductionRuntimeService(f.state);

            const run = runtime.begin({
                ...input.request,
                runId: reviewed.decision.runId,
                mission: f.state.missionQueue(
                    input.request.systemId
                )[0].title,
                objective: "forward fixture",
                rationale: "offline integrated test",
                disposableAttempt: {
                    namespace: adapters.admission.disposableNamespace,
                    attemptId: input.approval.payload.nonce,
                    missionId: c.missionId,
                    approvalDigest: createHash("sha256")
                        .update(input.approval.signatureBase64)
                        .digest("hex"),
                    scopeDigest: input.approval.payload.scopeDigest
                }
            });

            runtime.transition(run.runId, "QUEUED", "fixture");
            runtime.transition(run.runId, "STARTING", "fixture");
            runtime.transition(run.runId, "FAILED", "fixture");

            f.state.saveMissionQueue(
                f.state.missionQueue(input.request.systemId).map(
                    q => ({
                        ...q,
                        status: "BLOCKED",
                        blockedRunId: run.runId
                    })
                ),
                input.request.systemId
            );

            const historical = adapters.runner.terminalSuccessorContext(
                run.runId, input
            );

            const original = readFileSync(
                join(f.root, "state.json")
            );

            const nonce = randomUUID();
            const deployment = {...structuredClone(c.deployment),
                controllerImage: "us-west1-docker.pkg.dev/pbos-genesis-staging/pbos-executor/mb03-playbook-controller@sha256:" + "a".repeat(64),
                controllerEntrypoint: "b".repeat(64), jobGeneration: "50", jobSpecSha256: "c".repeat(64)};
            const observed = {coreCommit: "d".repeat(40), deployment, observedDeployment: structuredClone(deployment),
                executionCount: c.baselineCount, latestExecution: c.latestExecution, nonce,
                rehearsalReceiptSha256: "e".repeat(64), rehearsalReviewComment: 123};
            const supplied = constructForwardDeploymentDecision(observed);
            const external = {supplied, observed};

            const signed = f.fixtureApproval({
                schema: "pbos.hosted-forward-continuation.v1" as const,
                missionId: c.missionId,
                repository: c.repository,
                commit: c.originalSource,
                operatorId: "viveca-walton",
                scopeDigest: supplied.decisionSha256,
                issuedAt: new Date(Date.now() - 1000).toISOString(),
                expiresAt: new Date(Date.now() + 60000).toISOString(),
                nonce
            });


            Object.assign(composition.adapters.admission, {
                durableStateVerified: async () => true
            });

            const d = reviewed.decision;
            const uri = d.reservation;

            const rows: Record<string, unknown> = {
                [uri + "#" + c.originalGeneration]: {
                    sourceSha: c.originalSource,
                    bindingDigest: d.reservationBinding
                },
                [d.predecessorReservation + "#" + c.parentGeneration]: {
                    decisionSha256: d.predecessorDecisionSha256,
                    nonce: d.predecessorNonce,
                    parentGeneration: c.originalGeneration
                },
                [uri + ".successor-2#" + c.spentGeneration]: {
                    decisionSha256: reviewed.decisionSha256,
                    originalGeneration: c.originalGeneration,
                    parentGeneration: c.parentGeneration,
                    nonce: c.spentNonce
                }
            };

            const parents = structuredClone(rows);
            const slot = uri + ".successor-3#123";

            if (scenario === "duplicate claim") {
                rows[slot] =
                    forwardClaims.expectedForwardClaim(nonce, supplied.decisionSha256);
            }

            const journal = {
                readMission001ForwardReservation: async (key: string) => rows[key],
                claimMission001Forward: vi.fn(async (
                    attempt: string, _signal: AbortSignal, digest?: string
                ) => {
                    forwardClaims.assertForwardExecutionAuthorized(attempt, digest);
                    expect(digest).toBe(supplied.decisionSha256);
                    if (slot in rows)
                        throw Error("SUCCESSOR_ALREADY_RESERVED");

                    rows[slot] =
                        forwardClaims.expectedForwardClaim(attempt, digest);

                    if (scenario === "lost claim acknowledgment")
                        throw Error("fixture claim response lost");

                    return "123";
                })
            };

            const github = new GitHubAppPlaybookPrApi(
                "fixture",
                () => { throw Error("Unexpected GitHub network request"); }
            );

            let branch: string | undefined;
            const head = "c".repeat(40);
            let draftCount = 0;

            vi.spyOn(github, "getBranchSha")
                .mockImplementation(async (_, ref) => {
                    if (ref === "main")
                        return scenario === "base drift"
                            ? head : c.publication.candidatePublicationBase;

                    if (branch) return branch;
                    throw Error("GITHUB_BRANCH_NOT_FOUND");
                });

            const tree = vi.spyOn(github, "assertCommitTree")
                .mockResolvedValue(undefined);

            vi.spyOn(github, "assertUnpublished")
                .mockImplementation(async () => {
                    if (scenario === "existing draft" || branch)
                        throw Error("FORWARD_PUBLICATION_EXISTS");
                });

            vi.spyOn(github, "getTrackedFileBlob")
                .mockResolvedValue(d.beforeBlob);

            vi.spyOn(github, "findPullRequest")
                .mockResolvedValue(null);

            vi.spyOn(github, "assertSingleTrackedEdit")
                .mockResolvedValue(undefined);

            vi.spyOn(github, "createBranch")
                .mockImplementation(async (_, __, from) => {
                    branch = from;
                });

            vi.spyOn(github, "updateTrackedFile")
                .mockImplementation(async output => {
                    expect(output.path).toBe(c.publication.path);

                    expect(createHash("sha256")
                        .update(output.content).digest("hex"))
                        .toBe(c.publication.contentSha256);

                    branch = head;
                    return head;
                });

            const draft = vi.spyOn(github, "createPullRequest")
                .mockImplementation(async () => {
                    draftCount++;

                    if (scenario === "lost draft acknowledgment")
                        throw Error("fixture draft response lost");

                    return {
                        number: 1,
                        url: "https://github.com/sgwalton87/playbook-platform/pull/1",
                        baseSha: c.publication.candidatePublicationBase,
                        headSha: head
                    };
                });

            const inspect = async () => ({
                ...forwardClaims.expectedForwardObservation(deployment),
                ...(scenario === "deployment drift"
                    ? {executionCount: c.baselineCount + 1}
                    : {})
            });

            const readObject = (key: string) => rows[key];

            if (scenario === "concurrent provider reservation") {
                const prepare = hostedComposition.prepareHostedPlaybookCodexMission;
                vi.spyOn(hostedComposition, "prepareHostedPlaybookCodexMission")
                    .mockImplementation((bound, sandbox) => prepare({
                        ...bound,
                        policy: { ...bound.policy, dispatch: {
                            reserve: async (binding, signal) => {
                                const attempts = await Promise.allSettled([
                                    bound.policy.dispatch.reserve(binding, signal),
                                    bound.policy.dispatch.reserve(binding, signal)
                                ]);
                                expect(attempts.map(attempt => attempt.status))
                                    .toEqual(["fulfilled", "rejected"]);
                                expect((attempts[1] as PromiseRejectedResult).reason.message)
                                    .toBe("FORWARD_PROVIDER_BINDING");
                            }
                        } }
                    }, sandbox));
            }

            const recordNonce = vi.spyOn(composition.adapters.admission, "recordApprovalNonce");
            const realCoordinator = forwardCoordinator.executeForwardCandidate;
            vi.spyOn(forwardCoordinator, "executeForwardCandidate").mockImplementation(
                (...args) => { args[8] = f.api; return realCoordinator(...args); });
            const execute = () => dispatchProtectedForwardContinuation({
                composition, approval: signed, ownerNonce: nonce, github, supplied,
                journal: journal as unknown as Parameters<typeof dispatchProtectedForwardContinuation>[0]["journal"],
                observe: async () => ({inputs: observed, observation: await inspect()}),
                executionName: "pbos-mb03-playbook-codex-forwardfixture"
            });

            const started = Date.now() - 1000;

            if (scenario === "success" || scenario === "concurrent provider reservation") {
                const receipt = await execute();

                expect(receipt.certificationGranted).toBe(false);

                expect(receipt.claimReceipt.claimGeneration)
                    .toBe("123");

                expect(receipt.draft.headSha).toBe(head);

                expect(verifyForwardCandidateDeliveryClaims(
                    forwardClaims.expectedForwardObservation(deployment),
                    receipt.claimReceipt, nonce, "123",
                    readObject, external, supplied.decisionSha256
                ).status).toBe(
                    "FORWARD_CANDIDATE_CLAIMS_VERIFIED"
                );

                const worker =
                    f.composition.adapters.trust.archive.read(
                        receipt.workerEvidenceSha256
                    ) as Parameters<
                        typeof verifyForwardCandidateWorkerLifecycle
                    >[0];

                expect(receipt.checkpoint).toEqual({
                    version: "1",
                    fenceOwner: worker.binding.fence,
                    fencingToken: (f.checkpoints.commit.mock.calls[0][0] as { fencingToken: bigint })
                        .fencingToken.toString()
                });

                expect(verifyForwardCandidateWorkerLifecycle(
                    worker, nonce,
                    composition.adapters.admission.trustedPublicKeyPem,
                    composition.adapters.trust,
                    {...input.mission, attemptId: nonce},
                    started, Date.now(), external
                ).status).toBe("STOPPED_AND_REVOKED");

                const {receiptSha256, ...body} = receipt;

                expect(f.composition.adapters.trust.archive.read(
                    receiptSha256
                )).toEqual(body);

                expect(tree).toHaveBeenCalledWith(
                    c.repository, head,
                    c.publication.expectedHeadTree
                );

                expect(f.api.create).toHaveBeenCalledOnce();
                expect(f.vm.stop).toHaveBeenCalledOnce();
                expect(f.revoked).toHaveBeenCalledOnce();
                expect(f.checkpoints.commit).toHaveBeenCalledOnce();
                expect(draft).toHaveBeenCalledOnce();
                expect(journal.claimMission001Forward)
                    .toHaveBeenCalledOnce();

                await expect(execute()).rejects.toThrow();

                expect(draftCount).toBe(1);

            } else {
                await expect(execute()).rejects.toThrow();

                if (scenario === "base drift" || scenario === "existing draft") {
                    expect(recordNonce).not.toHaveBeenCalled();
                    expect(journal.claimMission001Forward).not.toHaveBeenCalled();
                }

                if (scenario === "lost draft acknowledgment") {
                    expect(draftCount).toBe(1);

                    await expect(execute()).rejects.toThrow();

                    expect(draftCount).toBe(1);
                    expect(f.api.create).toHaveBeenCalledOnce();
                } else {
                    expect(draft).not.toHaveBeenCalled();
                    expect(f.api.create).not.toHaveBeenCalled();
                }

                if (scenario === "lost claim acknowledgment") {
                    expect(rows[slot]).toEqual(
                        forwardClaims.expectedForwardClaim(nonce, supplied.decisionSha256)
                    );

                    await expect(execute()).rejects.toThrow();

                    expect(f.api.create).not.toHaveBeenCalled();
                }
            }

            for (const key of Object.keys(parents)) {
                expect(rows[key]).toEqual(parents[key]);
            }

            expect(readFileSync(
                join(f.root, "state.json")
            )).toEqual(original);
        }
    );
});
