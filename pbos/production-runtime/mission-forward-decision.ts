
import {
    verifyForwardContinuationApproval,
    type SignedForwardContinuationApproval
} from "./hosted-signed-mission-approval";
import { successorLineage }
    from "./terminal-successor-admission";
import { assertForwardCustodianKey }
    from "./mission-forward-claim";

/**
 * External deployment decision construction.
 * No embedded future image digest, signature issuance,
 * credential access, or execution authority.
 */
import { strict as assert } from "node:assert";
import a1Controller from "./mission001-a1-controller.json";
import candidate from "../../infra/mb03/mission-001-forward-candidate.json";
import {
    evidenceDigest, evidenceJson
} from "../master-builder/remote-attestation";
import {
    expectedForwardClaim, forwardCandidateDigest
} from "./mission-forward-claim";

type Deployment = typeof candidate.deployment;

const controllerFields = [
    "controllerImage",
    "controllerEntrypoint",
    "rehearsalControllerEntrypoint",
    "jobGeneration",
    "jobSpecSha256"
] as const;

export interface ForwardDecisionInputs {
    coreCommit: string;
    deployment: Deployment;
    observedDeployment: Deployment;
    executionCount: number;
    latestExecution: string;
    nonce: string;
    rehearsalReceiptSha256: string;
    rehearsalReviewComment: number;
}

export function constructForwardDeploymentDecision(
    input: ForwardDecisionInputs
) {
    assert.match(input.coreCommit, /^[a-f0-9]{40}$/);
    expectedForwardClaim(input.nonce);

    assert.match(
        input.rehearsalReceiptSha256,
        /^[a-f0-9]{64}$/
    );

    assert.ok(
        Number.isSafeInteger(input.rehearsalReviewComment) &&
        input.rehearsalReviewComment > 0
    );

    assert.equal(input.executionCount, candidate.baselineCount);
    assert.equal(input.latestExecution, candidate.latestExecution);

    const deployment = structuredClone(input.deployment);

    assert.deepEqual(
        deployment, input.observedDeployment,
        "FORWARD_DEPLOYMENT_DRIFT"
    );

    assert.deepEqual(
        Object.keys(deployment).sort(),
        Object.keys(candidate.deployment).sort()
    );

    // Keep historical decisions reproducible. The inert generation is never a
    // forward decision, and the armed transition has one exact identity.
    assert.match(deployment.jobGeneration, /^[1-9][0-9]*$/);
    const armed = deployment.jobGeneration === a1Controller.armedGeneration;
    assert.ok(armed || BigInt(deployment.jobGeneration) < BigInt(a1Controller.inertGeneration),
        "FORWARD_UNREVIEWED_GENERATION");
    for (const key of Object.keys(
        candidate.deployment
    ) as (keyof Deployment)[]) {
        if (!(controllerFields as readonly string[]).includes(key)) {
            assert.deepEqual(
                deployment[key],
                armed && key === "controllerIdentity" ? a1Controller.serviceAccount : candidate.deployment[key],
                "FORWARD_UNREVIEWED_CHANGE:" + key
            );
        }
    }

    assert.match(
        deployment.controllerImage,
        /^us-west1-docker\.pkg\.dev\/pbos-genesis-staging\/pbos-executor\/mb03-playbook-controller@sha256:[a-f0-9]{64}$/
    );

    assert.notEqual(
        deployment.controllerImage,
        candidate.deployment.controllerImage
    );

    assert.ok(
        BigInt(deployment.jobGeneration) >
        BigInt(candidate.deployment.jobGeneration)
    );

    for (const field of [
        "controllerEntrypoint",
        "rehearsalControllerEntrypoint",
        "jobSpecSha256"
    ] as const) {
        assert.match(deployment[field], /^[a-f0-9]{64}$/);
    }

    assert.notEqual(
        deployment.jobSpecSha256,
        candidate.deployment.jobSpecSha256
    );

    const decision = {
        schema: "pbos.mb03.forward-deployment-decision.v1",
        historicalCandidateSha256: forwardCandidateDigest,
        coreCommit: input.coreCommit,
        missionId: candidate.missionId,
        repository: candidate.repository,
        originalSource: candidate.originalSource,
        publication: structuredClone(candidate.publication),
        originalGeneration: candidate.originalGeneration,
        predecessorGeneration: candidate.parentGeneration,
        parentGeneration: candidate.spentGeneration,
        nonce: input.nonce,
        executionCount: input.executionCount,
        latestExecution: input.latestExecution,
        deployment,
        missionIsolationProfile: candidate.missionIsolationProfile,
        rehearsalReceiptSha256: input.rehearsalReceiptSha256,
        rehearsalReviewComment: input.rehearsalReviewComment,
        executionAuthorized: false
    };

    return {
        decision,
        decisionSha256: evidenceDigest(evidenceJson(decision)),
        status: "READY_FOR_INDEPENDENT_DECISION_REVIEW"
    };
}

