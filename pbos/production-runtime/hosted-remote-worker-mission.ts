import {
    verifyAuthenticatedForwardDecision,
    constructForwardDeploymentDecision,
    type ForwardDecisionInputs
} from "./mission-forward-decision";

import { GitHubAppPlaybookPrApi } from "./github-app-playbook-pr-api";
/**
 * Governed MB-03 hosted REMOTE-WORKER boundary (not the documentation compiler).
 *
 * Uses the existing signed hosted admission, durable Neon lease/nonce,
 * ProductionMissionRunner, and independently signed remote provider receipts.
 * Never publishes a PR, promotes a snapshot, certifies or deploys anything.
 * Exact output is encrypted into a fenced checkpoint for independent review.
 */
import { createHash } from "node:crypto";
import type { ProductionMissionRunner, ProductionMissionRequest, ProductionMissionExecutor } from "./production-mission-runner";
import { rehearsalCheckpointMissionId, runHostedApprovedMission, runHostedApprovedRehearsal,
    type HostedExecutionDependencies, type HostedExecutionLease } from "./hosted-approved-mission";
import type { SignedHostedMissionApproval, SignedHostedRehearsalApproval, HostedMissionScope, SignedTerminalSuccessorApproval, PlanReadyRecoveryAuthorization } from "./hosted-signed-mission-approval";
import type { FencedPrResult } from "./fenced-playbook-pr-executor";
import type { NeonFencedMissionCheckpoint } from "./neon-fenced-mission-checkpoint";
import { evidenceDigest, evidenceJson, evidenceSha256 } from "../master-builder/remote-attestation";
import type { Mb03Mission } from "../master-builder/mb03-disposable-mission";
import { isExactDisposableFile } from "../master-builder/disposable-change-boundary";
import {
    MAX_REMOTE_FILE_BYTES, MAX_REMOTE_TTL_MS, verifyProvision, verifyRemoteReturn, verifyRemoteDisposal, verifyBoundRemoteDisposal
} from "../master-builder/trusted-remote-worker";
import type {
    RemoteWorkerBinding, TrustedRemoteWorkerProvider, RemoteWorkerTrust
} from "../master-builder/trusted-remote-worker";
import { isApprovedPlaybookMissionBranch, playbookRemotePath } from "../master-builder/playbook-remote-mission";
import reviewed from "../../infra/mb03/mission-001-continuation-review.json";
import forwardCandidate from "../../infra/mb03/mission-001-forward-candidate.json";
import {
    assertForwardExecutionAuthorized,
    assertForwardCustodianKey,
    assertForwardProviderKey,
    expectedForwardClaim,
    forwardCandidateDigest
} from "./mission-forward-claim";
import {
    verifyForwardContinuationApproval,
    type SignedForwardContinuationApproval
} from "./hosted-signed-mission-approval";
import { successorLineage } from "./terminal-successor-admission";


export interface HostedRemoteWorkerInput<Approval = SignedHostedMissionApproval> {
    readonly request: ProductionMissionRequest;
    readonly approval: Approval;
    readonly mission: Mb03Mission;
    readonly scope: HostedMissionScope;
}

export interface HostedRemoteWorkerAdapters {
    readonly runner: ProductionMissionRunner;
    readonly admission: HostedExecutionDependencies;
    readonly provider: TrustedRemoteWorkerProvider;
    readonly trust: Omit<RemoteWorkerTrust, "archive"> & {
        readonly archive: { preserve(value: unknown): string | Promise<string> };
    };
    readonly trustedWorkerId: string;
    readonly checkpoints: Pick<NeonFencedMissionCheckpoint, "commit">;
    readonly sealCheckpoint: (plaintext: Uint8Array) => Promise<Uint8Array>;
}

type WorkerInput = HostedRemoteWorkerInput<SignedHostedMissionApproval | SignedHostedRehearsalApproval>;

