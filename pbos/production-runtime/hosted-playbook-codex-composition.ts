/**
 * MB-03 hosted Playbook Codex composition.
 *
 * This is the single binding between the previously separate governed
 * Ed25519/Neon mission runner and the isolated, provider-attested Vercel
 * Playbook Codex worker. The existing runner owns admission and leases.
 * This module creates no signing keys, approvals, Genesis state, or workers.
 * Its call to execute is the real remote mutation boundary and remains gated.
 */
import { isDeepStrictEqual } from "node:util";
import {
    assertPlaybookRemoteTarget, createRemotePlaybookMission, PLAYBOOK_REMOTE_REPOSITORY
} from "../master-builder/playbook-remote-mission";
import {
    VercelPlaybookProvider, type VercelPlaybookPolicy
} from "../master-builder/vercel-remote-provider";
import { remoteKeyFingerprint } from "../master-builder/remote-attestation";
import type { GcsRemoteDispatchJournal } from "../master-builder/remote-dispatch-journal";
import type { HttpsModelLeaseIssuer } from "../master-builder/remote-model-credential";
import {
    continueHostedRemoteWorkerMission, executeHostedRemoteWorkerMission, executeHostedRemoteWorkerRehearsal,
    type HostedRemoteWorkerInput, type HostedRemoteWorkerAdapters, type HostedRehearsalPublication
} from "./hosted-remote-worker-mission";
import { withHostedFence, type HostedExecutionLease } from "./hosted-approved-mission";
import type { GitHubAppPlaybookPrApi } from "./github-app-playbook-pr-api";
import { publishPlanReadyOutput } from "./hosted-plan-ready-publication";
import { hostedMissionScopeDigest, hostedRehearsalScopeDigest, verifyPlanReadyRecoveryApproval,
    type PlanReadyRecoveryAuthorization, type SignedHostedMissionApproval, type SignedHostedRehearsalApproval } from "./hosted-signed-mission-approval";

export interface HostedPlaybookCodexComposition<Approval = SignedHostedMissionApproval> {
    readonly input: HostedRemoteWorkerInput<Approval>;
    readonly policy: VercelPlaybookPolicy;
    readonly adapters: Omit<HostedRemoteWorkerAdapters, "provider" | "trustedWorkerId">;
}

/**
 * No side effects. Refuse to compose a mismatched mission before its approval
 * nonce, lease, model credential or sandbox can be consumed.
 */
export function prepareHostedPlaybookCodexMission(
    input: HostedPlaybookCodexComposition,
    sandbox?: ConstructorParameters<typeof VercelPlaybookProvider>[1]
): HostedRemoteWorkerAdapters {
    return prepareHostedWorker(input, hostedMissionScopeDigest(input.input.scope), sandbox);
}

function prepareHostedWorker(input: HostedPlaybookCodexComposition<SignedHostedMissionApproval | SignedHostedRehearsalApproval>,
    scopeDigest: string, sandbox?: ConstructorParameters<typeof VercelPlaybookProvider>[1]): HostedRemoteWorkerAdapters {
    const { request, approval, mission, scope } = input.input;
    const { policy, adapters } = input;
    const target = assertPlaybookRemoteTarget(policy.playbook);
    const expected = createRemotePlaybookMission(
        policy.sourceSha, policy.workerId, adapters.admission.disposableNamespace,
        approval.payload.nonce, policy.playbook
    );

    if (!isDeepStrictEqual(mission, expected) ||
        request.repository !== PLAYBOOK_REMOTE_REPOSITORY ||
        request.commit !== policy.sourceSha ||
        approval.payload.repository !== request.repository ||
        approval.payload.commit !== request.commit ||
        approval.payload.missionId !== policy.playbook.missionId ||
        scope.path !== target.path ||
        scope.contentSha256 !== target.afterSha256 ||
        scope.branch !== request.branch ||
        scopeDigest !== approval.payload.scopeDigest ||
        request.autonomousContinuation !== false || request.maximumMissions !== 1 ||
        request.approvedMissionIds?.length !== 1 ||
        request.approvedMissionIds[0] !== expected.missionId ||
        request.authorizationArtifactId !== "hosted-approval:" + approval.payload.nonce ||
        adapters.trust.authorityId !== policy.authorityId ||
        adapters.trust.providerId !== policy.providerId ||
        adapters.trust.allowFixture === true ||
        remoteKeyFingerprint(policy.signer) !== remoteKeyFingerprint(adapters.trust.publicKey)) {
        throw new Error("MB-03 hosted Playbook Codex execution is not bound to its exact reviewed authority.");
    }

    const provider = new VercelPlaybookProvider(policy, sandbox);
    if (provider.isolationProfile !== adapters.trust.isolationProfile) {
        throw new Error("MB-03 hosted worker image, model, or isolation profile is not approved.");
    }
    return {
        ...adapters,
        trustedWorkerId: policy.workerId,
        provider
    };
}

