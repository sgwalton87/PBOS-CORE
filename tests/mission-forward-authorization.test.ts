import { describe, expect, it } from "vitest";
import { generateKeyPairSync, sign } from "node:crypto";
import {
    verifyForwardContinuationApproval,
    hostedApprovalSigningBytes,
    type SignedForwardContinuationApproval
} from "../pbos/production-runtime/hosted-signed-mission-approval";
import { successorLineage }
    from "../pbos/production-runtime/terminal-successor-admission";
import {
    assertForwardCustodianKey,
    assertForwardExecutionAuthorized
} from "../pbos/production-runtime/mission-forward-claim";

const keys = generateKeyPairSync("ed25519");
const pem = keys.publicKey.export({
    type: "spki", format: "pem"
}).toString();

const now = new Date("2026-12-07T22:00:00Z");
const digest = "a".repeat(64);
const nonce = "8b72d9a3-5b00-48f9-9893-677baf225252";

function fixture(
    overrides: Partial<
        SignedForwardContinuationApproval["payload"]
    > = {}
): SignedForwardContinuationApproval {
    const payload = {
        schema: "pbos.hosted-forward-continuation.v1" as const,
        missionId: successorLineage.missionId,
        repository: successorLineage.repository,
        commit: successorLineage.commit,
        operatorId: successorLineage.operatorId,
        scopeDigest: digest,
        issuedAt: "2026-12-07T21:59:00Z",
        expiresAt: "2026-12-07T22:09:00Z",
        nonce,
        ...overrides
    };

    return {
        payload,
        signatureBase64: sign(
            null,
            hostedApprovalSigningBytes(payload),
            keys.privateKey
        ).toString("base64")
    };
}

function verify(
    approval = fixture(),
    key = pem,
    expectedDigest = digest
) {
    return verifyForwardContinuationApproval(
        approval,
        successorLineage,
        key,
        now,
        expectedDigest
    );
}

describe("external decision authorization primitives", () => {
    it("accepts a valid disposable signature", () => {
        expect(verify()).toBe(true);
    });

    it("rejects a substituted decision digest", () => {
        expect(verify(
            fixture(), pem, "b".repeat(64)
        )).toBe(false);
    });

    it("rejects expired authorization", () => {
        expect(verify(fixture({
            issuedAt: "2026-12-07T21:40:00Z",
            expiresAt: "2026-12-07T21:50:00Z"
        }))).toBe(false);
    });

    it("rejects an incorrect signing key", () => {
        const other = generateKeyPairSync("ed25519");

        expect(verify(
            fixture(),
            other.publicKey.export({
                type: "spki", format: "pem"
            }).toString()
        )).toBe(false);
    });

    it("rejects nonce tampering after signing", () => {
        const original = fixture();

        expect(verify({
            ...original,
            payload: {
                ...original.payload,
                nonce: "11111111-1111-4111-8111-111111111111"
            }
        })).toBe(false);
    });

    it("rejects disposable keys as registered custodians", () => {
        expect(() => assertForwardCustodianKey(pem))
            .toThrow();
    });

    it("denies execution without a verified controller scope", () => {
        expect(() => assertForwardExecutionAuthorized())
            .toThrow("FORWARD_EXECUTION_NOT_AUTHORIZED");
    });
});