function assertBoundedInput(input: WorkerInput, adapters: HostedRemoteWorkerAdapters): void {
    const { request, approval, mission, scope } = input;
    const { provider, trust, admission, trustedWorkerId } = adapters;
    if (provider.mode !== "isolated-remote" || trust.allowFixture ||
        !trust.authorityId || !trust.providerId || !trustedWorkerId ||
        !evidenceSha256(trust.isolationProfile) ||
        !Number.isSafeInteger(trust.timeoutMs) || trust.timeoutMs < 1000 ||
        trust.timeoutMs > MAX_REMOTE_TTL_MS ||
        trust.publicKey.type !== "public" || trust.publicKey.asymmetricKeyType !== "ed25519") {
        throw new Error("A separately attested, non-fixture remote provider is required.");
    }
    if (mission.environment !== "DISPOSABLE" || !mission.missionId ||
        mission.missionId !== approval.payload.missionId ||
        mission.repository !== request.repository || mission.repository !== approval.payload.repository ||
        mission.sourceSha !== request.commit || mission.sourceSha !== approval.payload.commit ||
        !/^[a-f0-9]{40}$/.test(mission.sourceSha) ||
        mission.workerId !== trustedWorkerId ||
        mission.stateNamespace !== admission.disposableNamespace ||
        mission.attemptId !== approval.payload.nonce ||
        request.actorId !== approval.payload.operatorId ||
        request.authorizationArtifactId !== "hosted-approval:" + approval.payload.nonce ||
        request.approvedMissionIds?.length !== 1 ||
        request.approvedMissionIds[0] !== mission.missionId ||
        request.autonomousContinuation !== false || request.maximumMissions !== 1 ||
        request.triggerSource === "CONTINUATION" ||
        !isApprovedPlaybookMissionBranch(request.branch) ||
        scope.branch !== request.branch || !scope.path || !evidenceSha256(scope.contentSha256) ||
        mission.allowedPaths.length !== 1 || mission.allowedPaths[0] !== scope.path ||
        !isExactDisposableFile(scope.path)) {
        throw new Error("Hosted remote mission and signed exact-file scope differ.");
    }
}

/** A verified provider return is only BUILD evidence. No self-certification. */
export async function executeHostedRemoteWorkerMission(
    input: HostedRemoteWorkerInput, adapters: HostedRemoteWorkerAdapters
) {
    assertBoundedInput(input, adapters);
    return runHostedApprovedMission(
        adapters.runner, input.request, input.approval, adapters.admission, input.scope,
        (candidate, lease) => candidate.missionId !== input.mission.missionId ? undefined :
            remoteExecutor(input, adapters, lease)
    );
}

export interface HostedRehearsalPublication {
    readonly execution: string;
    readonly executionStartedAt: number;
    readonly writerBotId: number;
    readonly writerGrant: string;
    readonly ackDrill?: boolean;
    readonly readEvidence: (digest: string) => Promise<Buffer>;
}

