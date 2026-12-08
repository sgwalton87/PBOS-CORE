import predecessor
    from "../infra/mb03/mission-001-continuation-review.json";

import {
    expectedForwardClaim
} from "../pbos/production-runtime/mission-forward-claim";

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


describe("complete external reservation verification", () => {

    function completeFixture() {
        const external = fixture();
        const digest = external.supplied.decisionSha256;
        const d = predecessor.decision;
        const uri = d.reservation;
        const generation = "999999";

        const records = new Map<string, unknown>([
            [
                uri + "#" + candidate.originalGeneration,
                {
                    sourceSha: candidate.originalSource,
                    bindingDigest: d.reservationBinding
                }
            ],
            [
                d.predecessorReservation + "#" +
                    candidate.parentGeneration,
                {
                    parentGeneration: candidate.originalGeneration,
                    nonce: d.predecessorNonce,
                    decisionSha256: d.predecessorDecisionSha256
                }
            ],
            [
                uri + ".successor-2#" +
                    candidate.spentGeneration,
                {
                    originalGeneration: candidate.originalGeneration,
                    parentGeneration: candidate.parentGeneration,
                    nonce: candidate.spentNonce,
                    decisionSha256: predecessor.decisionSha256
                }
            ],
            [
                uri + ".successor-3#" + generation,
                expectedForwardClaim(nonce, digest)
            ]
        ]);

        const receipt = {
            ...expectedForwardClaim(nonce, digest),
            schema: "pbos.mb03.forward-candidate-receipt.v1",
            claimGeneration: generation
        };

        const observation = expectedForwardObservation(
            external.supplied.decision.deployment
        );

        return {
            external, digest, records, receipt,
            observation, generation, uri
        };
    }

    it("independently verifies an exact external reservation", () => {
        const f = completeFixture();

        const result = verifyForwardCandidateDeliveryClaims(
            f.observation,
            f.receipt,
            nonce,
            f.generation,
            key => f.records.get(key),
            f.external,
            f.digest
        );

        expect(result.decisionSha256).toBe(f.digest);
        expect(result.missionExecutionAuthorized).toBe(false);
        expect(result.certificationGranted).toBe(false);
    });

    it("rejects a receipt carrying the wrong decision digest", () => {
        const f = completeFixture();

        f.receipt.decisionSha256 = "0".repeat(64);

        expect(() => verifyForwardCandidateDeliveryClaims(
            f.observation,
            f.receipt,
            nonce,
            f.generation,
            key => f.records.get(key),
            f.external,
            f.digest
        )).toThrow();
    });

    it("rejects a substituted protected journal record", () => {
        const f = completeFixture();

        f.records.set(
            f.uri + ".successor-3#" + f.generation,
            expectedForwardClaim(nonce, "0".repeat(64))
        );

        expect(() => verifyForwardCandidateDeliveryClaims(
            f.observation,
            f.receipt,
            nonce,
            f.generation,
            key => f.records.get(key),
            f.external,
            f.digest
        )).toThrow();
    });
});
