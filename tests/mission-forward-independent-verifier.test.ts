import { describe, expect, it } from "vitest";

import candidate
    from "../infra/mb03/mission-001-forward-candidate.json";

import {
    constructForwardDeploymentDecision,
    type ForwardDecisionInputs
} from "../pbos/production-runtime/mission-forward-decision";

import {
    expectedForwardObservation
} from "../pbos/production-runtime/mission-forward-claim";

import {
    verifyForwardCandidateDeliveryClaims
} from "../pbos/tools/mb03-verify-terminal-delivery";

const nonce =
    "8b72d9a3-5b00-48f9-9893-677baf225252";

function fixture() {
    const deployment = {
        ...structuredClone(candidate.deployment),
        controllerImage:
            "us-west1-docker.pkg.dev/pbos-genesis-staging/pbos-executor/mb03-playbook-controller@sha256:" +
            "a".repeat(64),
        controllerEntrypoint: "b".repeat(64),
        jobGeneration:
            (BigInt(candidate.deployment.jobGeneration) + 1n)
                .toString(),
        jobSpecSha256: "c".repeat(64)
    };

    const observed: ForwardDecisionInputs = {
        coreCommit: "d".repeat(40),
        deployment,
        observedDeployment: structuredClone(deployment),
        executionCount: candidate.baselineCount,
        latestExecution: candidate.latestExecution,
        nonce,
        rehearsalReceiptSha256: "e".repeat(64),
        rehearsalReviewComment: 123
    };

    return {
        supplied: constructForwardDeploymentDecision(observed),
        observed
    };
}

describe("independent external decision verification", () => {

    it("rejects missing independent review digest", () => {
        const external = fixture();

        expect(() => verifyForwardCandidateDeliveryClaims(
            {}, {}, nonce, "999999",
            () => undefined, external
        )).toThrow("FORWARD_REVIEW_DIGEST_REQUIRED");
    });

    it("rejects a substituted review digest", () => {
        const external = fixture();

        expect(() => verifyForwardCandidateDeliveryClaims(
            {}, {}, nonce, "999999",
            () => undefined, external, "0".repeat(64)
        )).toThrow("FORWARD_REVIEW_DIGEST_MISMATCH");
    });

    it("rejects a modified external decision", () => {
        const external = fixture();
        external.supplied.decision.coreCommit =
            "f".repeat(40);

        expect(() => verifyForwardCandidateDeliveryClaims(
            {}, {}, nonce, "999999",
            () => undefined, external,
            external.supplied.decisionSha256
        )).toThrow("FORWARD_DECISION_INTEGRITY_FAILURE");
    });

    it("rejects historical deployment substitution", () => {
        const external = fixture();

        expect(() => verifyForwardCandidateDeliveryClaims(
            expectedForwardObservation(),
            {}, nonce, "999999",
            () => undefined, external,
            external.supplied.decisionSha256
        )).toThrow();
    });

    it("rejects an unrelated mission nonce", () => {
        const external = fixture();

        expect(() => verifyForwardCandidateDeliveryClaims(
            {}, {},
            "11111111-1111-4111-8111-111111111111",
            "999999", () => undefined, external,
            external.supplied.decisionSha256
        )).toThrow();
    });
});
