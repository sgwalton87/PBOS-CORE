
import {
    verifyAuthenticatedForwardDecision,
    constructForwardDeploymentDecision,
    type ForwardDecisionInputs
} from "./mission-forward-decision";

/**
 * Engineering-only forward admission sequencing.
 * Production authority remains disabled until the final
 * decision and protected host integration are reviewed.
 */
import { strict as assert } from "node:assert";
import {
    verifyForwardContinuationApproval,
    type SignedForwardContinuationApproval
} from "./hosted-signed-mission-approval";
import { successorLineage } from "./terminal-successor-admission";
import type { GcsRemoteDispatchJournal }
    from "../master-builder/remote-dispatch-journal";
import {
    assertForwardExecutionAuthorized,
    assertForwardCustodianKey,
    expectedForwardClaim,
    expectedForwardObservation,
    forwardCandidateDigest,
    verifyForwardParentReadbackAsync,
    verifyForwardClaimReadbackAsync
} from "./mission-forward-claim";

export interface ForwardCandidateSubmission {
    generation: string;
    nonce: string;
    decisionSha256: string;
}

export async function submitForwardCandidateOnce<T>(input: {
    nonce: string;
    ownerConfirmedNonce: string;
    authenticatedDecision?: {
        supplied: ReturnType<
            typeof constructForwardDeploymentDecision
        >;
        observed: ForwardDecisionInputs;
    };
    approval: SignedForwardContinuationApproval;
    registeredPublicKey: string;
    inspect: () => Promise<unknown>;
    verifyAuthority: () => Promise<void>;
    readObject: (uri: string) => unknown;
    journal: Pick<GcsRemoteDispatchJournal, "claimMission001Forward">;
    submitOnce: (
        receipt: ForwardCandidateSubmission,
        signal: AbortSignal
    ) => Promise<T>;
    signal: AbortSignal;
}): Promise<T> {
    // This guard deliberately denies every live invocation.
    assertForwardExecutionAuthorized();

    const external = input.authenticatedDecision
        ? structuredClone(input.authenticatedDecision)
        : undefined;

    const decisionSha256 = external
        ? external.supplied.decisionSha256
        : forwardCandidateDigest;

    expectedForwardClaim(input.nonce, decisionSha256);

    assert.equal(input.nonce, input.ownerConfirmedNonce);

    if (external) {
        assert.equal(
            external.supplied.decision.nonce,
            input.nonce
        );
    }

    const approval = structuredClone(input.approval);
    const key = input.registeredPublicKey;

    function verifySignature() {
        if (external) {
            verifyAuthenticatedForwardDecision({
                supplied: external.supplied,
                observed: external.observed,
                approval,
                registeredPublicKey: key,
                ownerConfirmedNonce: input.ownerConfirmedNonce,
                now: new Date()
            });
            return;
        }

        assertForwardCustodianKey(key);
        assert.equal(approval.payload.nonce, input.nonce);
        assert.equal(input.nonce, input.ownerConfirmedNonce);

        assert.ok(verifyForwardContinuationApproval(
            approval, successorLineage, key,
            new Date(), forwardCandidateDigest
        ), "FORWARD_SIGNATURE_REJECTED");
    }

    async function authority() {
        input.signal.throwIfAborted();
        verifySignature();
        await input.verifyAuthority();
        input.signal.throwIfAborted();
        verifySignature();
    }

    async function inspect() {
        assert.deepEqual(
            await input.inspect(),
            expectedForwardObservation(
                external?.supplied.decision.deployment
            )
        );
    }

    await authority();
    await inspect();
    await verifyForwardParentReadbackAsync(input.readObject);
    await authority();

    // One create-only reservation. Never retry an uncertain POST.
    const generation = await input.journal.claimMission001Forward(
        input.nonce, input.signal, decisionSha256
    );

    await verifyForwardClaimReadbackAsync(
        input.nonce, generation, input.readObject,
        decisionSha256
    );

    await inspect();
    await authority();

    // A lost submission response must leave the slot occupied.
    return input.submitOnce({
        generation,
        nonce: input.nonce,
        decisionSha256
    }, input.signal);
}