/**
 * Dispatches only under the existing Ed25519, Genesis, host-attestation and
 * durable Neon-fence checks. A signed provider return is not certification:
 * the runner pauses for independent verification.
 */
export async function executeHostedPlaybookCodexMission(
    composition: HostedPlaybookCodexComposition,
    sandbox?: ConstructorParameters<typeof VercelPlaybookProvider>[1]
) {
    const adapters = prepareHostedPlaybookCodexMission(composition, sandbox);
    return executeHostedRemoteWorkerMission(composition.input, adapters);
}

/** A disposable rehearsal keeps the source fence through exact-output publication. */
export async function executeHostedPlaybookCodexRehearsal(
    composition: HostedPlaybookCodexComposition<SignedHostedRehearsalApproval>,
    publication: HostedRehearsalPublication & { journal: GcsRemoteDispatchJournal; modelLeases: HttpsModelLeaseIssuer },
    sandbox?: ConstructorParameters<typeof VercelPlaybookProvider>[1], request?: typeof fetch
) {
    const digest = hostedRehearsalScopeDigest(composition.input.scope, composition.adapters.admission.disposableNamespace,
        publication.writerBotId, publication.ackDrill);
    const adapters = prepareHostedWorker({ ...composition, policy: { ...composition.policy,
        scriptedAckDrill: publication.ackDrill === true, dispatch: publication.journal.forRehearsal(),
        modelLeases: publication.modelLeases.forRehearsal(publication.ackDrill ? "ack-drill" : "full") } }, digest, sandbox);
    return executeHostedRemoteWorkerRehearsal(composition.input, adapters, publication, request);
}

/** Continue one reviewed interruption under the same live fence through draft publication.
 * Reserve the fresh nonce before transferring the old lock. An ambiguous response stops here. */
export async function recoverHostedPlaybookCodexMission(
    composition: HostedPlaybookCodexComposition, recovery: PlanReadyRecoveryAuthorization,
    github: GitHubAppPlaybookPrApi,
    prepareTransfer: (fence: HostedExecutionLease) => Promise<(guard: () => Promise<void>) => Promise<void>>,
    sandbox?: ConstructorParameters<typeof VercelPlaybookProvider>[1]
) {
    const { input } = composition;
    const adapters = prepareHostedPlaybookCodexMission(composition, sandbox);
    const admission = adapters.admission;
    const lineage = { missionId: input.mission.missionId, repository: input.request.repository,
        commit: input.request.commit, operatorId: input.request.actorId, scope: input.scope };
    const authorized = () => verifyPlanReadyRecoveryApproval(recovery, lineage, admission.trustedPublicKeyPem);
    if (!authorized()) throw Error("RECOVERY_AUTHORIZATION");
    if (!await admission.hostAttested() || !await admission.canonicalStateVerified() ||
        !await admission.durableStateVerified?.()) throw Error("RECOVERY_HOST_BINDINGS");
    await github.assertRecoveryPublicationBase(lineage.repository, lineage.commit, recovery.publicationBase);
    if (await github.findPullRequest(lineage.repository, input.scope.branch, "main")) throw Error("RECOVERY_EXISTING_PR");
    try {
        await github.getBranchSha(lineage.repository, input.scope.branch);
        throw Error("RECOVERY_EXISTING_BRANCH");
    } catch (error) {
        if (!(error instanceof Error) || error.message !== "GITHUB_BRANCH_NOT_FOUND") throw error;
    }
    const resource = "pbos:mission:" + lineage.repository + ":" + lineage.missionId;
    return withHostedFence(resource, admission, async (fence, assertCurrent) => {
        const guard = async () => {
            if (!authorized() || !await assertCurrent(fence)) throw Error("RECOVERY_FENCE_OR_EXPIRY");
        };
        await guard();
        const transfer = await prepareTransfer(fence);
        let checkpoint: Uint8Array | undefined;
        const sequence = await continueHostedRemoteWorkerMission(input,
            { ...adapters, admission: { ...admission, assertFencedLease: assertCurrent } },
            recovery, fence, github, () => transfer(guard), bytes => { checkpoint = bytes; });
        if (sequence.stopReason !== "INDEPENDENT_VERIFICATION_REQUIRED" ||
            sequence.runs.length !== 1 || !checkpoint) throw Error("RECOVERY_OUTPUT_UNAVAILABLE");
        await guard();
        const draft = await publishPlanReadyOutput(github, fence, assertCurrent, sequence.runs[0],
            recovery, input.scope, admission.trustedPublicKeyPem, checkpoint);
        return { sequence, draft };
    });
}
