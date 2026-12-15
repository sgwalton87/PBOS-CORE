import { describe, expect, it } from "vitest";
import candidate from "../infra/mb03/mission-001-forward-candidate.json";
import {
    constructForwardDeploymentDecision,
    validateForwardDecisionDocument,
    verifyForwardDeploymentDecision,
    type ForwardDecisionInputs
} from "../pbos/production-runtime/mission-forward-decision";
import {
    evidenceDigest, evidenceJson
} from "../pbos/master-builder/remote-attestation";

function fixture(): ForwardDecisionInputs {
    // Synthetic deployment only.
    const deployment = {
        ...structuredClone(candidate.deployment),
        controllerImage:
            "us-west1-docker.pkg.dev/pbos-genesis-staging/pbos-executor/mb03-playbook-controller@sha256:" +
            "a".repeat(64),
        controllerEntrypoint: "b".repeat(64),
        jobGeneration: "50",
        jobSpecSha256: "c".repeat(64)
    };

    return {
        coreCommit: "d".repeat(40),
        deployment,
        observedDeployment: structuredClone(deployment),
        executionCount: candidate.baselineCount,
        latestExecution: candidate.latestExecution,
        nonce: "8b72d9a3-5b00-48f9-9893-677baf225252",
        rehearsalReceiptSha256: "e".repeat(64),
        rehearsalReviewComment: 123
    };
}

describe("external forward deployment decision", () => {
    it("binds an immutable external decision without authorizing execution", () => {
        const result =
            constructForwardDeploymentDecision(fixture());

        expect(result.decision.executionAuthorized).toBe(false);

        expect(result.decisionSha256).toBe(
            evidenceDigest(evidenceJson(result.decision))
        );

        expect(result.decision.parentGeneration)
            .toBe(candidate.spentGeneration);
    });

    it("permits only the exact armed identity transition and leaves network policy pinned", () => {
        const input = fixture();
        const dedicated = "pbos-mb03-a1-controller@pbos-genesis-staging.iam.gserviceaccount.com";
        function decide(changes: Partial<typeof input.deployment>) {
            const deployment = {...input.deployment, jobGeneration: "54", controllerIdentity: dedicated, ...changes};
            return constructForwardDeploymentDecision({...input, deployment, observedDeployment: structuredClone(deployment)});
        }
        expect(decide({}).decision.executionAuthorized).toBe(false);
        for (const controllerIdentity of [candidate.deployment.controllerIdentity, "unreviewed"])
            expect(() => decide({controllerIdentity})).toThrow("FORWARD_UNREVIEWED_CHANGE:controllerIdentity");
        expect(() => decide({jobGeneration:"52"})).toThrow("FORWARD_UNREVIEWED_CHANGE:controllerIdentity");
        for (const jobGeneration of ["53","55"])
            expect(() => decide({jobGeneration})).toThrow("FORWARD_UNREVIEWED_GENERATION");
        expect(() => decide({controllerRuntimePolicySha256:"f".repeat(64)}))
            .toThrow("FORWARD_UNREVIEWED_CHANGE:controllerRuntimePolicySha256");
    });

    it("rejects disagreement between planned and observed deployment", () => {
        const input = fixture();

        input.observedDeployment.jobGeneration = "51";

        expect(() =>
            constructForwardDeploymentDecision(input)
        ).toThrow("FORWARD_DEPLOYMENT_DRIFT");
    });

    it("rejects changes outside the controller transition", () => {
        for (const field of [
            "workerImage", "model",
            "providerPublicKeySha256",
            "brokerRevision", "sandboxProject"
        ] as const) {
            const input = fixture();

            input.deployment[field] = "unreviewed";
            input.observedDeployment[field] = "unreviewed";

            expect(() =>
                constructForwardDeploymentDecision(input)
            ).toThrow("FORWARD_UNREVIEWED_CHANGE");
        }
    });

    it("rejects historical controller deployment reuse", () => {
        const input = fixture();

        input.deployment = structuredClone(candidate.deployment);
        input.observedDeployment =
            structuredClone(candidate.deployment);

        expect(() =>
            constructForwardDeploymentDecision(input)
        ).toThrow();
    });

    it("rejects execution history drift", () => {
        const input = fixture();

        input.executionCount++;

        expect(() =>
            constructForwardDeploymentDecision(input)
        ).toThrow();
    });

    it("rejects spent nonces", () => {
        const input = fixture();

        input.nonce = candidate.spentNonce;

        expect(() =>
            constructForwardDeploymentDecision(input)
        ).toThrow();
    });

    it("changes the decision digest when receipt evidence changes", () => {
        const input = fixture();

        const first =
            constructForwardDeploymentDecision(input);

        input.rehearsalReceiptSha256 = "f".repeat(64);

        const second =
            constructForwardDeploymentDecision(input);

        expect(first.decisionSha256)
            .not.toBe(second.decisionSha256);
    });
});