export async function executeHostedRemoteWorkerRehearsal(
    input: HostedRemoteWorkerInput<SignedHostedRehearsalApproval>, adapters: HostedRemoteWorkerAdapters,
    publication: HostedRehearsalPublication, request?: typeof fetch
) {
    assertBoundedInput(input, adapters);
    const { approval, mission, scope } = input;
    const { execution, executionStartedAt, writerBotId, writerGrant, readEvidence } = publication;
    if (!/^projects\/(?:pbos-genesis-staging|211508256780)\/locations\/us-west1\/jobs\/pbos-mb03-playbook-rehearsal\/executions\/pbos-mb03-playbook-rehearsal-[a-z0-9]+$/.test(execution) ||
        !Number.isSafeInteger(executionStartedAt) || executionStartedAt < Date.parse(approval.payload.issuedAt) ||
        executionStartedAt > Date.now() || !writerGrant || !adapters.admission.durableStateVerified ||
        mission.sourceSha !== reviewed.decision.originalSource || mission.missionId !== "MB03-MISSION-001" ||
        scope.path !== playbookRemotePath("MB03-MISSION-001") ||
        scope.contentSha256 !== evidenceDigest("# Disposable MB-03 worker edit verified\n")) {
        throw new Error("Disposable rehearsal execution, scope or publication binding invalid.");
    }
    let output: { checkpoint: Buffer; binding: RemoteWorkerBinding; evidenceId: string } | undefined;
    let draft: FencedPrResult | undefined;
    const sequence = await runHostedApprovedRehearsal(adapters.runner, input.request, approval, adapters.admission,
        scope, writerBotId, (candidate, lease, current) => candidate.missionId !== mission.missionId ? undefined :
            remoteExecutor(input, { ...adapters, admission: { ...adapters.admission, assertFencedLease: current } }, lease,
                undefined, (checkpoint, binding, evidenceId, version) => {
                    if (version !== 1n || !evidenceSha256(evidenceId)) throw new Error("Disposable checkpoint version or archive identity invalid.");
                    output = { checkpoint: Buffer.from(checkpoint), binding, evidenceId };
                }),
        {
            ackDrill: publication.ackDrill,
            verifyPublication: () => GitHubAppPlaybookPrApi.verifyRehearsalPublicationReadiness(writerGrant, approval.payload.expiresAt, approval.payload.nonce, request, publication.ackDrill),
            async finish(result, lease, current) {
                if (result.stopReason !== "INDEPENDENT_VERIFICATION_REQUIRED" || result.runs.length !== 1 || !output ||
                    !result.runs[0].evidenceIds.includes(output.evidenceId) ||
                    !result.runs[0].evidenceIds.includes("hosted-remote-checkpoint:v1")) {
                    throw new Error("Disposable rehearsal did not retain the verified worker output.");
                }
                const { checkpoint, binding, evidenceId } = output;
                const archive = await readEvidence(evidenceId);
                draft = await GitHubAppPlaybookPrApi.publishRehearsalOutput(writerGrant, approval.payload.expiresAt,
                    { workerLease: lease, publisherLeases: adapters.admission }, current, {
                        execution, executionStartedAt, executionAttemptNonce: approval.payload.nonce,
                        writerBotId, ackDrill: publication.ackDrill, checkpointSha256: evidenceDigest(checkpoint), binding, trust: adapters.trust
                    }, checkpoint, archive, "publish", request);
            }
        });
    if (!draft || !output) throw new Error("Disposable rehearsal did not publish a draft.");
    return { sequence, draft, workerEvidenceSha256: output.evidenceId, checkpointSha256: evidenceDigest(output.checkpoint),
        modelBindingSha256: evidenceDigest(evidenceJson(output.binding)) };
}

/** Explicit backend interface only. The caller owns the already-acquired fence
 * through handoff, execution and any later publication. */
export async function continueHostedRemoteWorkerMission(input: HostedRemoteWorkerInput, adapters: HostedRemoteWorkerAdapters,
    recovery: PlanReadyRecoveryAuthorization, fence: HostedExecutionLease,
    github: Pick<GitHubAppPlaybookPrApi, "assertRecoveryPublicationBase">,
    transfer?: () => Promise<void>, committed?: (plaintext: Uint8Array) => void) {
    assertBoundedInput(input, adapters);
    return adapters.runner.continueHostedPlanReady(input.request, input.approval, input.scope, recovery,
        adapters.admission, fence, github, remoteExecutor(input, adapters, fence, recovery, committed), transfer);
}

/** Use the existing worker, return verification, disposal and fenced checkpoint for
 * a terminal successor. The admission caller owns the create-only claim and lease. */
export function terminalWorkerExecutor(input: HostedRemoteWorkerInput, adapters: HostedRemoteWorkerAdapters,
    lease: HostedExecutionLease, successor: SignedTerminalSuccessorApproval, committed: (bytes: Uint8Array) => void) {
    assertBoundedInput(input, adapters);
    return remoteExecutor(input, adapters, lease, undefined, committed, successor);
}

