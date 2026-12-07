import { afterEach, describe, expect, it, vi } from "vitest";
import candidate from "../infra/mb03/mission-001-forward-candidate.json";
import previous from "../infra/mb03/mission-001-continuation-review.json";
import * as forward from "../pbos/production-runtime/mission-forward-claim";
import {
    submitForwardCandidateOnce,
    type ForwardCandidateSubmission
} from "../pbos/production-runtime/mission-forward-admission";
import { GcsRemoteDispatchJournal }
    from "../pbos/master-builder/remote-dispatch-journal";

afterEach(() => vi.restoreAllMocks());

const nonce = "8b72d9a3-5b00-48f9-9893-677baf225252";
const otherNonce = "ab72d9a3-5b00-48f9-9893-677baf225253";
const d = previous.decision;
const bucket = "pbos-genesis-staging-mb03-dispatch-journal";
const uri = d.reservation;
const name = uri.slice(("gs://" + bucket + "/").length)
    + ".successor-3";

function fixture(enableOffline = true, loseClaimAck = false) {
    // ONLY the test substitutes the disabled authority guard.
    // The journal uses a process-local HTTP transport.
    if (enableOffline) {
        vi.spyOn(
            forward, "assertForwardExecutionAuthorized"
        ).mockImplementation(() => {});
    }

    const rows: Record<string, unknown> = {
        [uri + "#" + candidate.originalGeneration]: {
            sourceSha: d.originalSource,
            bindingDigest: d.reservationBinding
        },
        [d.predecessorReservation + "#" + candidate.parentGeneration]: {
            parentGeneration: candidate.originalGeneration,
            decisionSha256: d.predecessorDecisionSha256,
            nonce: d.predecessorNonce
        },
        [uri + ".successor-2#" + candidate.spentGeneration]: {
            originalGeneration: candidate.originalGeneration,
            parentGeneration: candidate.parentGeneration,
            decisionSha256: previous.decisionSha256,
            nonce: candidate.spentNonce
        }
    };

    const before = structuredClone(rows);
    let posts = 0;

    const token = vi.fn(async () => "offline-fixture");

    const http: typeof fetch = async (request, options) => {
        const url = new URL(String(request));

        expect(url.host).toBe("storage.googleapis.com");

        if (options?.method === "GET") {
            expect(url.pathname).toBe("/storage/v1/b/" + bucket);

            return Response.json({
                retentionPolicy: {
                    isLocked: true,
                    retentionPeriod: "31536000"
                },
                iamConfiguration: {
                    publicAccessPrevention: "enforced",
                    uniformBucketLevelAccess: {
                        enabled: true
                    }
                }
            });
        }

        expect(options?.method).toBe("POST");
        expect(url.pathname).toBe(
            "/upload/storage/v1/b/" + bucket + "/o"
        );
        expect(url.searchParams.get("name")).toBe(name);
        expect(url.searchParams.get("ifGenerationMatch")).toBe("0");

        posts++;

        const key = uri + ".successor-3#123";

        if (key in rows) {
            return new Response(null, {status: 412});
        }

        rows[key] = JSON.parse(String(options?.body));

        if (loseClaimAck) throw Error("fixture claim response lost");

        return Response.json({
            bucket, name, generation: "123"
        });
    };

    const journal = new GcsRemoteDispatchJournal(
        bucket, token, http
    );

    const input = {
        nonce,
        ownerConfirmedNonce: nonce,
        signal: new AbortController().signal,
        journal,
        inspect: vi.fn(async () =>
            forward.expectedForwardObservation()
        ),
        verifyAuthority: vi.fn(async () => {}),
        readObject: (key: string) => rows[key],
        submitOnce: vi.fn(async (
            receipt: ForwardCandidateSubmission
        ) => receipt)
    };

    return {
        input, rows, before, token,
        posts: () => posts
    };
}

describe("forward one-shot admission (offline)", () => {
    it("blocks live admission before all external access", async () => {
        const f = fixture(false);

        await expect(
            submitForwardCandidateOnce(f.input)
        ).rejects.toThrow("FORWARD_EXECUTION_NOT_AUTHORIZED");

        expect(f.token).not.toHaveBeenCalled();
        expect(f.input.inspect).not.toHaveBeenCalled();
        expect(f.input.submitOnce).not.toHaveBeenCalled();
    });

    it("creates one slot and submits exactly once", async () => {
        const f = fixture();

        expect(await submitForwardCandidateOnce(f.input))
            .toEqual({
                generation: "123",
                nonce,
                decisionSha256: forward.forwardCandidateDigest
            });

        expect(f.posts()).toBe(1);
        expect(f.input.submitOnce).toHaveBeenCalledOnce();

        for (const key of Object.keys(f.before)) {
            expect(f.rows[key]).toEqual(f.before[key]);
        }
    });

    it("admits at most one concurrent contender", async () => {
        const f = fixture();

        const outcomes = await Promise.allSettled([
            submitForwardCandidateOnce(f.input),
            submitForwardCandidateOnce({
                ...f.input,
                nonce: otherNonce,
                ownerConfirmedNonce: otherNonce
            })
        ]);

        expect(outcomes.map(x => x.status).sort())
            .toEqual(["fulfilled", "rejected"]);

        expect(f.input.submitOnce).toHaveBeenCalledOnce();
    });

    it("preserves a reservation after a lost claim acknowledgment", async () => {
        const f = fixture(true, true);

        await expect(
            submitForwardCandidateOnce(f.input)
        ).rejects.toThrow("fixture claim response lost");

        expect(f.posts()).toBe(1);

        await expect(
            submitForwardCandidateOnce(f.input)
        ).rejects.toThrow("SUCCESSOR_ALREADY_RESERVED");

        expect(f.input.submitOnce).not.toHaveBeenCalled();
    });

    it("does not resubmit after a lost submission acknowledgment", async () => {
        const f = fixture();

        f.input.submitOnce.mockRejectedValueOnce(
            Error("fixture submission response lost")
        );

        await expect(
            submitForwardCandidateOnce(f.input)
        ).rejects.toThrow("fixture submission response lost");

        await expect(
            submitForwardCandidateOnce(f.input)
        ).rejects.toThrow("SUCCESSOR_ALREADY_RESERVED");

        expect(f.input.submitOnce).toHaveBeenCalledOnce();
    });

    it("rejects changed deployment after reservation", async () => {
        const f = fixture();

        f.input.inspect
            .mockResolvedValueOnce(
                forward.expectedForwardObservation()
            )
            .mockResolvedValueOnce({
                ...forward.expectedForwardObservation(),
                executionCount: candidate.baselineCount + 1
            });

        await expect(
            submitForwardCandidateOnce(f.input)
        ).rejects.toThrow();

        expect(f.posts()).toBe(1);
        expect(f.input.submitOnce).not.toHaveBeenCalled();
    });

    it("rejects changed historical parents before reservation", async () => {
        const f = fixture();

        f.rows[uri + ".successor-2#" + candidate.spentGeneration] = {};

        await expect(
            submitForwardCandidateOnce(f.input)
        ).rejects.toThrow();

        expect(f.posts()).toBe(0);
    });

    it("stops if authority expires after the reservation", async () => {
        const f = fixture();

        f.input.verifyAuthority
            .mockResolvedValueOnce(undefined)
            .mockResolvedValueOnce(undefined)
            .mockRejectedValueOnce(Error("fixture authority expired"));

        await expect(
            submitForwardCandidateOnce(f.input)
        ).rejects.toThrow("fixture authority expired");

        expect(f.posts()).toBe(1);
        expect(f.input.submitOnce).not.toHaveBeenCalled();
    });
});