describe("external decision integrity", () => {
    it("validates and snapshots the full offline document without granting authority", () => {
        const supplied = constructForwardDeploymentDecision(fixture());
        const parsed = validateForwardDecisionDocument(supplied);
        expect(parsed).toEqual(supplied);
        expect(parsed).not.toBe(supplied);
        expect(parsed.decision).not.toBe(supplied.decision);
        expect(parsed.decision.executionAuthorized).toBe(false);
        supplied.decision.deployment.jobGeneration = "51";
        expect(parsed.decision.deployment.jobGeneration).toBe("50");
    });

    it.each(["status", "extra-wrapper", "missing-wrapper", "extra-decision", "repository", "publication", "parent", "authority"])(
        "rejects a self-consistent document with an altered %s policy", changed => {
            const supplied = constructForwardDeploymentDecision(fixture());
            if (changed === "status") supplied.status = "APPROVED";
            if (changed === "extra-wrapper") Object.assign(supplied, { approved: true });
            if (changed === "missing-wrapper") delete (supplied as Partial<typeof supplied>).status;
            if (changed === "extra-decision") Object.assign(supplied.decision, { approved: true });
            if (changed === "repository") supplied.decision.repository = "example/other";
            if (changed === "publication") supplied.decision.publication.path = "docs/other.md";
            if (changed === "parent") supplied.decision.parentGeneration = "123";
            if (changed === "authority") supplied.decision.executionAuthorized = true;
            supplied.decisionSha256 = evidenceDigest(evidenceJson(supplied.decision));
            expect(() => validateForwardDecisionDocument(supplied)).toThrow();
            expect(() => verifyForwardDeploymentDecision(supplied, fixture(), supplied.decisionSha256)).toThrow();
        });

    it("accepts an exact reviewed decision", () => {
        const input = fixture();
        const supplied =
            constructForwardDeploymentDecision(input);

        expect(() => verifyForwardDeploymentDecision(
            supplied, input, supplied.decisionSha256
        )).not.toThrow();
    });

    it("rejects a substituted reviewed digest", () => {
        const input = fixture();
        const supplied =
            constructForwardDeploymentDecision(input);

        expect(() => verifyForwardDeploymentDecision(
            supplied, input, "0".repeat(64)
        )).toThrow("FORWARD_REVIEW_DIGEST_MISMATCH");
    });

    it("rejects a tampered decision body", () => {
        const input = fixture();
        const supplied =
            constructForwardDeploymentDecision(input);

        supplied.decision.coreCommit = "f".repeat(40);

        expect(() => verifyForwardDeploymentDecision(
            supplied, input, supplied.decisionSha256
        )).toThrow("FORWARD_DECISION_INTEGRITY_FAILURE");
    });

    it("rejects independently observed deployment drift", () => {
        const input = fixture();
        const supplied =
            constructForwardDeploymentDecision(input);

        input.deployment.jobGeneration = "51";
        input.observedDeployment.jobGeneration = "51";

        expect(() => verifyForwardDeploymentDecision(
            supplied, input, supplied.decisionSha256
        )).toThrow("FORWARD_OBSERVED_DECISION_MISMATCH");
    });

    it("rejects substituted rehearsal evidence", () => {
        const input = fixture();
        const supplied =
            constructForwardDeploymentDecision(input);

        input.rehearsalReceiptSha256 = "f".repeat(64);

        expect(() => verifyForwardDeploymentDecision(
            supplied, input, supplied.decisionSha256
        )).toThrow("FORWARD_OBSERVED_DECISION_MISMATCH");
    });

    it("rejects unauthorized execution flag changes", () => {
        const input = fixture();
        const supplied =
            constructForwardDeploymentDecision(input);

        supplied.decision.executionAuthorized = true;

        expect(() => verifyForwardDeploymentDecision(
            supplied, input, supplied.decisionSha256
        )).toThrow();
    });
});
