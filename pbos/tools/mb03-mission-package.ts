/**
 * Build the complete private mission input consumed by the protected Cloud Run
 * Playbook worker.  A signed approval envelope is intentionally not the worker
 * input by itself: the worker also needs the exact request, disposable mission,
 * signed file scope, and before/after target contents.  This module joins those
 * values without signing, uploading, or changing any authority.
 */
import { matchesA1Mode } from "../production-runtime/a1-rehearsals";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { chmodSync, lstatSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { interruptedPlan, originalPlanReadyPublicKey } from "../production-runtime/hosted-plan-ready-inspection";
import type { PlanReadyHandoff } from "../production-runtime/plan-ready-lease-handoff";
import type { ProductionRun } from "../production-runtime/contracts";
import type { GitHubAppPlaybookPrApi } from "../production-runtime/github-app-playbook-pr-api";
import { rehearsalRepository } from "../production-runtime/fenced-playbook-pr-executor";
import type { ProductionMissionRequest } from "../production-runtime/production-mission-runner";
import type { HostedMissionLineage, HostedMissionScope, SignedHostedMissionApproval, SignedHostedRehearsalApproval } from "../production-runtime/hosted-signed-mission-approval";
import { rehearsalBranch, rehearsalFixture } from "../production-runtime/rehearsal-destination";
import { hostedApprovalSigningBytes, hostedMissionScopeDigest, hostedRehearsalScopeDigest,
    verifyHostedMissionApproval, verifyHostedRehearsalApproval } from "../production-runtime/hosted-signed-mission-approval";
import storageRoutes from "../genesis-state/mb03-storage-routes.json";
import { createRemotePlaybookMission, assertPlaybookRemoteTarget, isApprovedPlaybookMissionBranch, isPlaybookRehearsalScope, type PlaybookRemoteTarget } from "../master-builder/playbook-remote-mission";
import { rehearsalWorker } from "../master-builder/vercel-remote-provider";
import { ed25519PublicPemFingerprint } from "../master-builder/remote-attestation";
import type { Mb03Mission } from "../master-builder/mb03-disposable-mission";
import { recoveryKeyFingerprint, recoveryPreview, MB03_MISSION_SCOPES, MB03_PLAYBOOK_REPOSITORY, MB03_PLAYBOOK_SOURCE_SHA } from "./mb03-sign-mission";

export interface ProtectedPlaybookMissionFile {
    readonly request: ProductionMissionRequest;
    readonly approval: SignedHostedMissionApproval;
    readonly mission: Mb03Mission;
    readonly scope: HostedMissionScope;
    readonly target: PlaybookRemoteTarget;
}

export type ProtectedRehearsalFile = Omit<ProtectedPlaybookMissionFile, "approval"> & { readonly approval: SignedHostedRehearsalApproval };

export interface RehearsalPackageBindings {
    readonly ackDrill?: boolean;
    readonly a1ManifestSha256?: string;
    readonly storageId: string;
    readonly writerBotId: number;
    readonly publicKeyPem: string;
}

export const MB03_PROTECTED_PACKAGE_BINDINGS = Object.freeze({
    systemId: "PLAYBOOK-SYSTEM-001",
    stateNamespace: "mb03-stage4-synthetic-20261125",
    workerId: "vercel-pbos-canary-01",
    channelId: "mb03-staging-build-channel",
    operatingSystemId: "PBOS",
    connectorId: "sandbox-provider",
    domainRegistrationId: "playbook-staging"
});

function digest(content: string): string {
    return createHash("sha256").update(content, "utf8").digest("hex");
}

export const REHEARSAL_MISSION = "MB03-MISSION-001";
const REHEARSAL_OUTPUT = "# Disposable MB-03 worker edit verified\n";
const REHEARSAL_SCOPE = Object.freeze({ ...MB03_MISSION_SCOPES[REHEARSAL_MISSION], contentSha256: digest(REHEARSAL_OUTPUT) });

function boundedRegularFile(path: string, maximumBytes: number): string {
    const full = resolve(path);
    const meta = lstatSync(full);
    if (!meta.isFile() || meta.isSymbolicLink() || meta.size < 1 || meta.size > maximumBytes ||
        realpathSync(full) !== full) {
        throw new Error("Mission package input must be a regular, canonical file.");
    }
    return readFileSync(full, "utf8");
}

function trackedFileAtCommit(sourceCheckout: string, commit: string, path: string, maximumBytes: number): string {
    const full = realpathSync(resolve(sourceCheckout));
    if (!/^[a-f0-9]{40}$/.test(commit) || path.includes("..") || path.startsWith("/")) {
        throw new Error("Mission package Git path is invalid.");
    }
    const object = `${commit}:${path}`;
    const type = execFileSync("git", ["-C", full, "cat-file", "-t", object], { encoding: "utf8" }).trim();
    if (type !== "blob") throw new Error("Mission package before-content is not a regular Git blob.");
    const bytes = execFileSync("git", ["-C", full, "show", object], { maxBuffer: maximumBytes + 1 });
    if (bytes.length < 1 || bytes.length > maximumBytes) {
        throw new Error("Mission package Git blob is outside the permitted size.");
    }
    return bytes.toString("utf8");
}

function sourceHead(sourceCheckout: string): string {
    const full = realpathSync(resolve(sourceCheckout));
    const head = execFileSync("git", ["-C", full, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    if (!/^[a-f0-9]{40}$/.test(head)) throw new Error("Pinned Playbook checkout did not report an exact commit.");
    return head;
}

export function validateProtectedPlaybookMissionFile(
    packageFile: ProtectedPlaybookMissionFile,
    trustedOperatorPublicKeyPem?: string,
    now = new Date()
): void {
    const { request, approval, mission, scope, target } = packageFile;
    const targetDigest = assertPlaybookRemoteTarget(target);
    if (request.repository !== MB03_PLAYBOOK_REPOSITORY ||
        request.commit !== approval.payload.commit ||
        request.branch !== scope.branch ||
        !isApprovedPlaybookMissionBranch(scope.branch) ||
        request.actorId !== approval.payload.operatorId ||
        request.authorizationArtifactId !== `hosted-approval:${approval.payload.nonce}` ||
        request.approvedMissionIds?.length !== 1 ||
        request.approvedMissionIds[0] !== approval.payload.missionId ||
        request.maximumMissions !== 1 || request.autonomousContinuation !== false ||
        request.triggerSource === "CONTINUATION" ||
        request.buildChannel.channelId !== MB03_PROTECTED_PACKAGE_BINDINGS.channelId ||
        request.buildChannel.systemId !== MB03_PROTECTED_PACKAGE_BINDINGS.systemId ||
        request.buildChannel.operatingSystemId !== MB03_PROTECTED_PACKAGE_BINDINGS.operatingSystemId ||
        request.buildChannel.connectorId !== MB03_PROTECTED_PACKAGE_BINDINGS.connectorId ||
        request.buildChannel.repository !== MB03_PLAYBOOK_REPOSITORY ||
        request.buildChannel.domainRegistrationIds.length !== 1 ||
        request.buildChannel.domainRegistrationIds[0] !== MB03_PROTECTED_PACKAGE_BINDINGS.domainRegistrationId ||
        mission.missionId !== approval.payload.missionId ||
        mission.repository !== MB03_PLAYBOOK_REPOSITORY || mission.sourceSha !== request.commit ||
        mission.attemptId !== approval.payload.nonce || mission.workerId !== MB03_PROTECTED_PACKAGE_BINDINGS.workerId ||
        mission.stateNamespace !== MB03_PROTECTED_PACKAGE_BINDINGS.stateNamespace ||
        mission.allowedPaths.length !== 1 || mission.allowedPaths[0] !== scope.path ||
        targetDigest.path !== scope.path ||
        digest(target.after) !== scope.contentSha256 ||
        scope.contentSha256 !== targetDigest.afterSha256 ||
        hostedMissionScopeDigest(scope) !== approval.payload.scopeDigest) {
        throw new Error("Protected mission package does not match its signed scope.");
    }
    if (trustedOperatorPublicKeyPem && !verifyHostedMissionApproval(approval, {
        missionId: approval.payload.missionId, repository: MB03_PLAYBOOK_REPOSITORY,
        commit: request.commit, operatorId: approval.payload.operatorId, scope
    }, trustedOperatorPublicKeyPem, now)) {
        throw new Error("Protected mission package signature or lineage is invalid.");
    }
}

/** Check the historical input against the observed interrupted run. This never
 * grants current execution authority, even when the original signature is valid. */
export async function inspectOriginalRecoveryPackage(file: ProtectedPlaybookMissionFile, run: ProductionRun,
    operatorPublicKey: string, github: Pick<GitHubAppPlaybookPrApi, "assertRecoveryPublicationBase" | "getTrackedFileBlob">,
    { pin, lineage, publicationBase }: { pin: PlanReadyHandoff; lineage: HostedMissionLineage; publicationBase: string } = recoveryPreview()) {
    const original = file.approval;
    if (pin.scopeDigest !== hostedMissionScopeDigest(lineage.scope) || pin.commit !== lineage.commit ||
        pin.repository !== lineage.repository || pin.missionId !== lineage.missionId ||
        run.runId !== pin.runId || run.actorId !== lineage.operatorId || run.startingBranch !== lineage.scope.branch ||
        original?.payload?.nonce !== pin.nonce || original.payload.missionId !== pin.missionId ||
        original.payload.operatorId !== lineage.operatorId || original.payload.commit !== pin.commit ||
        original.payload.scopeDigest !== pin.scopeDigest || run.disposableAttempt?.approvalDigest !== digest(original.signatureBase64))
        throw Error("RECOVERY_ORIGINAL_APPROVAL_LINEAGE");
    validateProtectedPlaybookMissionFile(file, originalPlanReadyPublicKey(pin, operatorPublicKey), new Date(original.payload.issuedAt));
    await github.assertRecoveryPublicationBase(pin.repository, pin.commit, publicationBase);
    const before = Buffer.from(file.target.before, "utf8");
    const expectedBlob = createHash("sha1").update("blob " + before.length + "\0").update(before).digest("hex");
    if (await github.getTrackedFileBlob(pin.repository, publicationBase, lineage.scope.path) !== expectedBlob)
        throw Error("RECOVERY_TARGET_PREIMAGE");
}

export function buildProtectedPlaybookMissionFile(
    approval: SignedHostedMissionApproval,
    sourceCheckout: string,
    proposedContentPath: string,
    trustedOperatorPublicKeyPem?: string,
    now = new Date()
): ProtectedPlaybookMissionFile {
    if (approval.payload.repository !== MB03_PLAYBOOK_REPOSITORY ||
        approval.payload.commit !== MB03_PLAYBOOK_SOURCE_SHA ||
        !(approval.payload.missionId in MB03_MISSION_SCOPES)) {
        throw new Error("Approval is not for the reviewed MB-03 Playbook source.");
    }
    if (sourceHead(sourceCheckout) !== approval.payload.commit) {
        throw new Error("Pinned Playbook checkout does not match the signed source SHA.");
    }
    const missionId = approval.payload.missionId as keyof typeof MB03_MISSION_SCOPES;
    const scope = MB03_MISSION_SCOPES[missionId];
    if (approval.payload.scopeDigest !== hostedMissionScopeDigest(scope)) {
        throw new Error("Signed scope does not match the reviewed mission scope.");
    }
    if (trustedOperatorPublicKeyPem && !verifyHostedMissionApproval(approval, {
        missionId, repository: MB03_PLAYBOOK_REPOSITORY, commit: MB03_PLAYBOOK_SOURCE_SHA,
        operatorId: approval.payload.operatorId, scope
    }, trustedOperatorPublicKeyPem, now)) {
        throw new Error("Signed approval is invalid, expired, or outside the reviewed scope.");
    }
    const before = trackedFileAtCommit(sourceCheckout, approval.payload.commit, scope.path, 256 * 1024);
    const after = boundedRegularFile(proposedContentPath, 256 * 1024);
    if (digest(after) !== scope.contentSha256) {
        throw new Error("Proposed content digest does not match the signed mission scope.");
    }
    const target = Object.freeze({ missionId, before, after });
    assertPlaybookRemoteTarget(target);
    const mission = createRemotePlaybookMission(
        MB03_PLAYBOOK_SOURCE_SHA, MB03_PROTECTED_PACKAGE_BINDINGS.workerId,
        MB03_PROTECTED_PACKAGE_BINDINGS.stateNamespace, approval.payload.nonce, target
    );
    const request = buildPackageRequest(missionId, scope.branch, MB03_PLAYBOOK_SOURCE_SHA, approval.payload.operatorId, approval.payload.nonce);
    const result: ProtectedPlaybookMissionFile = { request, approval, mission, scope, target };
    validateProtectedPlaybookMissionFile(result);
    return result;
}

function buildPackageRequest(missionId: string, branch: string, commit: string, actorId: string, nonce: string): ProductionMissionRequest {
    return {
        systemId: MB03_PROTECTED_PACKAGE_BINDINGS.systemId,
        actorId,
        authorizationArtifactId: `hosted-approval:${nonce}`,
        repository: MB03_PLAYBOOK_REPOSITORY,
        branch,
        commit,
        approvedMissionIds: [missionId],
        autonomousContinuation: false,
        maximumMissions: 1,
        triggerSource: "CLI",
        buildChannel: {
            channelId: MB03_PROTECTED_PACKAGE_BINDINGS.channelId,
            systemId: MB03_PROTECTED_PACKAGE_BINDINGS.systemId,
            operatingSystemId: MB03_PROTECTED_PACKAGE_BINDINGS.operatingSystemId,
            connectorId: MB03_PROTECTED_PACKAGE_BINDINGS.connectorId,
            repository: MB03_PLAYBOOK_REPOSITORY,
            domainRegistrationIds: [MB03_PROTECTED_PACKAGE_BINDINGS.domainRegistrationId]
        }
    };
}

function rehearsalPublicKeyFingerprint(publicKeyPem: string): string {
    let fingerprint: string;
    try {
        fingerprint = ed25519PublicPemFingerprint(publicKeyPem);
    } catch {
        throw new Error("Protected rehearsal package requires a distinct test public key.");
    }
    // This staging key attests workers. It cannot authorize a rehearsal mission.
    if (fingerprint === "e4a807a070776cc37dae41c597a24d88a19c5a5d77feae187d57fec37e83345d") {
        throw new Error("The staging provider key cannot serve as the rehearsal operator key.");
    }
    const historicalFingerprint = ed25519PublicPemFingerprint(originalPlanReadyPublicKey(interruptedPlan, ""));
    if ([recoveryKeyFingerprint, historicalFingerprint].includes(fingerprint)) {
        throw new Error("Protected rehearsal package requires a distinct test public key.");
    }
    return fingerprint;
}

function requireRehearsalOperatorId(operatorId: unknown): void {
    if (typeof operatorId !== "string" || !operatorId || operatorId !== operatorId.trim()) {
        throw new Error("Expected a nonempty test operator ID without surrounding whitespace.");
    }
}

/** Describe the exact test payload and canonical bytes for independent custody review. */
export function previewProtectedRehearsalApproval(operatorId: string, bindings: RehearsalPackageBindings, now = new Date()) {
    const { storageId, writerBotId, publicKeyPem } = bindings;
    const stateNamespace = `mb03-rehearsal-${storageId}`;
    requireRehearsalOperatorId(operatorId);
    if (!Number.isSafeInteger(writerBotId) || writerBotId < 1 ||
        !isPlaybookRehearsalScope({ missionId: REHEARSAL_MISSION, repository: MB03_PLAYBOOK_REPOSITORY,
            stateNamespace, attemptId: storageId })) {
        throw new Error("Expected a rehearsal storage UUID and positive writer bot ID.");
    }
    if (bindings.a1ManifestSha256 !== undefined && !matchesA1Mode(storageId, bindings.ackDrill)) throw Error("A1 requires the reviewed rehearsal mode.");
    const testPublicKeySha256 = rehearsalPublicKeyFingerprint(publicKeyPem);
    const payload: SignedHostedRehearsalApproval["payload"] = {
        schema: "pbos.hosted-disposable-rehearsal.v1", missionId: REHEARSAL_MISSION,
        repository: MB03_PLAYBOOK_REPOSITORY, commit: rehearsalWorker.source, operatorId,
        scopeDigest: hostedRehearsalScopeDigest(REHEARSAL_SCOPE, stateNamespace, writerBotId, bindings.ackDrill),
        issuedAt: now.toISOString(), expiresAt: new Date(now.getTime() + 15 * 60_000).toISOString(), nonce: storageId,
        ...(bindings.a1ManifestSha256 !== undefined && {a1ManifestSha256: bindings.a1ManifestSha256})
    };
    return { status: "REHEARSAL_APPROVAL_PREVIEW", payload, scope: REHEARSAL_SCOPE, stateNamespace,
        job: storageRoutes.rehearsalJob, publicationRepository: rehearsalRepository,
        publicationBaseRef: rehearsalFixture.baseRef, publicationBaseSha: rehearsalFixture.baseSha,
        publicationBranch: rehearsalBranch(storageId, bindings.ackDrill), writerBotId, testPublicKeySha256,
        signingBytesBase64: hostedApprovalSigningBytes(payload).toString("base64"),
        rehearsalExecutionAuthorized: false, missionExecutionAuthorized: false } as const;
}

export function validateProtectedRehearsalFile(file: ProtectedRehearsalFile, bindings: RehearsalPackageBindings, now = new Date()): void {
    const { approval, request, mission, scope, target } = file;
    const { storageId, writerBotId, publicKeyPem } = bindings;
    const namespace = `mb03-rehearsal-${storageId}`;
    const { operatorId, nonce } = approval.payload;
    requireRehearsalOperatorId(operatorId);
    if ((bindings.a1ManifestSha256 !== undefined && approval.payload.a1ManifestSha256 !== bindings.a1ManifestSha256) ||
        !Number.isSafeInteger(writerBotId) || writerBotId < 1 || nonce !== storageId ||
        !isPlaybookRehearsalScope(mission) || target.missionId !== REHEARSAL_MISSION ||
        target.after !== REHEARSAL_OUTPUT || digest(target.before) !== rehearsalWorker.beforeSha256 ||
        !isDeepStrictEqual(scope, REHEARSAL_SCOPE) ||
        !isDeepStrictEqual(mission, createRemotePlaybookMission(rehearsalWorker.source, MB03_PROTECTED_PACKAGE_BINDINGS.workerId,
            namespace, nonce, target)) ||
        !isDeepStrictEqual(request, buildPackageRequest(REHEARSAL_MISSION, REHEARSAL_SCOPE.branch, rehearsalWorker.source, operatorId, nonce))) {
        throw new Error("Protected rehearsal package does not match its reviewed scope.");
    }
    rehearsalPublicKeyFingerprint(publicKeyPem);
    if (!verifyHostedRehearsalApproval(approval, { missionId: REHEARSAL_MISSION, repository: MB03_PLAYBOOK_REPOSITORY,
        commit: rehearsalWorker.source, operatorId, scope: REHEARSAL_SCOPE }, namespace, writerBotId, publicKeyPem, now, bindings.ackDrill)) {
        throw new Error("Protected rehearsal approval signature or lineage is invalid.");
    }
}

/** Join an already signed test approval with the exact reviewed fixture bytes. */
export function buildProtectedRehearsalFile(approval: SignedHostedRehearsalApproval, before: string,
    bindings: RehearsalPackageBindings, now = new Date()): ProtectedRehearsalFile {
    const target = { missionId: REHEARSAL_MISSION, before, after: REHEARSAL_OUTPUT } as const;
    const { operatorId, nonce } = approval.payload;
    const result = { approval, target, scope: REHEARSAL_SCOPE,
        request: buildPackageRequest(REHEARSAL_MISSION, REHEARSAL_SCOPE.branch, rehearsalWorker.source, operatorId, nonce),
        mission: createRemotePlaybookMission(rehearsalWorker.source, MB03_PROTECTED_PACKAGE_BINDINGS.workerId,
            `mb03-rehearsal-${bindings.storageId}`, nonce, target) };
    validateProtectedRehearsalFile(result, bindings, now);
    return result;
}

function printRehearsalApprovalPreview(args: string[]): void {
    const ackDrill = args.at(-1) === "--ack-drill";
    if (ackDrill) args = args.slice(0, -1);
    const [publicKeyPath, storageId, bot, operatorId] = args;
    if (args.length !== 4 || !publicKeyPath || !storageId || !operatorId || !/^[1-9][0-9]*$/.test(bot)) {
        throw new Error("Usage: mb03-mission-package --preview-disposable-rehearsal <test-public.pem> <storage-uuid> <writer-bot-id> <test-operator-id> [--ack-drill]");
    }
    const preview = previewProtectedRehearsalApproval(operatorId,
        { storageId, ackDrill, writerBotId: Number(bot), publicKeyPem: boundedRegularFile(publicKeyPath, 16 * 1024) });
    process.stdout.write(JSON.stringify(preview) + "\n");
}

function writeRehearsalPackage(args: string[]): void {
    const ackDrill = args.at(-1) === "--ack-drill";
    if (ackDrill) args = args.slice(0, -1);
    const [approvalPath, preimagePath, outputPath, publicKeyPath, storageId, bot] = args;
    if (args.length !== 6 || !approvalPath || !preimagePath || !outputPath || !publicKeyPath || !storageId || !/^[1-9][0-9]*$/.test(bot)) {
        throw new Error("Usage: mb03-mission-package --disposable-rehearsal <test-approval.json> <reviewed-preimage> <output.json> <test-public.pem> <storage-uuid> <writer-bot-id> [--ack-drill]");
    }
    const approval = JSON.parse(boundedRegularFile(approvalPath, 64 * 1024)) as SignedHostedRehearsalApproval;
    const packageFile = buildProtectedRehearsalFile(approval, boundedRegularFile(preimagePath, 256 * 1024),
        { storageId, ackDrill, writerBotId: Number(bot), publicKeyPem: boundedRegularFile(publicKeyPath, 16 * 1024) });
    const destination = resolve(outputPath);
    const directory = dirname(destination);
    if (realpathSync(directory) !== directory) throw new Error("Rehearsal package output directory must be canonical.");
    writeFileSync(destination, JSON.stringify(packageFile), { encoding: "utf8", mode: 0o600, flag: "wx" });
    process.stdout.write(JSON.stringify({ status: "REHEARSAL_PACKAGED", missionId: REHEARSAL_MISSION, output: destination }) + "\n");
}

function writeMissionPackage(args: string[]): void {
    const [approvalPath, sourceCheckout, proposedContentPath, outputPath, publicKeyPath] = args;
    if (!approvalPath || !sourceCheckout || !proposedContentPath || !outputPath) {
        throw new Error("Usage: mb03-mission-package <approval.json> <source-checkout> <proposed-content> <output.json> [operator-public.pem]");
    }
    const approval = JSON.parse(boundedRegularFile(approvalPath, 64 * 1024)) as SignedHostedMissionApproval;
    const publicPem = publicKeyPath ? boundedRegularFile(publicKeyPath, 16 * 1024) : undefined;
    const packageFile = buildProtectedPlaybookMissionFile(approval, sourceCheckout, proposedContentPath, publicPem);
    const destination = resolve(outputPath);
    writeFileSync(destination, JSON.stringify(packageFile), { encoding: "utf8", mode: 0o600, flag: "wx" });
    chmodSync(destination, 0o600);
    process.stdout.write(JSON.stringify({ status: "PACKAGED", missionId: approval.payload.missionId, output: destination }) + "\n");
}

/** Local-only CLI. It writes a package with mode 0600 and never handles a private key. */
if (require.main === module) {
    if (process.argv[2] === "--inspect-rehearsal-public-key") {
        const args = process.argv.slice(3);
        if (args.length !== 1 || !args[0]) throw new Error("Pass the dedicated rehearsal public PEM file only.");
        const operatorPublicKeySha256 = rehearsalPublicKeyFingerprint(boundedRegularFile(args[0], 16 * 1024));
        process.stdout.write(JSON.stringify({ operatorPublicKeySha256 }) + "\n");
    } else if (process.argv[2] === "--preview-disposable-rehearsal") {
        printRehearsalApprovalPreview(process.argv.slice(3));
    } else if (process.argv[2] === "--disposable-rehearsal") {
        writeRehearsalPackage(process.argv.slice(3));
    } else {
        writeMissionPackage(process.argv.slice(2));
    }
}
