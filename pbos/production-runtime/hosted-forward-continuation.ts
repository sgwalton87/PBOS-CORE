import {
    verifyAuthenticatedForwardDecision,
    constructForwardDeploymentDecision,
    type ForwardDecisionInputs
} from "./mission-forward-decision";

// The protected controller owns the verified execution scope.
import candidate from "../../infra/mb03/mission-001-forward-candidate.json";
import reviewed from "../../infra/mb03/mission-001-continuation-review.json";
import { evidenceDigest, evidenceSha256, evidenceJson }
    from "../master-builder/remote-attestation";
import type { GcsRemoteDispatchJournal }
    from "../master-builder/remote-dispatch-journal";
import type { VercelPlaybookProvider }
    from "../master-builder/vercel-remote-provider";
import {
    prepareHostedPlaybookCodexMission,
    type HostedPlaybookCodexComposition
} from "./hosted-playbook-codex-composition";
import { forwardCandidateWorkerExecutor }
    from "./hosted-remote-worker-mission";
import { withHostedFence } from "./hosted-approved-mission";
import { createFencedPlaybookPr } from "./fenced-playbook-pr-executor";
import type { GitHubAppPlaybookPrApi }
    from "./github-app-playbook-pr-api";
import {
    verifyForwardContinuationApproval,
    type SignedForwardContinuationApproval
} from "./hosted-signed-mission-approval";
import { isNewTerminalExecution, successorLineage }
    from "./terminal-successor-admission";
import {
    assertForwardExecutionAuthorized,
    assertForwardCustodianKey,
    assertForwardProviderKey,
    expectedForwardClaim,
    forwardCandidateDigest,
    verifyForwardParentReadbackAsync,
    verifyForwardClaimReadbackAsync
} from "./mission-forward-claim";
import {
    submitForwardCandidateOnce,
    type ForwardCandidateSubmission
} from "./mission-forward-admission";