// Check the live scope at construction and immediately before worker use.
export function forwardCandidateWorkerExecutor(
    input: HostedRemoteWorkerInput,
    adapters: HostedRemoteWorkerAdapters,
    lease: HostedExecutionLease,
    approval: SignedForwardContinuationApproval,
    committed: (bytes: Uint8Array) => void,
    claim: import("./mission-forward-admission").ForwardCandidateSubmission,
    authenticatedDecision?: {
        supplied: ReturnType<
            typeof constructForwardDeploymentDecision
        >;
        observed: ForwardDecisionInputs;
    }
) {
    assertForwardExecutionAuthorized(claim?.nonce, authenticatedDecision?.supplied.decisionSha256);
    assertBoundedInput(input, adapters);

    const signed = structuredClone(approval);
    const reservation = structuredClone(claim);
    const c = forwardCandidate;
    const external = authenticatedDecision
        ? structuredClone(authenticatedDecision)
        : undefined;

    const decisionSha256 = external
        ? external.supplied.decisionSha256
        : forwardCandidateDigest;

    const pins = external
        ? external.supplied.decision.deployment
        : c.deployment;

    function authorize() {
        assertForwardExecutionAuthorized(reservation.nonce, decisionSha256);
        assertForwardCustodianKey(adapters.admission.trustedPublicKeyPem);
        expectedForwardClaim(signed.payload.nonce, decisionSha256);
        assertForwardProviderKey(adapters.trust.publicKey);

        if (
            reservation.nonce !== signed.payload.nonce ||
            reservation.decisionSha256 !== decisionSha256 ||
            !/^[1-9][0-9]*$/.test(reservation.generation) ||
            [c.originalGeneration, c.parentGeneration,
                c.spentGeneration].includes(reservation.generation)
        ) throw Error("FORWARD_WORKER_CLAIM");

        if (external) {
            verifyAuthenticatedForwardDecision({
                supplied: external.supplied,
                observed: external.observed,
                approval: signed,
                registeredPublicKey:
                    adapters.admission.trustedPublicKeyPem,
                ownerConfirmedNonce: reservation.nonce,
                now: new Date()
            });
        } else if (!verifyForwardContinuationApproval(
            signed, successorLineage,
            adapters.admission.trustedPublicKeyPem,
            new Date(), decisionSha256
        )) throw Error("FORWARD_WORKER_AUTHORITY");

        if (
            input.mission.missionId !== c.missionId ||
            input.mission.repository !== c.repository ||
            input.mission.sourceSha !== c.originalSource ||
            input.mission.workerId !== "vercel-pbos-canary-01" ||
            input.mission.stateNamespace !== "mb03-stage4-synthetic-20261125" ||
            input.scope.branch !== c.publication.branch ||
            input.scope.path !== c.publication.path ||
            input.scope.contentSha256 !== c.publication.contentSha256 ||
            adapters.trust.providerId !== pins.providerId ||
            adapters.trust.authorityId !== pins.providerAuthorityId ||
            adapters.trust.isolationProfile !== c.missionIsolationProfile ||
            lease.resource !== "pbos:mission:" + c.repository + ":" + c.missionId ||
            lease.fencingToken < 1n
        ) throw Error("FORWARD_WORKER_BINDINGS");
    }

    authorize();

    const guardedAdapters = {
        ...adapters,
        admission: {
            ...adapters.admission,
            assertFencedLease: async (current: HostedExecutionLease) => {
                authorize();

                if (
                    current.resource !== lease.resource ||
                    current.ownerId !== lease.ownerId ||
                    current.fencingToken !== lease.fencingToken
                ) throw Error("FORWARD_WORKER_FENCE");

                const valid =
                    await adapters.admission.assertFencedLease(current);
                authorize();
                return valid;
            }
        }
    };

    const execute = remoteExecutor(
        input, guardedAdapters, lease,
        undefined, committed, signed
    );

    return async (
        context: Parameters<ProductionMissionExecutor>[0]
    ) => {
        authorize();
        return execute(context);
    };
}

