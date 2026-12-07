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
    verifyForwardParentReadback,
    verifyForwardClaimReadback
} from "./mission-forward-claim";

export interface ForwardCandidateSubmission {
    generation: string;
    nonce: string;
    decisionSha256: string;
}

export async function submitForwardCandidateOnce<T>(input: {
    nonce: string;
    ownerConfirmedNonce: string;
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

    expectedForwardClaim(input.nonce);

    assert.equal(input.nonce, input.ownerConfirmedNonce);

    const approval = structuredClone(input.approval);
    const key = input.registeredPublicKey;

    function verifySignature() {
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
            expectedForwardObservation()
        );
    }

    await authority();
    await inspect();
    verifyForwardParentReadback(input.readObject);
    await authority();

    // One create-only reservation. Never retry an uncertain POST.
    const generation = await input.journal.claimMission001Forward(
        input.nonce, input.signal
    );

    verifyForwardClaimReadback(
        input.nonce, generation, input.readObject
    );

    await inspect();
    await authority();

    // A lost submission response must leave the slot occupied.
    return input.submitOnce({
        generation,
        nonce: input.nonce,
        decisionSha256: forwardCandidateDigest
    }, input.signal);
}
