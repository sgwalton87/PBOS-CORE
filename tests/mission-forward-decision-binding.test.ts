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