export async function executeForwardCandidate(
    composition: HostedPlaybookCodexComposition,
    approval: SignedForwardContinuationApproval,
    ownerNonce: string,
    github: GitHubAppPlaybookPrApi,
    journal: Pick<GcsRemoteDispatchJournal, "claimMission001Forward">,
    inspectDeployment: () => Promise<unknown>,
    readObject: (uri: string) => unknown,
    executionName: string,
    sandbox?: ConstructorParameters<typeof VercelPlaybookProvider>[1],
    authenticatedDecision?: {
        supplied: ReturnType<
            typeof constructForwardDeploymentDecision
        >;
        observed: ForwardDecisionInputs;
    }
) {
    assertForwardExecutionAuthorized(ownerNonce, authenticatedDecision?.supplied.decisionSha256, executionName);

    const c = candidate;
    const external = authenticatedDecision
        ? structuredClone(authenticatedDecision)
        : undefined;

    const decisionSha256 = external
        ? external.supplied.decisionSha256
        : forwardCandidateDigest;

    const p = external
        ? external.supplied.decision.deployment
        : c.deployment;
    const d = reviewed.decision;
    const signed = structuredClone(approval);
    const nonce = signed.payload.nonce;

    expectedForwardClaim(nonce, decisionSha256);

    if (!isNewTerminalExecution(executionName) ||
        executionName === c.latestExecution)
        throw Error("FORWARD_EXECUTION_IDENTITY");

    const { input, policy } = composition;
    const admission = composition.adapters.admission;

    const authorized = () => {
        if (external) {
            try {
                verifyAuthenticatedForwardDecision({
                    supplied: external.supplied,
                    observed: external.observed,
                    approval: signed,
                    registeredPublicKey:
                        admission.trustedPublicKeyPem,
                    ownerConfirmedNonce: ownerNonce,
                    now: new Date()
                });
                return true;
            } catch {
                return false;
            }
        }

        return ownerNonce === nonce &&
            verifyForwardContinuationApproval(
                signed, successorLineage,
                admission.trustedPublicKeyPem,
                new Date(), decisionSha256
            );
    };

    assertForwardCustodianKey(admission.trustedPublicKeyPem);
    assertForwardProviderKey(composition.adapters.trust.publicKey);

    if (!authorized() ||
        policy.image !== p.workerImage ||
        policy.teamId !== p.sandboxTeam ||
        policy.projectId !== p.sandboxProject ||
        policy.codexBinaryDigest !== p.codexBinary ||
        policy.model !== p.model ||
        policy.modelLeases.modelOrigin !== p.modelOrigin ||
        policy.providerId !== p.providerId ||
        policy.authorityId !== p.providerAuthorityId ||
        policy.sourceSha !== c.originalSource ||
        input.scope.path !== c.publication.path ||
        input.scope.branch !== c.publication.branch ||
        input.scope.contentSha256 !== c.publication.contentSha256 ||
        input.mission.missionId !== c.missionId ||
        input.mission.workerId !== "vercel-pbos-canary-01" ||
        input.mission.stateNamespace !== "mb03-stage4-synthetic-20261125" ||
        composition.adapters.trust.isolationProfile !== c.missionIsolationProfile ||
        input.request.actorId !== successorLineage.operatorId)
        throw Error("FORWARD_EXECUTION_BINDINGS");

    const host = async () => {
        if (!authorized() ||
            !await admission.hostAttested() ||
            !await admission.canonicalStateVerified() ||
            !await admission.durableStateVerified?.() ||
            !authorized())
            throw Error("FORWARD_HOST_AUTHORITY");
    };

    const base = async () => {
        if (await github.getBranchSha(c.repository, "main") !==
            c.publication.candidatePublicationBase)
            throw Error("FORWARD_BASE_DRIFT");

        await github.assertCommitTree(
            c.repository,
            c.publication.candidatePublicationBase,
            d.baseTree
        );

        if (await github.getTrackedFileBlob(
            c.repository,
            c.publication.candidatePublicationBase,
            c.publication.path
        ) !== d.beforeBlob)
            throw Error("FORWARD_PREIMAGE_DRIFT");
    };

    const checkDestination = async () => {
        await base();
        await github.assertUnpublished(
            c.repository, c.publication.branch
        );
    };
    const inspect = async () => {
        await checkDestination();
        return inspectDeployment();
    };

    await host();
    await verifyForwardParentReadbackAsync(readObject);

    return withHostedFence(
        "pbos:mission:" + c.repository + ":" + c.missionId,
        admission,
        async (lease, current) => {
            const guard = async () =>
                authorized() && await current(lease) && authorized();

            if (!await guard())
                throw Error("FORWARD_FENCE_OR_EXPIRY");

            const historical =
                composition.adapters.runner.terminalSuccessorContext(
                    d.runId, input
                );

            let claim: ForwardCandidateSubmission | undefined;
            let permitConsumed = false;

            const dispatch: typeof policy.dispatch = {
                reserve: async (binding, signal) => {
                    signal.throwIfAborted();

                    if (!claim || permitConsumed ||
                        binding.fence !== lease.ownerId ||
                        binding.approvalDigest !==
                            evidenceDigest(signed.signatureBase64) ||
                        binding.authorityId !== p.providerAuthorityId ||
                        evidenceJson(binding.mission) !== evidenceJson({
                            ...input.mission, attemptId: nonce
                        }))
                        throw Error("FORWARD_PROVIDER_BINDING");

                    // Burn this process-local permit before the first await.
                    // Concurrent provider calls must not both pass admission,
                    // and uncertain readbacks must never make it reusable.
                    permitConsumed = true;
                    await verifyForwardClaimReadbackAsync(
                        nonce, claim.generation, readObject, decisionSha256
                    );

                    signal.throwIfAborted();
                    if (!await guard())
                        throw Error("FORWARD_FENCE_OR_EXPIRY");
                }
            };

            const adapters = prepareHostedPlaybookCodexMission(
                {...composition, policy: {...policy, dispatch}},
                sandbox
            );

            // A known destination conflict must not consume a signed nonce.
            // Keep the fresh reads on both sides of the create-only claim.
            await checkDestination();
            if (!await guard()) throw Error("FORWARD_FENCE_OR_EXPIRY");
            if (!await admission.recordApprovalNonce(
                nonce, c.missionId, c.repository,
                signed.payload.expiresAt
            )) throw Error("FORWARD_NONCE_UNAVAILABLE");

            return submitForwardCandidateOnce({
                nonce,
                ownerConfirmedNonce: ownerNonce,
                approval: signed,
                authenticatedDecision: external,
                registeredPublicKey: admission.trustedPublicKeyPem,
                inspect,
                verifyAuthority: async () => {
                    await host();
                    if (!await guard())
                        throw Error("FORWARD_FENCE_OR_EXPIRY");
                },
                readObject,
                journal,
                signal: AbortSignal.timeout(240000),
                submitOnce: async reservation => {
                    claim = reservation;
                    let checkpoint: Uint8Array | undefined;

                    const execute = forwardCandidateWorkerExecutor(
                        input,
                        {...adapters, admission: {
                            ...admission,
                            assertFencedLease: guard
                        }},
                        lease, signed,
                        bytes => { checkpoint = bytes; },
                        reservation,
                        external
                    );

                    const result = await execute(historical);

                    if (!permitConsumed || !checkpoint ||
                        !await guard())
                        throw Error("FORWARD_CHECKPOINT_UNAVAILABLE");

                    const output = JSON.parse(
                        Buffer.from(checkpoint).toString("utf8")
                    );

                    const bytes = Buffer.from(
                        output.contentBase64, "base64"
                    );
                    const content = bytes.toString("utf8");

                    if (output.successorNonce !== nonce ||
                        output.decisionSha256 !== decisionSha256 ||
                        output.path !== c.publication.path ||
                        evidenceDigest(bytes) !== c.publication.contentSha256 ||
                        !Buffer.from(content).equals(bytes) ||
                        !result.evidenceIds.includes(output.remoteEvidenceDigest) ||
                        !result.evidenceIds.includes("hosted-remote-checkpoint:v1"))
                        throw Error("FORWARD_OUTPUT_LINEAGE");

                    await base();
                    await github.assertUnpublished(
                        c.repository, c.publication.branch
                    );

                    const draft = await createFencedPlaybookPr(
                        github, lease, guard,
                        {
                            repository: "sgwalton87/playbook-platform",
                            branch: c.publication.branch,
                            baseSha: c.publication.candidatePublicationBase,
                            path: c.publication.path,
                            missionId: c.missionId,
                            content,
                            title: "Review " + c.missionId + " bounded change",
                            body: "Forward candidate evidence: " +
                                output.remoteEvidenceDigest
                        },
                        {verifyHeadTree: head =>
                            github.assertCommitTree(
                                c.repository, head,
                                c.publication.expectedHeadTree
                            )}
                    );

                    const receipt = {
                        schema: "pbos.mb03.forward-candidate-result.v1",
                        executionName,
                        runId: d.runId,
                        missionId: c.missionId,
                        claimReceipt: {
                            ...expectedForwardClaim(nonce, decisionSha256),
                            schema: "pbos.mb03.forward-candidate-receipt.v1",
                            claimGeneration: reservation.generation
                        },
                        workerEvidenceSha256: output.remoteEvidenceDigest,
                        checkpointSha256: evidenceDigest(Buffer.from(checkpoint)),
                        checkpoint: {
                            version: "1",
                            fenceOwner: lease.ownerId,
                            fencingToken: lease.fencingToken.toString()
                        },
                        draft,
                        missionExecutionAuthorized: false,
                        certificationGranted: false
                    };

                    const receiptSha256 =
                        await adapters.trust.archive.preserve(receipt);

                    if (!evidenceSha256(receiptSha256))
                        throw Error("FORWARD_RECEIPT_DIGEST");

                    return {...receipt, receiptSha256};
                }
            });
        }
    );
}
