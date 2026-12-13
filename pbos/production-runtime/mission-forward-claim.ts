import { a1Mode } from "./a1-rehearsals";
import { AsyncLocalStorage } from "node:async_hooks";
import { isNewTerminalExecution } from "./terminal-successor-admission";
import type { constructForwardDeploymentDecision, ForwardDecisionInputs } from "./mission-forward-decision";
import type { executeForwardCandidate } from "./hosted-forward-continuation";
import type { GcsRemoteDispatchJournal } from "../master-builder/remote-dispatch-journal";
import { strict as assert } from "node:assert";
import candidate from "../../infra/mb03/mission-001-forward-candidate.json";
import predecessor from "../../infra/mb03/mission-001-continuation-review.json";
import { ed25519PublicPemFingerprint, evidenceDigest, evidenceJson, remoteKeyFingerprint } from "../master-builder/remote-attestation";
import { interruptedPlan } from "./hosted-plan-ready-inspection";

export const forwardCandidateDigest = evidenceDigest(evidenceJson(candidate));

// A verified decision applies only to the originating asynchronous call tree.
// The durable create-only journal still controls replay across processes.
interface ForwardScope {
    nonce: string;
    digest: string;
    execution: string;
    expires: number;
    closed: boolean;
}
const activeForward = new AsyncLocalStorage<ForwardScope>();

export function assertForwardExecutionAuthorized(nonce?: string, digest?: string, execution?: string): void {
    const scope = activeForward.getStore();
    if (!scope || scope.closed || scope.nonce !== nonce || scope.digest !== digest ||
        (execution !== undefined && scope.execution !== execution) || !(Date.now() < scope.expires))
        throw Error("FORWARD_EXECUTION_NOT_AUTHORIZED");
}

type Coordinator = Parameters<typeof executeForwardCandidate>;

/** Only the protected coordinator can run in this scope. There is no setter,
 * ambient enable flag or caller-selected action to run with its authority. */
export async function dispatchProtectedForwardContinuation(input: {
    composition: Coordinator[0];
    approval: Coordinator[1];
    ownerNonce: string;
    github: Coordinator[3];
    journal: Pick<GcsRemoteDispatchJournal, "claimMission001Forward" | "readMission001ForwardReservation">;
    supplied: ReturnType<typeof constructForwardDeploymentDecision>;
    observe: () => Promise<{inputs: ForwardDecisionInputs; observation: unknown}>;
    executionName: string;
}) {
    if (!input || activeForward.getStore() || !input.ownerNonce ||
        !isNewTerminalExecution(input.executionName) || input.executionName === candidate.latestExecution)
        throw Error("FORWARD_EXECUTION_NOT_AUTHORIZED");

    const {executionName, ownerNonce, composition, github, journal, observe} = input;
    const {supplied, approval} = structuredClone({supplied: input.supplied, approval: input.approval});
    const registeredPublicKey = composition.adapters.admission.trustedPublicKeyPem;
    // Both modules import the claim schema. Resolve them only at protected entry.
    const {verifyAuthenticatedForwardDecision} = await import("./mission-forward-decision.js");
    const {executeForwardCandidate} = await import("./hosted-forward-continuation.js");
    const observeAndVerify = async () => {
        const {inputs, observation} = structuredClone(await observe());
        verifyAuthenticatedForwardDecision({supplied, observed: inputs, approval, registeredPublicKey,
            ownerConfirmedNonce: ownerNonce, now: new Date()});
        assert.deepEqual(observation, expectedForwardObservation(inputs.deployment), "FORWARD_EXECUTION_OBSERVATION");
        return {inputs, observation};
    };
    const current = await observeAndVerify();
    const scope: ForwardScope = {
        nonce: ownerNonce, digest: supplied.decisionSha256, execution: executionName,
        expires: Date.parse(approval.payload.expiresAt), closed: false
    };
    return activeForward.run(scope, async () => {
        try {
            return await executeForwardCandidate(composition, approval, ownerNonce, github, journal,
                async () => (await observeAndVerify()).observation,
                uri => journal.readMission001ForwardReservation(uri, AbortSignal.timeout(10_000)),
                executionName, undefined, {supplied, observed: current.inputs});
        } finally {
            scope.closed = true; // Also invalidate any detached callbacks.
        }
    });
}

