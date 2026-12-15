import {
    constructForwardDeploymentDecision,
    type ForwardDecisionInputs
} from "../pbos/production-runtime/mission-forward-decision";

import {
    forwardCandidateWorkerExecutor
} from "../pbos/production-runtime/hosted-remote-worker-mission";

import {applyMutation} from "../scripts/mb03_review/a1/mutation-service";
import type {NeonLeaseSql} from "../pbos/production-runtime/neon-fenced-lease-provider";
import { createHash,generateKeyPairSync, randomUUID, sign } from "node:crypto";
import {
    hostedApprovalSigningBytes,
    type SignedForwardContinuationApproval
} from "../pbos/production-runtime/hosted-signed-mission-approval";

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

const keys = generateKeyPairSync("ed25519");
const publicPem = keys.publicKey.export({
    type: "spki", format: "pem"
}).toString();

function signed(
    attempt = nonce,
    overrides: Partial<SignedForwardContinuationApproval["payload"]> = {}
): SignedForwardContinuationApproval {
    const now = Date.now();
    const payload: SignedForwardContinuationApproval["payload"] = {
        schema: "pbos.hosted-forward-continuation.v1",
        missionId: candidate.missionId,
        repository: candidate.repository,
        commit: candidate.originalSource,
        operatorId: "viveca-walton",
        scopeDigest: forward.forwardCandidateDigest,
        issuedAt: new Date(now - 1000).toISOString(),
        expiresAt: new Date(now + 120000).toISOString(),
        nonce: attempt,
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

function fixture(enableOffline = true, loseClaimAck = false) {
    // This legacy sequencing fixture substitutes the controller scope. The integrated test uses the real guard.
    // The journal uses a process-local HTTP transport.
    if (enableOffline) {
        vi.spyOn(
            forward, "assertForwardExecutionAuthorized"
        ).mockImplementation(() => {});

        // Test-only custody substitution. Actual signature
        // verification still runs with the generated key.
        vi.spyOn(
            forward, "assertForwardCustodianKey"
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

        if ((options?.method ?? "GET") === "GET") {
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
            bucket, name, generation: "123",size:String(Buffer.byteLength(String(options?.body))),
            md5Hash:createHash("md5").update(String(options?.body)).digest("base64")
        });
    };

    // The controller cannot write directly. Exercise the real private relay with
    // a process-local one-use SQL slot and the storage transport above.
    let reserved=false,decision=forward.forwardCandidateDigest;
    const db={query:async(sql:string)=>{
        if(sql.includes("reserve_mutation(")){
            const ticket=reserved?null:randomUUID();
            reserved=true;
            return {rows:[{ticket}]};
        }
        expect(sql).toMatch(/advance_mutation\(|retain_mutation_response\(/);
        return {rows:[{ok:true}]};
    }} as unknown as NeonLeaseSql;
    const deadline=Date.now()+120000,manifest="a".repeat(64);
    const proof={entry:randomUUID(),owner:randomUUID(),manifest,expires:deadline,
        execution:"pbos-mb03-playbook-codex-fixture",fence:"1"};
    const journal = new GcsRemoteDispatchJournal(
        bucket,token,async()=>{throw Error("unexpected direct controller HTTP");},async()=>true,
        async data=>{
            const receipt=await applyMutation({proof,kind:"journal",expected:"0",body:JSON.stringify(data)},
                {manifest,deadline,forwardBody:JSON.stringify(forward.expectedForwardClaim(nonce,decision)),
                    seed:d.stateGeneration,seedSha:d.stateSha256,scope:decision,approval:"b".repeat(64),
                    packageSha:"c".repeat(64),limit:0,revision:"pbos-mb03-a1-state-fixture"},
                db,async()=>({value:await token(),expires:deadline}),http);
            return receipt.generation;
        }
    );

    const input = {
        nonce,
        ownerConfirmedNonce: nonce,
        approval: signed(),
        registeredPublicKey: publicPem,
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
        input, rows, before, token, bindDecision:(sha:string)=>{decision=sha;},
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

    it("refuses an unmediated forward claim before any direct request",async()=>{
        const f=fixture();
        const direct=new GcsRemoteDispatchJournal(bucket,f.token);
        await expect(direct.claimMission001Forward(nonce,f.input.signal,forward.forwardCandidateDigest))
            .rejects.toThrow("A1_FORWARD_JOURNAL_AUTHORITY");
        expect(f.token).not.toHaveBeenCalled();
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
                ownerConfirmedNonce: otherNonce,
                approval: signed(otherNonce)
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
        ).rejects.toThrow("A1_MUTATION_OCCUPIED");
        expect(f.posts()).toBe(1);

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
        ).rejects.toThrow("A1_MUTATION_OCCUPIED");
        expect(f.posts()).toBe(1);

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


describe("forward cryptographic admission", () => {
    it("rejects forged signatures before reservation", async () => {
        const f = fixture();

        f.input.approval = {
            ...signed(),
            signatureBase64: Buffer.alloc(64).toString("base64")
        };

        await expect(
            submitForwardCandidateOnce(f.input)
        ).rejects.toThrow("FORWARD_SIGNATURE_REJECTED");

        expect(f.posts()).toBe(0);
    });

    it("rejects historical recovery signature schemas", async () => {
        const f = fixture();

        f.input.approval = signed(nonce, {
            schema: "pbos.hosted-terminal-successor.v1" as never
        });

        await expect(
            submitForwardCandidateOnce(f.input)
        ).rejects.toThrow("FORWARD_SIGNATURE_REJECTED");

        expect(f.posts()).toBe(0);
    });

    it("rejects a changed decision digest", async () => {
        const f = fixture();

        f.input.approval = signed(nonce, {
            scopeDigest: "0".repeat(64)
        });

        await expect(
            submitForwardCandidateOnce(f.input)
        ).rejects.toThrow("FORWARD_SIGNATURE_REJECTED");

        expect(f.posts()).toBe(0);
    });

    it("rejects an expired custodian signature", async () => {
        const f = fixture();
        const now = Date.now();

        f.input.approval = signed(nonce, {
            issuedAt: new Date(now - 120000).toISOString(),
            expiresAt: new Date(now - 1000).toISOString()
        });

        await expect(
            submitForwardCandidateOnce(f.input)
        ).rejects.toThrow("FORWARD_SIGNATURE_REJECTED");

        expect(f.posts()).toBe(0);
    });

    it("rejects a signature belonging to another nonce", async () => {
        const f = fixture();
        f.input.approval = signed(otherNonce);

        await expect(
            submitForwardCandidateOnce(f.input)
        ).rejects.toThrow();

        expect(f.posts()).toBe(0);
    });

    it("rejects unregistered custody keys", async () => {
        const f = fixture();

        vi.mocked(
            forward.assertForwardCustodianKey
        ).mockRestore();

        await expect(
            submitForwardCandidateOnce(f.input)
        ).rejects.toThrow();

        expect(f.posts()).toBe(0);
    });
});


describe("protected forward worker entry", () => {
    it("refuses execution before reading worker dependencies", () => {
        expect(() => forwardCandidateWorkerExecutor(
            undefined as never,
            undefined as never,
            undefined as never,
            undefined as never,
            undefined as never,
            undefined as never
        )).toThrow("FORWARD_EXECUTION_NOT_AUTHORIZED");
    });
});


function externalFixture(loseClaimAck = false) {
    const f = fixture(true, loseClaimAck);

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

    f.bindDecision(supplied.decisionSha256);
    f.input.inspect.mockResolvedValue(
        forward.expectedForwardObservation(deployment)
    );

    const input = {
        ...f.input,
        authenticatedDecision: {supplied, observed},
        approval: signed(nonce, {
            scopeDigest: supplied.decisionSha256
        })
    };

    return {...f, input, supplied, observed};
}

describe("external decision admission integration", () => {

    it("writes the authenticated digest into exactly one reservation", async () => {
        const f = externalFixture();

        const result = await submitForwardCandidateOnce(
            f.input
        );

        expect(result).toEqual({
            generation: "123",
            nonce,
            decisionSha256: f.supplied.decisionSha256
        });

        expect(
            f.rows[uri + ".successor-3#123"]
        ).toEqual(
            forward.expectedForwardClaim(
                nonce, f.supplied.decisionSha256
            )
        );

        expect(f.posts()).toBe(1);
        expect(f.input.submitOnce).toHaveBeenCalledOnce();

        for (const key of Object.keys(f.before)) {
            expect(f.rows[key]).toEqual(f.before[key]);
        }
    });

    it("rejects a historical signature for an external decision", async () => {
        const f = externalFixture();

        f.input.approval = signed();

        await expect(
            submitForwardCandidateOnce(f.input)
        ).rejects.toThrow();

        expect(f.posts()).toBe(0);
        expect(f.input.submitOnce).not.toHaveBeenCalled();
    });

    it("rejects an altered external decision before reservation", async () => {
        const f = externalFixture();

        f.supplied.decision.coreCommit = "f".repeat(40);

        await expect(
            submitForwardCandidateOnce(f.input)
        ).rejects.toThrow();

        expect(f.posts()).toBe(0);
    });

    it("rejects deployment drift before reservation", async () => {
        const f = externalFixture();

        f.input.inspect.mockResolvedValue(
            forward.expectedForwardObservation()
        );

        await expect(
            submitForwardCandidateOnce(f.input)
        ).rejects.toThrow();

        expect(f.posts()).toBe(0);
    });

    it("rejects deployment drift after reservation", async () => {
        const f = externalFixture();

        f.input.inspect
            .mockResolvedValueOnce(
                forward.expectedForwardObservation(
                    f.observed.deployment
                )
            )
            .mockResolvedValueOnce(
                forward.expectedForwardObservation()
            );

        await expect(
            submitForwardCandidateOnce(f.input)
        ).rejects.toThrow();

        expect(f.posts()).toBe(1);
        expect(f.input.submitOnce).not.toHaveBeenCalled();
    });

    it("preserves the external reservation after lost acknowledgment", async () => {
        const f = externalFixture(true);

        await expect(
            submitForwardCandidateOnce(f.input)
        ).rejects.toThrow("fixture claim response lost");

        expect(f.posts()).toBe(1);

        expect(
            f.rows[uri + ".successor-3#123"]
        ).toEqual(
            forward.expectedForwardClaim(
                nonce, f.supplied.decisionSha256
            )
        );

        await expect(
            submitForwardCandidateOnce(f.input)
        ).rejects.toThrow("A1_MUTATION_OCCUPIED");
        expect(f.posts()).toBe(1);

        expect(f.input.submitOnce).not.toHaveBeenCalled();
    });

    it("does not submit twice after a lost submission acknowledgment", async () => {
        const f = externalFixture();

        f.input.submitOnce.mockRejectedValueOnce(
            Error("fixture submission response lost")
        );

        await expect(
            submitForwardCandidateOnce(f.input)
        ).rejects.toThrow("fixture submission response lost");

        await expect(
            submitForwardCandidateOnce(f.input)
        ).rejects.toThrow("A1_MUTATION_OCCUPIED");
        expect(f.posts()).toBe(1);

        expect(f.input.submitOnce).toHaveBeenCalledOnce();
    });

    it("admits only one concurrent external-decision submission", async () => {
        const f = externalFixture();

        const outcomes = await Promise.allSettled([
            submitForwardCandidateOnce(f.input),
            submitForwardCandidateOnce(f.input)
        ]);

        expect(outcomes.map(x => x.status).sort())
            .toEqual(["fulfilled", "rejected"]);

        expect(f.input.submitOnce).toHaveBeenCalledOnce();
    });
});
