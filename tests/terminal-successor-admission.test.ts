import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import reviewed from "../infra/mb03/mission-001-continuation-review.json";
import { GcsRemoteDispatchJournal } from "../pbos/master-builder/remote-dispatch-journal";
import { hostedApprovalSigningBytes, type SignedTerminalSuccessorApproval } from "../pbos/production-runtime/hosted-signed-mission-approval";
import { evidenceDigest, evidenceJson } from "../pbos/master-builder/remote-attestation";
import { submitReviewedMission001Successor } from "../pbos/production-runtime/terminal-successor-admission";

import { interruptedPlan } from "../pbos/production-runtime/hosted-plan-ready-inspection";
import { verifyTerminalClaims, verifyTerminalExecutionOutcome } from "../pbos/tools/mb03-verify-terminal-delivery";

const now = new Date("2026-01-01T00:00:00Z");
const expires = new Date(now.getTime() + 15 * 60_000);
const fixture = generateKeyPairSync("ed25519");
const publicPem = fixture.publicKey.export({ type: "spki", format: "pem" }).toString();
const bucket = "pbos-genesis-staging-mb03-dispatch-journal";
const original = reviewed.decision.reservation.slice(("gs://" + bucket + "/").length);
const originalBody = JSON.stringify({ sourceSha: reviewed.decision.originalSource, bindingDigest: reviewed.decision.reservationBinding });

const predecessorBody = JSON.stringify({ parentGeneration: reviewed.decision.reservationGeneration,
  decisionSha256: reviewed.decision.predecessorDecisionSha256, nonce: reviewed.decision.predecessorNonce });
function signed(overrides: Partial<SignedTerminalSuccessorApproval["payload"]> = {}): SignedTerminalSuccessorApproval {
  const payload = { schema: "pbos.hosted-terminal-successor.v1" as const,
    missionId: reviewed.decision.missionId, repository: reviewed.decision.repository, commit: reviewed.decision.originalSource,
    operatorId: "viveca-walton", scopeDigest: reviewed.decisionSha256,
    issuedAt: now.toISOString(), expiresAt: expires.toISOString(), nonce: randomUUID(), ...overrides };
  return { payload, signatureBase64: sign(null, hostedApprovalSigningBytes(payload), fixture.privateKey).toString("base64") };
}

// Exercise the real journal client against a process-local GCS transport, including create-only conflicts.
function rehearsal(afterCreate: () => void = () => {}, receiptName = original + ".successor-2") {
  const objects = new Map([[original, originalBody], [original + ".successor-1", predecessorBody]]);
  let posts = 0;
  const http: typeof fetch = async (request, options) => {
    const url = new URL(String(request));
    expect(url.host).toBe("storage.googleapis.com");
    if (options?.method === "GET") {
      expect(url.pathname).toBe("/storage/v1/b/" + bucket);
      return Response.json({ retentionPolicy: { isLocked: true, retentionPeriod: "31536000" },
        iamConfiguration: { publicAccessPrevention: "enforced", uniformBucketLevelAccess: { enabled: true } } });
    }
    expect(options?.method).toBe("POST");
    expect(url.pathname).toBe("/upload/storage/v1/b/" + bucket + "/o");
    const name = url.searchParams.get("name")!;
    expect(name).toBe(original + ".successor-2");
    expect(url.searchParams.get("ifGenerationMatch")).toBe("0");
    posts++;
    if (objects.has(name)) return new Response(null, { status: 412 });
    objects.set(name, String(options?.body));
    afterCreate();
    return Response.json({ name: receiptName, bucket, generation: "123" });
  };
  const journal = new GcsRemoteDispatchJournal(bucket, async () => "offline-fixture", http);
  const approval = signed();
  let submissions = 0;
  const input = { submitOnce: async (receipt: { generation: string; decisionSha256: string; nonce: string; decision: typeof reviewed.decision }) => {
    submissions++;
    return receipt;
  }, inspect: async () => structuredClone(reviewed), approval, ownerConfirmedNonce: approval.payload.nonce,
    registeredPublicKey: publicPem, signal: new AbortController().signal, journal };
  return { input, objects, posts: () => posts, submissions: () => submissions };
}