export function expectedForwardClaim(
    nonce: string,
    decisionSha256: string = forwardCandidateDigest
) {
    assert.match(decisionSha256, /^[a-f0-9]{64}$/);
    assert.match(nonce, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.ok(!a1Mode(nonce) && ![candidate.spentNonce, predecessor.decision.predecessorNonce, interruptedPlan.nonce].includes(nonce));
    return {
        schema: "pbos.mb03.forward-claim.v1",
        decisionSha256,
        originalGeneration: candidate.originalGeneration,
        predecessorGeneration: candidate.parentGeneration,
        parentGeneration: candidate.spentGeneration,
        nonce
    };
}

export function verifyForwardClaimReadback(nonce: string, generation: string,
    read: (uri: string) => unknown,
    decisionSha256: string = forwardCandidateDigest) {
    const expected = expectedForwardClaim(nonce, decisionSha256);
    assert.match(generation, /^[1-9][0-9]*$/);
    assert.ok(![
        candidate.originalGeneration,
        candidate.parentGeneration,
        candidate.spentGeneration
    ].includes(generation));
    verifyForwardParentReadback(read);
    const uri = predecessor.decision.reservation;
    assert.deepEqual(read(uri + ".successor-3#" + generation), expected);
}


export function verifyForwardParentReadback(
    read: (uri: string) => unknown
): void {
    const decision = predecessor.decision;
    const uri = decision.reservation;
    assert.deepEqual(read(uri + "#" + candidate.originalGeneration),
        {sourceSha: candidate.originalSource, bindingDigest: decision.reservationBinding});
    assert.deepEqual(read(decision.predecessorReservation + "#" + candidate.parentGeneration),
        {decisionSha256: decision.predecessorDecisionSha256, nonce: decision.predecessorNonce,
            parentGeneration: candidate.originalGeneration});
    assert.deepEqual(read(uri + ".successor-2#" + candidate.spentGeneration),
        {decisionSha256: predecessor.decisionSha256, originalGeneration: candidate.originalGeneration,
            parentGeneration: candidate.parentGeneration, nonce: candidate.spentNonce});
}

export function expectedForwardObservation(
    deployment: typeof candidate.deployment = candidate.deployment
) {
    return structuredClone({
        deployment,
        publication: candidate.publication,
        originalSource: candidate.originalSource,
        missionIsolationProfile: candidate.missionIsolationProfile,
        executionCount: candidate.baselineCount,
        latestExecution: candidate.latestExecution,
        executionAuthorized: false
    });
}


export function assertForwardCustodianKey(pem: string): void {
    assert.equal(
        ed25519PublicPemFingerprint(pem),
        "44f5ac7bb1e41e9f979ca0733a3eae1b73bf4745151f1071c7dfda630da0e99a"
    );
}


export function assertForwardProviderKey(
    key: import("node:crypto").KeyObject
): void {
    assert.equal(key.type, "public");
    assert.equal(key.asymmetricKeyType, "ed25519");
    assert.equal(
        remoteKeyFingerprint(key),
        candidate.deployment.providerPublicKeySha256
    );
}


// Provider-backed callers must read each exact immutable generation afresh.
// Keep the original synchronous validators for offline independent verification.
export function forwardParentReadbackUris(): readonly string[] {
    const d = predecessor.decision;
    return [
        d.reservation + "#" + candidate.originalGeneration,
        d.predecessorReservation + "#" + candidate.parentGeneration,
        d.reservation + ".successor-2#" + candidate.spentGeneration
    ];
}

export function forwardClaimReadbackUri(generation: string): string {
    assert.match(generation, /^[1-9][0-9]*$/);
    assert.ok(![candidate.originalGeneration, candidate.parentGeneration,
        candidate.spentGeneration].includes(generation));
    return predecessor.decision.reservation + ".successor-3#" + generation;
}

async function readForwardSnapshot(uris: readonly string[], read: (uri: string) => unknown) {
    const records = new Map<string, unknown>();
    for (const uri of uris) records.set(uri, await read(uri));
    return (uri: string) => {
        assert.ok(records.has(uri), "FORWARD_READBACK_NOT_COLLECTED");
        return records.get(uri);
    };
}

export async function verifyForwardParentReadbackAsync(read: (uri: string) => unknown) {
    verifyForwardParentReadback(await readForwardSnapshot(forwardParentReadbackUris(), read));
}

export async function verifyForwardClaimReadbackAsync(nonce: string, generation: string,
    read: (uri: string) => unknown, decisionSha256 = forwardCandidateDigest) {
    expectedForwardClaim(nonce, decisionSha256);
    const uris = [...forwardParentReadbackUris(), forwardClaimReadbackUri(generation)];
    verifyForwardClaimReadback(nonce, generation, await readForwardSnapshot(uris, read), decisionSha256);
}
