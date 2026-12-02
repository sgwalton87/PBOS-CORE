// The historical run stays FAILED. This separate, one-use execution is recorded in
// the retention-locked child reservation, fenced checkpoint and evidence archive.
import { evidenceDigest } from "../master-builder/remote-attestation";
import type { GcsRemoteDispatchJournal } from "../master-builder/remote-dispatch-journal";
import type { VercelPlaybookProvider } from "../master-builder/vercel-remote-provider";
import reviewed from "../../infra/mb03/mission-001-continuation-review.json";
import { prepareHostedPlaybookCodexMission, type HostedPlaybookCodexComposition } from "./hosted-playbook-codex-composition";
import { terminalWorkerExecutor } from "./hosted-remote-worker-mission";
import { withHostedFence } from "./hosted-approved-mission";
import { createFencedPlaybookPr } from "./fenced-playbook-pr-executor";
import type { GitHubAppPlaybookPrApi } from "./github-app-playbook-pr-api";
import { verifyTerminalSuccessorApproval, type SignedTerminalSuccessorApproval } from "./hosted-signed-mission-approval";
import { isFreshTerminalNonce, isNewTerminalExecution, policyDigest, submitReviewedMission001Successor, successorLineage } from "./terminal-successor-admission";

export async function executeTerminalSuccessor(composition: HostedPlaybookCodexComposition,
    approval: SignedTerminalSuccessorApproval, ownerNonce: string, github: GitHubAppPlaybookPrApi,
    journal: Pick<GcsRemoteDispatchJournal, "claimMission001Continuation">, inspectTerminal: () => Promise<void>,
    executionName: string, sandbox?: ConstructorParameters<typeof VercelPlaybookProvider>[1]) {
    const d = reviewed.decision;
    if (!isNewTerminalExecution(executionName))
        throw Error("SUCCESSOR_EXECUTION_IDENTITY");
    const { input, policy } = composition;
    const admission = composition.adapters.admission;
    const authorized = () => isFreshTerminalNonce(approval.payload.nonce) && ownerNonce === approval.payload.nonce &&
        verifyTerminalSuccessorApproval(approval, successorLineage, admission.trustedPublicKeyPem, new Date(), policyDigest);
    if (!authorized() || policy.image !== d.laterBoot.image || policy.teamId !== d.laterBoot.teamId ||
        policy.projectId !== d.laterBoot.projectId || policy.sourceSha !== d.originalSource ||
        input.scope.path !== d.path || input.scope.branch !== d.branch || input.scope.contentSha256 !== d.contentSha256 ||
        input.mission.missionId !== d.missionId || input.request.actorId !== successorLineage.operatorId ||
        !await admission.hostAttested() || !await admission.canonicalStateVerified() || !await admission.durableStateVerified?.())
        throw Error("SUCCESSOR_EXECUTION_BINDINGS");

    const base = async () => {
        if (await github.getBranchSha(d.repository, "main") !== d.candidatePublicationBase) throw Error("SUCCESSOR_BASE_DRIFT");
        await github.assertCommitTree(d.repository, d.candidatePublicationBase, d.baseTree);
        if (await github.getTrackedFileBlob(d.repository, d.candidatePublicationBase, d.path) !== d.beforeBlob)
            throw Error("SUCCESSOR_PREIMAGE_DRIFT");
    };
    const inspect = async () => {
        await inspectTerminal();
        await base();
        await github.assertUnpublished(d.repository, d.branch);
        return reviewed;
    };
    const resource = "pbos:mission:" + d.repository + ":" + d.missionId;
    await inspect();
    return withHostedFence(resource, admission, async (lease, current) => {
        const guard = async () => authorized() && await current(lease);
        if (!await guard()) throw Error("SUCCESSOR_FENCE_OR_EXPIRY");
        const historical = composition.adapters.runner.terminalSuccessorContext(d.runId, input);
        const nonce = approval.payload.nonce;
        const approvalDigest = evidenceDigest(approval.signatureBase64);
        let generation: string | undefined;
        let permitConsumed = false;
        // The normal provider path always reserves before its single POST. Only
        // this exact signed binding may consume the already acquired child slot.
        const dispatch: typeof policy.dispatch = { reserve: async (binding, signal) => {
            signal.throwIfAborted();
            if (!generation || permitConsumed || binding.fence !== lease.ownerId || binding.approvalDigest !== approvalDigest ||
                binding.mission.attemptId !== nonce || binding.mission.missionId !== d.missionId ||
                binding.mission.repository !== d.repository || binding.mission.sourceSha !== d.originalSource)
                throw Error("SUCCESSOR_PROVIDER_BINDING");
            permitConsumed = true;
            if (!await guard()) throw Error("SUCCESSOR_FENCE_OR_EXPIRY");
        } };
        const adapters = prepareHostedPlaybookCodexMission({ ...composition, policy: { ...policy, dispatch } }, sandbox);
        if (!await admission.recordApprovalNonce(nonce, d.missionId, d.repository, approval.payload.expiresAt))
            throw Error("SUCCESSOR_NONCE_UNAVAILABLE");
        return submitReviewedMission001Successor({ inspect, approval, ownerConfirmedNonce: ownerNonce,
            registeredPublicKey: admission.trustedPublicKeyPem, journal, signal: AbortSignal.timeout(240_000),
            submitOnce: async claim => {
                generation = claim.generation;
                let checkpoint: Uint8Array | undefined;
                const execute = terminalWorkerExecutor(input, { ...adapters, admission: { ...admission, assertFencedLease: guard } },
                    lease, approval, bytes => { checkpoint = bytes; });
                const result = await execute(historical);
                if (!permitConsumed || !checkpoint || !await guard()) throw Error("SUCCESSOR_CHECKPOINT_UNAVAILABLE");
                const output = JSON.parse(Buffer.from(checkpoint).toString("utf8"));
                const bytes = Buffer.from(output.contentBase64, "base64");
                const content = bytes.toString("utf8");
                if (output.successorNonce !== nonce || output.decisionSha256 !== policyDigest ||
                    output.path !== d.path || evidenceDigest(bytes) !== d.contentSha256 || !Buffer.from(content).equals(bytes) ||
                    !result.evidenceIds.includes(output.remoteEvidenceDigest) || !result.evidenceIds.includes("hosted-remote-checkpoint:v1"))
                    throw Error("SUCCESSOR_OUTPUT_LINEAGE");
                await base();
                await github.assertUnpublished(d.repository, d.branch);
                const draft = await createFencedPlaybookPr(github, lease, guard, {
                    repository: "sgwalton87/playbook-platform", branch: d.branch, baseSha: d.candidatePublicationBase,
                    path: d.path, missionId: d.missionId, content, title: "Review " + d.missionId + " bounded Playbook change",
                    body: "Terminal successor for " + d.runId + ". Worker evidence SHA-256: " + output.remoteEvidenceDigest
                }, { verifyHeadTree: head => github.assertCommitTree(d.repository, head, d.expectedHeadTree) });
                const receipt = { schema: "pbos.mb03.terminal-continuation-result.v1", decisionSha256: policyDigest,
                    executionName, runId: d.runId, missionId: d.missionId, nonce, claimGeneration: generation,
                    originalGeneration: d.reservationGeneration, parentGeneration: d.predecessorGeneration, workerEvidenceSha256: output.remoteEvidenceDigest,
                    checkpointSha256: evidenceDigest(Buffer.from(checkpoint)), draft, certificationGranted: false };
                return { ...receipt, receiptSha256: await adapters.trust.archive.preserve(receipt) };
            }
        });
    });
}