describe("reviewed terminal successor admission (offline)", () => {
  it("claims one fixed slot linked to both preserved reservations and returns its generation", async () => {
    const { input, objects } = rehearsal();
    const receipt = await submitReviewedMission001Successor(input, () => now);
    expect(receipt).toEqual({ generation: "123", nonce: input.ownerConfirmedNonce, decisionSha256: reviewed.decisionSha256, decision: reviewed.decision });
    expect(JSON.parse(objects.get(original + ".successor-2")!)).toEqual({ nonce: input.ownerConfirmedNonce,
      decisionSha256: reviewed.decisionSha256, parentGeneration: reviewed.decision.predecessorGeneration, originalGeneration: reviewed.decision.reservationGeneration });
    expect(objects.get(original)).toBe(originalBody);
    expect(objects.get(original + ".successor-1")).toBe(predecessorBody);
  });

  it("admits at most one contender, even with two distinct valid nonces", async () => {
    const { input, objects, submissions } = rehearsal();
    const another = signed();
    const results = await Promise.allSettled([submitReviewedMission001Successor(input, () => now),
      submitReviewedMission001Successor({ ...input, approval: another, ownerConfirmedNonce: another.payload.nonce }, () => now)]);
    expect(results.map(r => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(results.find(r => r.status === "rejected")?.reason.message).toBe("SUCCESSOR_ALREADY_RESERVED");
    expect(objects.size).toBe(3);
    expect(submissions()).toBe(1);
    expect(objects.get(original)).toBe(originalBody);
    expect(objects.get(original + ".successor-1")).toBe(predecessorBody);
  });

  it("keeps the slot occupied after a lost acknowledgement, with no automatic retry", async () => {
    const { input, posts, objects } = rehearsal(() => { throw Error("synthetic disconnect"); });
    await expect(submitReviewedMission001Successor(input, () => now)).rejects.toThrow("synthetic disconnect");
    expect(posts()).toBe(1);
    await expect(submitReviewedMission001Successor(input, () => now)).rejects.toThrow("SUCCESSOR_ALREADY_RESERVED");
    expect(objects.get(original)).toBe(originalBody);
    expect(objects.get(original + ".successor-1")).toBe(predecessorBody);
  });

  it("does not resend after losing the response to submission", async () => {
    const { input, posts } = rehearsal();
    let submissions = 0;
    const lost = { ...input, submitOnce: async () => { submissions++; throw Error("response lost"); } };
    await expect(submitReviewedMission001Successor(lost, () => now)).rejects.toThrow("response lost");
    expect(posts()).toBe(1);
    await expect(submitReviewedMission001Successor(lost, () => now)).rejects.toThrow("SUCCESSOR_ALREADY_RESERVED");
    expect(submissions).toBe(1);
  });

  it("preserves the claim if a mission PR appears before submission", async () => {
    const { input, submissions, posts } = rehearsal();
    let reads = 0;
    const inspect = async () => {
      if (++reads > 1) throw Error("existing mission PR");
      return reviewed;
    };
    await expect(submitReviewedMission001Successor({ ...input, inspect }, () => now)).rejects.toThrow("existing mission PR");
    expect(posts()).toBe(1);
    expect(submissions()).toBe(0);
  });

  it("rejects a receipt for another object", async () => {
    const { input, posts } = rehearsal(undefined, original);
    await expect(submitReviewedMission001Successor(input, () => now)).rejects.toThrow("SUCCESSOR_CLAIM_UNCONFIRMED");
    expect(posts()).toBe(1);
  });

  it("rejects drift even if the modified decision is rehashed", async () => {
    const { input, posts } = rehearsal();
    const changed = structuredClone(reviewed);
    changed.decision.candidatePublicationBase = changed.decision.historicalPublicationBase;
    changed.decisionSha256 = evidenceDigest(evidenceJson(changed.decision));
    await expect(submitReviewedMission001Successor({ ...input, inspect: async () => changed }, () => now))
      .rejects.toThrow("SUCCESSOR_PACKET_CHANGED");
    expect(posts()).toBe(0);
  });

  it.each(["existing mission branch", "existing mission PR", "signed controller history"])(
    "stops before a claim when fresh inspection rejects %s", async finding => {
      const { input, posts } = rehearsal();
      await expect(submitReviewedMission001Successor({ ...input, inspect: async () => { throw Error(finding); } }, () => now))
        .rejects.toThrow(finding);
      expect(posts()).toBe(0);
    });

  it("rejects expired, wrong-scope, old-schema, wrong-source, wrong-key and unconfirmed grants before a write", async () => {
    const { input, posts } = rehearsal();
    const wrongKey = generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "pem" }).toString();
    for (const approval of [signed({ scopeDigest: reviewed.decision.predecessorDecisionSha256 }),
      signed({ nonce: reviewed.decision.predecessorNonce }), signed({nonce: interruptedPlan.nonce}),
      signed({ scopeDigest: "0".repeat(64) }), signed({ commit: reviewed.decision.candidatePublicationBase }),
      signed({ schema: "pbos.hosted-plan-ready-recovery.v1" as never }), signed({ operatorId: "other" }),
      signed({ missionId: "MB03-MISSION-002" })]) {
      await expect(submitReviewedMission001Successor({ ...input, approval, ownerConfirmedNonce: approval.payload.nonce }, () => now))
        .rejects.toThrow("SUCCESSOR_AUTHORITY_REJECTED");
    }
    for (const invalid of [{ ...input, registeredPublicKey: wrongKey }, { ...input, ownerConfirmedNonce: randomUUID() }]) {
      await expect(submitReviewedMission001Successor(invalid, () => now)).rejects.toThrow("SUCCESSOR_AUTHORITY_REJECTED");
    }
    await expect(submitReviewedMission001Successor(input, () => expires)).rejects.toThrow("SUCCESSOR_AUTHORITY_REJECTED");
    expect(posts()).toBe(0);
  });

  it("stops if the approval expires during the claim and preserves the consumed slot", async () => {
    let time = now;
    const { input, objects } = rehearsal(() => { time = expires; });
    await expect(submitReviewedMission001Successor(input, () => time)).rejects.toThrow("SUCCESSOR_AUTHORITY_REJECTED");
    expect(objects.size).toBe(3);
  });
});

