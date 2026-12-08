import candidate from "../infra/mb03/mission-001-forward-candidate.json";
import predecessor from "../infra/mb03/mission-001-continuation-review.json";
import {
    verifyForwardClaimReadback,
    expectedForwardObservation
} from "../pbos/production-runtime/mission-forward-claim";

import { describe, expect, it } from "vitest";
import {
    expectedForwardClaim,
    forwardCandidateDigest,
    assertForwardExecutionAuthorized
} from "../pbos/production-runtime/mission-forward-claim";

const nonce = "8b72d9a3-5b00-48f9-9893-677baf225252";
const digest = "a".repeat(64);

describe("external forward decision binding", () => {
    it("preserves historical claim compatibility", () => {
        expect(expectedForwardClaim(nonce).decisionSha256)
            .toBe(forwardCandidateDigest);
    });

    it("binds the external decision digest", () => {
        expect(expectedForwardClaim(nonce, digest).decisionSha256)
            .toBe(digest);
    });

    it("distinguishes substituted decision digests", () => {
        expect(expectedForwardClaim(nonce, digest))
            .not.toEqual(
                expectedForwardClaim(nonce, "b".repeat(64))
            );
    });

    it("rejects malformed decision digests", () => {
        for (const invalid of ["", "invalid", "a".repeat(63),
            "a".repeat(65), "g".repeat(64)]) {
            expect(() => expectedForwardClaim(nonce, invalid))
                .toThrow();
        }
    });

    it("preserves reservation lineage", () => {
        const historical = expectedForwardClaim(nonce);
        const external = expectedForwardClaim(nonce, digest);

        expect(external).toEqual({
            ...historical,
            decisionSha256: digest
        });
    });

    it("preserves the live execution guard", () => {
        expect(() => assertForwardExecutionAuthorized())
            .toThrow("FORWARD_EXECUTION_NOT_AUTHORIZED");
    });
});


describe("external reservation readback", () => {
    const generation = "1796240125947999";
    const uri = predecessor.decision.reservation;

    function records() {
        return new Map<string, unknown>([
            [
                uri + "#" + candidate.originalGeneration,
                {
                    sourceSha: candidate.originalSource,
                    bindingDigest:
                        predecessor.decision.reservationBinding
                }
            ],
            [
                predecessor.decision.predecessorReservation
                    + "#" + candidate.parentGeneration,
                {
                    decisionSha256:
                        predecessor.decision.predecessorDecisionSha256,
                    nonce:
                        predecessor.decision.predecessorNonce,
                    parentGeneration:
                        candidate.originalGeneration
                }
            ],
            [
                uri + ".successor-2#" + candidate.spentGeneration,
                {
                    decisionSha256: predecessor.decisionSha256,
                    originalGeneration: candidate.originalGeneration,
                    parentGeneration: candidate.parentGeneration,
                    nonce: candidate.spentNonce
                }
            ],
            [
                uri + ".successor-3#" + generation,
                expectedForwardClaim(nonce, digest)
            ]
        ]);
    }

    it("accepts the exact external decision reservation", () => {
        const stored = records();

        expect(() => verifyForwardClaimReadback(
            nonce, generation,
            key => stored.get(key), digest
        )).not.toThrow();
    });

    it("rejects a substituted decision digest", () => {
        const stored = records();

        expect(() => verifyForwardClaimReadback(
            nonce, generation,
            key => stored.get(key), "b".repeat(64)
        )).toThrow();
    });

    it("rejects a missing external reservation", () => {
        const stored = records();

        stored.delete(uri + ".successor-3#" + generation);

        expect(() => verifyForwardClaimReadback(
            nonce, generation,
            key => stored.get(key), digest
        )).toThrow();
    });

    it("rejects a historical reservation substitution", () => {
        const stored = records();

        stored.set(
            uri + ".successor-2#" + candidate.spentGeneration,
            {}
        );

        expect(() => verifyForwardClaimReadback(
            nonce, generation,
            key => stored.get(key), digest
        )).toThrow();
    });

    it("binds the observed controller deployment", () => {
        const deployment = {
            ...structuredClone(candidate.deployment),
            jobGeneration: "50"
        };

        expect(
            expectedForwardObservation(deployment).deployment
        ).toEqual(deployment);

        expect(
            expectedForwardObservation().deployment
        ).toEqual(candidate.deployment);
    });
});
