import { describe, expect, it, vi } from "vitest";
import { generateKeyPairSync, sign } from "node:crypto";
import candidate from "../infra/mb03/mission-001-forward-candidate.json";

import {
    constructForwardDeploymentDecision,
    verifyAuthenticatedForwardDecision,
    type ForwardDecisionInputs
} from "../pbos/production-runtime/mission-forward-decision";

import {
    hostedApprovalSigningBytes,
    type SignedForwardContinuationApproval
} from "../pbos/production-runtime/hosted-signed-mission-approval";

import { successorLineage }
    from "../pbos/production-runtime/terminal-successor-admission";

// Test-only trust substitution. Production pin remains unchanged.
vi.mock(
    "../pbos/production-runtime/mission-forward-claim",
    async importOriginal => {
        const original = await importOriginal<
            typeof import("../pbos/production-runtime/mission-forward-claim")
        >();
        return {
            ...original,
            assertForwardCustodianKey: vi.fn()
        };
    }
);

const keys = generateKeyPairSync("ed25519");

const pem = keys.publicKey.export({
    type: "spki", format: "pem"
}).toString();

const nonce = "8b72d9a3-5b00-48f9-9893-677baf225252";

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

    const supplied =
        constructForwardDeploymentDecision(observed);

    const payload:
        SignedForwardContinuationApproval["payload"] = {
        schema: "pbos.hosted-forward-continuation.v1",
        missionId: successorLineage.missionId,
        repository: successorLineage.repository,
        commit: successorLineage.commit,
        operatorId: successorLineage.operatorId,
        scopeDigest: supplied.decisionSha256,
        issuedAt: "2026-12-07T21:59:00Z",
        expiresAt: "2026-12-07T22:09:00Z",
        nonce
    };

    const approval = {
        payload,
        signatureBase64: sign(
            null,
            hostedApprovalSigningBytes(payload),
            keys.privateKey
        ).toString("base64")
    };

    return {
        supplied,
        observed,
        approval,
        registeredPublicKey: pem,
        ownerConfirmedNonce: nonce,
        now: new Date("2026-12-07T22:00:00Z")
    };
}

describe("authenticated external decision pathway", () => {
    it("accepts an exact signed synthetic decision", () => {
        expect(() => verifyAuthenticatedForwardDecision(
            fixture()
        )).not.toThrow();
    });

    it("rejects a corrupted signature", () => {
        const f = fixture();
        f.approval.signatureBase64 =
            Buffer.alloc(64).toString("base64");
        expect(() => verifyAuthenticatedForwardDecision(f))
            .toThrow("FORWARD_SIGNATURE_REJECTED");
    });

    it("rejects expired authorization", () => {
        const f = fixture();
        f.now = new Date("2026-12-07T22:10:00Z");
        expect(() => verifyAuthenticatedForwardDecision(f))
            .toThrow("FORWARD_SIGNATURE_REJECTED");
    });

    it("rejects the wrong signing key", () => {
        const f = fixture();
        f.registeredPublicKey =
            generateKeyPairSync("ed25519")
                .publicKey.export({
                    type: "spki", format: "pem"
                }).toString();
        expect(() => verifyAuthenticatedForwardDecision(f))
            .toThrow("FORWARD_SIGNATURE_REJECTED");
    });

    it("rejects owner nonce mismatch", () => {
        const f = fixture();
        f.ownerConfirmedNonce =
            "11111111-1111-4111-8111-111111111111";
        expect(() => verifyAuthenticatedForwardDecision(f))
            .toThrow("FORWARD_OWNER_NONCE_MISMATCH");
    });

    it("rejects signature nonce mismatch", () => {
        const f = fixture();
        const payload = {
            ...f.approval.payload,
            nonce: "11111111-1111-4111-8111-111111111111"
        };
        f.approval = {
            payload,
            signatureBase64: sign(
                null,
                hostedApprovalSigningBytes(payload),
                keys.privateKey
            ).toString("base64")
        };
        expect(() => verifyAuthenticatedForwardDecision(f))
            .toThrow("FORWARD_SIGNATURE_NONCE_MISMATCH");
    });

    it("rejects a substituted decision", () => {
        const f = fixture();
        f.supplied.decision.coreCommit = "f".repeat(40);
        expect(() => verifyAuthenticatedForwardDecision(f))
            .toThrow("FORWARD_DECISION_INTEGRITY_FAILURE");
    });

    it("rejects deployment drift", () => {
        const f = fixture();
        f.observed.observedDeployment.jobGeneration =
            "999999";
        expect(() => verifyAuthenticatedForwardDecision(f))
            .toThrow("FORWARD_DEPLOYMENT_DRIFT");
    });

    it("rejects substituted rehearsal evidence", () => {
        const f = fixture();
        f.observed.rehearsalReceiptSha256 = "f".repeat(64);
        expect(() => verifyAuthenticatedForwardDecision(f))
            .toThrow("FORWARD_OBSERVED_DECISION_MISMATCH");
    });
});
