import { readFileSync } from "node:fs";
import {
    deriveForwardCandidateIsolationProfile
} from "../pbos/tools/mb03-verify-terminal-delivery";
import {
    verifyForwardCandidateDeliveryClaims,
    verifyTerminalClaims
} from "../pbos/tools/mb03-verify-terminal-delivery";
import {
    forwardCandidateDigest
} from "../pbos/production-runtime/mission-forward-claim";
import { describe, expect, it } from "vitest";
import candidate from "../infra/mb03/mission-001-forward-candidate.json";
import previous from "../infra/mb03/mission-001-continuation-review.json";
import { expectedForwardClaim, verifyForwardClaimReadback } from "../pbos/production-runtime/mission-forward-claim";
import { GcsRemoteDispatchJournal } from "../pbos/master-builder/remote-dispatch-journal";

const nonce = "8b72d9a3-5b00-48f9-9893-677baf225252";
const d = previous.decision;
const bucket = "pbos-genesis-staging-mb03-dispatch-journal";
const uri = d.reservation;
function records(): Record<string, unknown> {
    return {
        [uri + "#" + d.reservationGeneration]: {sourceSha: d.originalSource, bindingDigest: d.reservationBinding},
        [d.predecessorReservation + "#" + d.predecessorGeneration]: {parentGeneration: d.reservationGeneration,
            decisionSha256: d.predecessorDecisionSha256, nonce: d.predecessorNonce},
        [uri + ".successor-2#" + candidate.spentGeneration]: {parentGeneration: d.predecessorGeneration,
            originalGeneration: d.reservationGeneration, decisionSha256: previous.decisionSha256, nonce: candidate.spentNonce},
        [uri + ".successor-3#123"]: expectedForwardClaim(nonce)
    };
}
describe("forward candidate (offline)", () => {
    it("checks all four generation-pinned records and rejects substitution or deletion", () => {
        const rows = records();
        verifyForwardClaimReadback(nonce, "123", key => rows[key]);
        for (const key of Object.keys(rows)) {
            expect(() => verifyForwardClaimReadback(nonce, "123", k => k === key ? {} : rows[k])).toThrow();
        }
        expect(() => verifyForwardClaimReadback(candidate.spentNonce, "123", k => rows[k])).toThrow();
        expect(() => verifyForwardClaimReadback(nonce, "latest", k => rows[k])).toThrow();
    });
    it("blocks unauthorized execution before accessing credentials or network", async () => {
        let tokens = 0;
        let requests = 0;
        const client = new GcsRemoteDispatchJournal(
            bucket,
            async () => { tokens++; return "fixture"; },
            async () => {
                requests++;
                throw Error("Unexpected network request");
            }
        );
        await expect(client.claimMission001Forward(
            nonce, new AbortController().signal
        )).rejects.toThrow("FORWARD_EXECUTION_NOT_AUTHORIZED");
        expect(tokens).toBe(0);
        expect(requests).toBe(0);
    });

    it("rejects reused generations and spent nonces before storage reads", () => {
        let reads = 0;
        const read = () => { reads++; return {}; };
        for (const generation of [
            candidate.originalGeneration,
            candidate.parentGeneration,
            candidate.spentGeneration
        ]) {
            expect(() => verifyForwardClaimReadback(
                nonce, generation, read
            )).toThrow();
        }
        expect(() => verifyForwardClaimReadback(
            candidate.spentNonce, "123", read
        )).toThrow();
        expect(reads).toBe(0);
    });
});


describe("forward candidate delivery verification", () => {
    function observation() {
        return structuredClone({
            deployment: candidate.deployment,
            publication: candidate.publication,
            originalSource: candidate.originalSource,
            missionIsolationProfile: candidate.missionIsolationProfile,
            executionCount: candidate.baselineCount,
            latestExecution: candidate.latestExecution,
            executionAuthorized: false
        });
    }

    function receipt() {
        return {
            schema: "pbos.mb03.forward-candidate-receipt.v1",
            decisionSha256: forwardCandidateDigest,
            originalGeneration: candidate.originalGeneration,
            predecessorGeneration: candidate.parentGeneration,
            parentGeneration: candidate.spentGeneration,
            claimGeneration: "123",
            nonce
        };
    }

    it("verifies candidate claims without granting authority", () => {
        const rows = records();
        expect(verifyForwardCandidateDeliveryClaims(
            observation(), receipt(), nonce, "123",
            key => rows[key]
        )).toEqual({
            status: "FORWARD_CANDIDATE_CLAIMS_VERIFIED",
            decisionSha256: forwardCandidateDigest,
            missionExecutionAuthorized: false,
            certificationGranted: false
        });
    });

    it("rejects drift in every deployment field before storage reads", () => {
        let reads = 0;
        for (const field of Object.keys(candidate.deployment)) {
            const changed = observation();
            const pins = changed.deployment as Record<string, unknown>;
            pins[field] = null;
            expect(() => verifyForwardCandidateDeliveryClaims(
                changed, receipt(), nonce, "123",
                () => { reads++; return {}; }
            )).toThrow();
        }
        expect(reads).toBe(0);
    });

    it("rejects changed publication, isolation and execution history", () => {
        let reads = 0;
        const valid = observation();
        const variants = [
            {...valid, publication: {...valid.publication, path: "other.md"}},
            {...valid, missionIsolationProfile: "0".repeat(64)},
            {...valid, executionCount: valid.executionCount + 1},
            {...valid, latestExecution: "different-execution"},
            {...valid, executionAuthorized: true}
        ];

        for (const changed of variants) {
            expect(() => verifyForwardCandidateDeliveryClaims(
                changed, receipt(), nonce, "123",
                () => { reads++; return {}; }
            )).toThrow();
        }
        expect(reads).toBe(0);
    });

    it("rejects receipt substitution and preserves historical generation rules", () => {
        let reads = 0;
        const read = () => { reads++; return {}; };

        expect(() => verifyForwardCandidateDeliveryClaims(
            observation(),
            {...receipt(), decisionSha256: "0".repeat(64)},
            nonce, "123", read
        )).toThrow();

        expect(() => verifyForwardCandidateDeliveryClaims(
            observation(),
            {...receipt(), parentGeneration: candidate.parentGeneration},
            nonce, "123", read
        )).toThrow();

        expect(() => verifyTerminalClaims(
            "49", receipt(), read
        )).toThrow();

        expect(reads).toBe(0);
    });
});


describe("forward worker isolation policy", () => {
    const fixture =
        "pbos/production-runtime/tests/fixtures/";

    const before = readFileSync(
        fixture + "mission-001-reviewed-input.md",
        "utf8"
    );

    const after = readFileSync(
        fixture + "mission-001-reviewed-output.md",
        "utf8"
    );

    it("reconstructs the exact generation-49 isolation profile", () => {
        expect(
            deriveForwardCandidateIsolationProfile(before, after)
        ).toBe(candidate.missionIsolationProfile);
    });

    it("rejects changed input bytes", () => {
        expect(() =>
            deriveForwardCandidateIsolationProfile(
                before + "unexpected change", after
            )
        ).toThrow();
    });

    it("rejects changed output bytes", () => {
        expect(() =>
            deriveForwardCandidateIsolationProfile(
                before, after + "unexpected change"
            )
        ).toThrow();
    });

    it("rejects reversed input and output", () => {
        expect(() =>
            deriveForwardCandidateIsolationProfile(after, before)
        ).toThrow();
    });
});