describe("independent terminal journal verification", () => {
  const d = reviewed.decision;
  const claim = { schema: "pbos.mb03.terminal-continuation-result.v1", nonce: "a52f0456-afdf-4934-b7fc-af69ae7f8743",
    originalGeneration: d.reservationGeneration, parentGeneration: d.predecessorGeneration,
    decisionSha256: reviewed.decisionSha256, claimGeneration: "123" };

  function evidence() {
    return new Map<string, unknown>([
      [d.reservation + "#" + d.reservationGeneration, JSON.parse(originalBody)],
      [d.predecessorReservation + "#" + d.predecessorGeneration, JSON.parse(predecessorBody)],
      [d.reservation + ".successor-2#123", { originalGeneration: claim.originalGeneration, parentGeneration: claim.parentGeneration,
        decisionSha256: claim.decisionSha256, nonce: claim.nonce }]
    ]);
  }

  it("verifies both historical claim generations independently of the new claim", () => {
    const objects = evidence();
    const historic = { schema: "pbos.mb03.terminal-successor-result.v1", nonce: d.predecessorNonce,
      parentGeneration: d.reservationGeneration, claimGeneration: d.predecessorGeneration, decisionSha256: d.predecessorDecisionSha256 };
    objects.delete(d.reservation + ".successor-2#123");
    expect(verifyTerminalClaims("39", historic, uri => objects.get(uri))).toBe(d.predecessorDecisionSha256);
    expect(() => verifyTerminalClaims("40", historic, uri => objects.get(uri))).toThrow();
  });

  it("verifies the complete continuation chain and rejects every missing or altered link", () => {
    const objects = evidence();
    const verify = (receipt = claim, generation = "40") => verifyTerminalClaims(generation, receipt, uri => objects.get(uri));
    expect(verify()).toBe(reviewed.decisionSha256);
    for (const [uri, contents] of objects.entries()) {
      objects.set(uri, {});
      expect(() => verify()).toThrow();
      objects.set(uri, contents);
    }
    for (const invalid of [{nonce: d.predecessorNonce}, {parentGeneration: d.reservationGeneration},
      {originalGeneration: "1"}, {claimGeneration: "456"}, {decisionSha256: d.predecessorDecisionSha256}]) {
      expect(() => verify({...claim, ...invalid})).toThrow();
    }
    expect(() => verify(claim, "39")).toThrow();
    expect(() => verify(claim, "41")).toThrow();
  });
});

describe("independent terminal execution outcome", () => {
  const completed = { type: "Completed", status: "True" };
  const spec = { taskCount: 1, parallelism: 1, template: { spec: { maxRetries: 0 } } };
  const status = { succeededCount: 1, conditions: [completed] };
  it("accepts one completed task, including decimal-string provider counts", () => {
    verifyTerminalExecutionOutcome({ spec, status });
    verifyTerminalExecutionOutcome({ spec: { taskCount: "1", parallelism: "1", template: { spec: { maxRetries: "0" } } },
      status: { ...status, succeededCount: "1", failedCount: "0" } });
  });
  it.each([{ failedCount: 1 }, { retriedCount: 1 }, { cancelledCount: 1 }, { runningCount: 1 },
    { succeededCount: true }, { failedCount: null }, { conditions: [] },
    { conditions: [{ type: "Completed", status: "False" }] }, { conditions: [completed, completed] }])(
    "holds conflicting or malformed provider outcome %j", change => {
      expect(() => verifyTerminalExecutionOutcome({ spec, status: { ...status, ...change } })).toThrow();
    });
  it("rejects unexpected parallelism and null retry limits", () => {
    expect(() => verifyTerminalExecutionOutcome({ spec: { ...spec, parallelism: 2 }, status })).toThrow();
    expect(() => verifyTerminalExecutionOutcome({ spec: { ...spec, template: { spec: { maxRetries: null } } }, status })).toThrow();
  });
});
