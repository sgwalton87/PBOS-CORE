/**
 * Engineering-only forward admission sequencing.
 * Production authority remains disabled until the final
 * decision and protected host integration are reviewed.
 */
import { strict as assert } from "node:assert";
import type { GcsRemoteDispatchJournal }
    from "../master-builder/remote-dispatch-journal";
import {
    assertForwardExecutionAuthorized,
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

    async function authority() {
        input.signal.throwIfAborted();
        await input.verifyAuthority();
        input.signal.throwIfAborted();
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