/**
 * Validate the offline document's complete policy, shape and canonical digest.
 * Its deployment fields are supplied data, not independent host observations.
 * Live callers must still use verifyAuthenticatedForwardDecision with fresh
 * provider readbacks; this function never grants execution authority.
 */
export function validateForwardDecisionDocument(
    value: unknown
): ReturnType<typeof constructForwardDeploymentDecision> {
    assert.ok(value && typeof value === "object" && !Array.isArray(value),
        "FORWARD_DECISION_DOCUMENT");
    assert.deepEqual(Object.keys(value).sort(), ["decision", "decisionSha256", "status"],
        "FORWARD_DECISION_DOCUMENT");
    const supplied = value as ReturnType<typeof constructForwardDeploymentDecision>;
    assert.equal(supplied.status, "READY_FOR_INDEPENDENT_DECISION_REVIEW",
        "FORWARD_DECISION_DOCUMENT");
    assert.ok(supplied.decision && typeof supplied.decision === "object" && !Array.isArray(supplied.decision),
        "FORWARD_DECISION_DOCUMENT");
    assert.match(supplied.decisionSha256, /^[a-f0-9]{64}$/, "FORWARD_DECISION_DOCUMENT");
    assert.equal(evidenceDigest(evidenceJson(supplied.decision)), supplied.decisionSha256,
        "FORWARD_DECISION_INTEGRITY_FAILURE");
    const d = supplied.decision;
    const expected = constructForwardDeploymentDecision({
        coreCommit: d.coreCommit,
        deployment: d.deployment,
        observedDeployment: d.deployment,
        executionCount: d.executionCount,
        latestExecution: d.latestExecution,
        nonce: d.nonce,
        rehearsalReceiptSha256: d.rehearsalReceiptSha256,
        rehearsalReviewComment: d.rehearsalReviewComment
    });
    assert.deepEqual(supplied, expected, "FORWARD_DECISION_POLICY_MISMATCH");
    return expected;
}

/**
 * Validate an external decision against independently
 * observed inputs and its expected reviewed digest.
 * This does not grant execution authority.
 */
export function verifyForwardDeploymentDecision(
    supplied: ReturnType<
        typeof constructForwardDeploymentDecision
    >,
    observed: ForwardDecisionInputs,
    reviewedDigest: string
): void {
    assert.match(reviewedDigest, /^[a-f0-9]{64}$/);

    validateForwardDecisionDocument(supplied);

    const expected =
        constructForwardDeploymentDecision(observed);

    assert.equal(
        supplied.decisionSha256,
        reviewedDigest,
        "FORWARD_REVIEW_DIGEST_MISMATCH"
    );

    assert.equal(
        evidenceDigest(evidenceJson(supplied.decision)),
        reviewedDigest,
        "FORWARD_DECISION_INTEGRITY_FAILURE"
    );

    assert.equal(
        expected.decisionSha256,
        reviewedDigest,
        "FORWARD_OBSERVED_DECISION_MISMATCH"
    );

    assert.deepEqual(supplied.decision, expected.decision);

    assert.equal(
        supplied.decision.executionAuthorized,
        false
    );
}

/**
 * Cryptographic verification of an external forward decision.
 * Verification alone does not authorize execution.
 */
export function verifyAuthenticatedForwardDecision(input: {
    supplied: ReturnType<
        typeof constructForwardDeploymentDecision
    >;
    observed: ForwardDecisionInputs;
    approval: SignedForwardContinuationApproval;
    registeredPublicKey: string;
    ownerConfirmedNonce: string;
    now: Date;
}): void {
    const supplied = structuredClone(input.supplied);
    const approval = structuredClone(input.approval);

    assertForwardCustodianKey(input.registeredPublicKey);

    verifyForwardDeploymentDecision(
        supplied,
        input.observed,
        approval.payload.scopeDigest
    );

    assert.equal(
        supplied.decision.nonce,
        input.ownerConfirmedNonce,
        "FORWARD_OWNER_NONCE_MISMATCH"
    );

    assert.equal(
        approval.payload.nonce,
        supplied.decision.nonce,
        "FORWARD_SIGNATURE_NONCE_MISMATCH"
    );

    assert.ok(
        verifyForwardContinuationApproval(
            approval,
            successorLineage,
            input.registeredPublicKey,
            input.now,
            supplied.decisionSha256
        ),
        "FORWARD_SIGNATURE_REJECTED"
    );

    assert.equal(
        supplied.decision.executionAuthorized,
        false
    );
}