function remoteExecutor(input: WorkerInput, adapters: HostedRemoteWorkerAdapters, lease: HostedExecutionLease,
    recovery?: PlanReadyRecoveryAuthorization, committed?: (plaintext: Uint8Array, binding: RemoteWorkerBinding,
        evidenceId: string, version: bigint) => void, successor?: SignedTerminalSuccessorApproval | SignedForwardContinuationApproval): ProductionMissionExecutor {
    const authority = successor ?? recovery?.approval ?? input.approval;
    const forward = successor?.payload.schema === "pbos.hosted-forward-continuation.v1";
    const rehearsal = authority.payload.schema === "pbos.hosted-disposable-rehearsal.v1";
    const checkpointMissionId = rehearsal ? rehearsalCheckpointMissionId(authority.payload.nonce) : input.mission.missionId;
    return async ({ mission: candidate }) => {
        const startedAt = Date.now();
        const deadlineMs = Math.min(startedAt + adapters.trust.timeoutMs, Date.parse(authority.payload.expiresAt));
        if (!(deadlineMs > startedAt + 500)) throw new Error("Hosted remote deadline is exhausted.");
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(new Error("Hosted remote worker timed out.")), deadlineMs - startedAt);
        const binding: RemoteWorkerBinding = Object.freeze({
            authorityId: adapters.trust.authorityId,
            fence: lease.ownerId,
            approvalDigest: createHash("sha256").update(authority.signatureBase64).digest("hex"),
            mission: successor ? { ...input.mission, attemptId: successor.payload.nonce } : input.mission,
            deadline: new Date(deadlineMs).toISOString()
        });
        let cleanupProof: {
            provision: ReturnType<typeof verifyProvision>;
            envelope: Awaited<ReturnType<TrustedRemoteWorkerProvider["provision"]>>;
            earliestDisposal: number;
        } | undefined;
        let returnArchived = false;
        let disposed: ReturnType<TrustedRemoteWorkerProvider["dispose"]> | undefined;
        const dispose = () => disposed ??= Promise.resolve().then(() => adapters.provider.dispose(binding));
        const onAbort = () => { void dispose().catch(() => undefined); };
        controller.signal.addEventListener("abort", onAbort, { once: true });
        try {
            if (!(await adapters.admission.assertFencedLease(lease))) throw new Error("Remote worker lease lost.");
            controller.signal.throwIfAborted();
            const provisionEnvelope = structuredClone(await adapters.provider.provision(binding, controller.signal));
            const provision = verifyProvision(binding, provisionEnvelope, adapters.trust, Date.now());
            cleanupProof = { provision, envelope: provisionEnvelope,
                earliestDisposal: Math.max(startedAt, Date.parse(provision.issuedAt)) };
            controller.signal.throwIfAborted();
            if (!(await adapters.admission.assertFencedLease(lease))) throw new Error("Remote worker lease lost.");
            const delivered = structuredClone(await adapters.provider.execute(binding, {
                title: candidate.title, rationale: candidate.rationale
            }, controller.signal));
            controller.signal.throwIfAborted();
            const remote = verifyRemoteReturn(binding, provision, delivered.receipt, adapters.trust.publicKey, Date.now());
            cleanupProof.earliestDisposal = Date.parse(remote.completedAt);
            if (!Array.isArray(delivered.files) || delivered.files.length !== 1 ||
                delivered.files[0].path !== input.scope.path ||
                typeof delivered.files[0].contentBase64 !== "string") {
                throw new Error("Remote worker returned files outside the signed scope.");
            }
            const encoded = delivered.files[0].contentBase64;
            if (encoded.length > 4 * Math.ceil(MAX_REMOTE_FILE_BYTES / 3)) {
                throw new Error("Remote worker output exceeds its bound.");
            }
            const bytes = Buffer.from(encoded, "base64");
            if (!bytes.length || bytes.length > MAX_REMOTE_FILE_BYTES || bytes.toString("base64") !== encoded ||
                evidenceDigest(bytes) !== input.scope.contentSha256) {
                throw new Error("Remote output does not match its approved exact content digest.");
            }
            const manifest = [{ path: input.scope.path, digest: evidenceDigest(bytes) }];
            if (remote.outputsDigest !== evidenceDigest(evidenceJson(manifest))) {
                throw new Error("Signed remote manifest does not match output bytes.");
            }
            const disposalEnvelope = await dispose();
            if (!disposalEnvelope) throw new Error("Signed remote disposal evidence is mandatory.");
            verifyRemoteDisposal(binding, provision, disposalEnvelope, adapters.trust.publicKey,
                Date.parse(remote.completedAt), Date.now());
            controller.signal.throwIfAborted();
            if (!(await adapters.admission.assertFencedLease(lease))) throw new Error("Remote worker lease lost.");
            const evidenceId = await adapters.trust.archive.preserve({
                schema: forward
                    ? "pbos.mb03.hosted-forward-worker.v1"
                    : "pbos.mb03.hosted-remote-worker.v1",
                binding, provision: provisionEnvelope, receipt: delivered.receipt,
                disposal: disposalEnvelope, manifest, ...(recovery ? { recovery } : {}), ...(successor ? { successor } : {})
            });
            returnArchived = true;
            controller.signal.throwIfAborted();
            if (!(await adapters.admission.assertFencedLease(lease))) throw new Error("Remote worker lease lost.");
            const plaintext = Buffer.from(JSON.stringify({
                schema: "pbos.mb03.hosted-remote-output.v1",
                missionId: input.mission.missionId, repository: input.mission.repository,
                revision: input.mission.sourceSha, path: input.scope.path,
                contentBase64: encoded, remoteEvidenceDigest: evidenceId,
                ...(successor ? { successorNonce: successor.payload.nonce, decisionSha256: successor.payload.scopeDigest } : {}),
                ...(recovery ? { recoveryRunId: recovery.pin.runId, publicationBase: recovery.publicationBase,
                    recoveryNonce: authority.payload.nonce, recoveryApprovalDigest: binding.approvalDigest } : {})
            }), "utf8");
            const sealed = await adapters.sealCheckpoint(plaintext);
            if (rehearsal) {
                if (!await adapters.admission.assertFencedLease(lease) || Date.now() >= deadlineMs)
                    throw Error("Rehearsal authorization lost before checkpoint.");
                controller.signal.throwIfAborted();
            }
            const version = await adapters.checkpoints.commit(
                lease, checkpointMissionId, input.mission.repository, 0n, sealed
            );
            controller.signal.throwIfAborted();
            if (!(await adapters.admission.assertFencedLease(lease))) throw new Error("Remote worker lease lost.");
            if ((recovery || successor) && version !== 1n) throw Error("RECOVERY_CHECKPOINT_VERSION");
            committed?.(plaintext, binding, evidenceId, version);
            return {
                outputs: { revision: input.mission.sourceSha, providerEvidenceDigest: evidenceId },
                evidenceIds: [evidenceId, "hosted-remote-checkpoint:v" + version.toString(),
                    ...(recovery ? ["recovered-output:" + evidenceDigest(plaintext)] : [])],
                validations: [{ name: "Signed remote return and disposal; independent acceptance pending",
                    passed: true, durationMs: Date.now() - startedAt, evidenceId }],
                evidenceNeedsIndependentReview: true
            };
        } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            let disposal;
            try {
                disposal = await dispose();
            } catch (cleanupError) {
                if (cleanupError === error) throw error;
                throw new Error(`${reason} Remote worker cleanup also failed; reconcile the existing attempt.`,
                    { cause: error });
            }
            if (cleanupProof && !returnArchived) {
                let evidenceId;
                try {
                    const observed = structuredClone(disposal);
                    if (!observed) throw new Error("Signed remote disposal evidence is mandatory.");
                    verifyRemoteDisposal(binding, cleanupProof.provision, observed,
                        adapters.trust.publicKey, cleanupProof.earliestDisposal, Date.now());
                    evidenceId = await adapters.trust.archive.preserve({
                        schema: "pbos.mb03.failed-worker-disposal.v1", binding,
                        provision: cleanupProof.envelope, disposal: observed,
                    });
                    if (!evidenceSha256(evidenceId)) throw new Error("Invalid disposal evidence digest.");
                } catch {
                    throw new Error(`${reason} Signed disposal evidence could not be verified or retained.`, { cause: error });
                }
                throw new Error(`${reason} Verified worker disposal ${evidenceId}.`, { cause: error });
            }
            if ((successor || rehearsal) && !cleanupProof && disposal) {
                let evidenceId;
                try {
                    verifyBoundRemoteDisposal(binding, adapters.trust.providerId, disposal,
                        adapters.trust.publicKey, startedAt, Date.now());
                    evidenceId = await adapters.trust.archive.preserve({
                        schema: "pbos.mb03.failed-provision-disposal.v1", binding, disposal,
                    });
                    if (rehearsal && !evidenceSha256(evidenceId)) throw new Error("Invalid disposal evidence digest.");
                } catch {
                    throw new Error(`${reason} Signed disposal evidence could not be verified or retained.`, { cause: error });
                }
                if (rehearsal) throw new Error(`${reason} Verified worker disposal ${evidenceId}.`, { cause: error });
            }
            throw error;
        } finally {
            clearTimeout(timer);
            controller.signal.removeEventListener("abort", onAbort);
        }
    };
}
