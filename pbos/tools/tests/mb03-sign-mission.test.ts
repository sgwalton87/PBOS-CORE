import { generateKeyPairSync } from "node:crypto";
import { PassThrough } from "node:stream";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { readSigningPassphrase, confirmSigningPhrase, makeSuccessorPayload, signSuccessorPayload, assertRegisteredStagingKey, makeUnsignedMissionPayload, signMissionPayload, makeRecoveryPayload, signRecoveryPayload, recoveryPreview, recoveryLineage } from "../mb03-sign-mission";
import { verifyHostedMissionApproval, verifyPlanReadyRecoveryApproval } from "../../production-runtime/hosted-signed-mission-approval";

describe("MB-03 custodian signer", () => {
  const keys = generateKeyPairSync("ed25519");
  const privatePem = Buffer.from(keys.privateKey.export({ format: "pem", type: "pkcs8" }) as string);
  const publicPem = keys.publicKey.export({ format: "pem", type: "spki" }).toString();
  it("checks the registered replacement PEM before prompting for a mission signature", () => {
    const reviewed = readFileSync("docs/reviews/mb03-staging-signer-rotation-20261130/public.pem", "utf8");
    expect(() => assertRegisteredStagingKey(reviewed)).not.toThrow();
    expect(() => assertRegisteredStagingKey(publicPem)).toThrow("RECOVERY_PUBLIC_KEY_PIN");
    expect(() => assertRegisteredStagingKey(reviewed + privatePem.toString())).toThrow("public key only");
    expect(recoveryPreview().operatorPublicKeySha256).toBe("44f5ac7bb1e41e9f979ca0733a3eae1b73bf4745151f1071c7dfda630da0e99a");
  });
  it.each(["MB03-MISSION-001", "MB03-MISSION-002"] as const)("signs and verifies %s", missionId => {
    const payload = makeUnsignedMissionPayload(missionId, "viveca-walton", new Date("2026-11-24T20:00:00.000Z"), "11111111-1111-4111-8111-111111111111");
    const envelope = signMissionPayload(payload, privatePem, "", publicPem, new Date("2026-11-24T20:01:00Z"));
    expect(verifyHostedMissionApproval(envelope, { missionId, repository: "sgwalton87/playbook-platform", commit: payload.commit, operatorId: payload.operatorId,
      scope: missionId === "MB03-MISSION-001" ? { branch: "pbos/mission-MB03-MISSION-001", path: "docs/pbos-missions/MB03-MISSION-001.md", contentSha256: "bc314aa604692bd5545efe8346b1ad41cbddd97c6aa75a9beae75c98e8b6665f" } : { branch: "pbos/mission-MB03-MISSION-002", path: "docs/pbos-missions/MB03-MISSION-002.md", contentSha256: "a589864a241ac2d8d35416c317369d2ac350a4f1c254a6d1da0f1af575a2379b" } }, publicPem, new Date("2026-11-24T20:01:00.000Z"))).toBe(true);
  });
  it("refuses to issue an ordinary approval after the signing window expires", () => {
    const expired = makeUnsignedMissionPayload("MB03-MISSION-001", "viveca-walton", new Date(0));
    expect(() => signMissionPayload(expired, privatePem, "", publicPem)).toThrow();
  });
  it("uses the actual signing instant at both edges of the 15-minute window", () => {
    const issued = 1_800_000_000_000;
    const expires = issued + 15 * 60_000;
    const payload = makeUnsignedMissionPayload("MB03-MISSION-002", "viveca-walton", new Date(issued));
    for (const time of [issued - 1, expires, expires + 1]) {
      expect(() => signMissionPayload(payload, Buffer.alloc(0), "", publicPem, new Date(time))).toThrow("window is closed");
    }
    for (const time of [issued, expires - 1]) {
      expect(signMissionPayload(payload, privatePem, "", publicPem, new Date(time)).payload).toEqual(payload);
    }
  });
  it("rejects cross-mission reuse, wrong source, wrong operator and expiration", () => {
    const payload = makeUnsignedMissionPayload("MB03-MISSION-001", "viveca-walton", new Date("2026-11-24T20:00:00.000Z"), "22222222-2222-4222-8222-222222222222");
    const envelope = signMissionPayload(payload, privatePem, "", publicPem, new Date("2026-11-24T20:01:00Z"));
    const scope = { branch: "pbos/mission-MB03-MISSION-001", path: "docs/pbos-missions/MB03-MISSION-001.md", contentSha256: "bc314aa604692bd5545efe8346b1ad41cbddd97c6aa75a9beae75c98e8b6665f" };
    const expected = { missionId: "MB03-MISSION-001", repository: "sgwalton87/playbook-platform", commit: payload.commit, operatorId: "viveca-walton", scope };
    expect(verifyHostedMissionApproval(envelope, { ...expected, missionId: "MB03-MISSION-002", scope: { ...scope, branch: "pbos/mission-MB03-MISSION-002", path: "docs/pbos-missions/MB03-MISSION-002.md" } }, publicPem, new Date("2026-11-24T20:01:00.000Z"))).toBe(false);
    expect(verifyHostedMissionApproval(envelope, { ...expected, commit: "0".repeat(40) }, publicPem, new Date("2026-11-24T20:01:00.000Z"))).toBe(false);
    expect(verifyHostedMissionApproval(envelope, { ...expected, operatorId: "other" }, publicPem, new Date("2026-11-24T20:01:00.000Z"))).toBe(false);
    expect(verifyHostedMissionApproval(envelope, expected, publicPem, new Date("2026-11-24T20:16:00.000Z"))).toBe(false);
  });
});

describe("interrupted Mission 001 custodian approval", () => {
  const now = new Date("2026-11-26T00:00:00.000Z");
  const keys = generateKeyPairSync("ed25519");
  const publicPem = keys.publicKey.export({ type: "spki", format: "pem" }).toString();
  const privatePem = Buffer.from(keys.privateKey.export({ type: "pkcs8", format: "pem" }).toString());
  const payload = makeRecoveryPayload(now, "22222222-2222-4222-8222-222222222222");
  const signed = signRecoveryPayload(payload, privatePem, "", publicPem, now);
  it("previews the same scope without issuing a new nonce or starting the approval clock", () => {
    expect(recoveryPreview()).toEqual(recoveryPreview());
    expect(recoveryPreview().scopeDigest).toBe(payload.scopeDigest);
    expect(recoveryPreview()).not.toHaveProperty("issuedAt");
    expect(recoveryPreview()).not.toHaveProperty("signatureBase64");
  });
  it("permits recovery of only the pinned interrupted run during its own window", () => {
    expect(verifyPlanReadyRecoveryApproval(signed, recoveryLineage, publicPem, now)).toBe(true);
    expect(verifyPlanReadyRecoveryApproval(signed, recoveryLineage, publicPem, new Date(payload.expiresAt))).toBe(false);
    expect(verifyHostedMissionApproval(signed.approval as never, recoveryLineage, publicPem, now)).toBe(false);
    expect(verifyPlanReadyRecoveryApproval({ ...signed, publicationBase: signed.pin.commit }, recoveryLineage, publicPem, now)).toBe(false);
    expect(verifyPlanReadyRecoveryApproval({ ...signed, pin: { ...signed.pin, lockGeneration: "1" } }, recoveryLineage, publicPem, now)).toBe(false);
  });
  it("rejects a reused attempt nonce, other operator, and mismatched public key", () => {
    for (const invalid of [{ ...payload, nonce: signed.pin.nonce }, { ...payload, operatorId: "other" }]) {
      expect(() => signRecoveryPayload(invalid, privatePem, "", publicPem, now)).toThrow("RECOVERY_SIGNATURE_INVALID");
    }
    const wrong = generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "pem" }).toString();
    expect(() => signRecoveryPayload(payload, privatePem, "", wrong, now)).toThrow("RECOVERY_SIGNATURE_INVALID");
  });
});

describe("interactive Mission 001 continuation confirmation", () => {
  const phrase = "SUCCESSOR f634c6a2-57ca-41f2-8f02-1975ac8f7ef2 MB03-MISSION-001";
  it("accepts a corrected phrase and signs the original payload once with a disposable key", async () => {
    const payload = makeSuccessorPayload();
    const ask = vi.fn().mockResolvedValueOnce(phrase.slice(1)).mockResolvedValueOnce(phrase);
    await confirmSigningPhrase(phrase, true, ask);
    expect(ask).toHaveBeenCalledTimes(2);
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const envelope = signSuccessorPayload(payload, Buffer.from(privateKey.export({ format: "pem", type: "pkcs8" })),
      "", publicKey.export({ format: "pem", type: "spki" }).toString());
    expect(envelope.payload).toBe(payload);
  });
  it.each([["", true, 1], ["CANCEL", true, 1], [phrase.slice(1), false, 1], [phrase + " ", true, 2]] as const)(
    "rejects %j with correction enabled=%s after %i prompt(s)", async (answer, successor, count) => {
      const ask = vi.fn().mockResolvedValue(answer);
      await expect(confirmSigningPhrase(phrase, successor, ask)).rejects.toThrow("Signing cancelled");
      expect(ask).toHaveBeenCalledTimes(count);
    });
});

describe("hidden signing input", () => {
  function tty() {
    const stream = Object.assign(new PassThrough(), { isRaw: false, setRawMode: vi.fn() });
    stream.pause();
    return { stream, terminal: stream as unknown as NodeJS.ReadStream, display: { write: vi.fn(() => true) } };
  }
  it("accepts pasted input and restores the original terminal without echoing it", async () => {
    const { stream, terminal, display } = tty();
    const result = readSigningPassphrase(new AbortController().signal, terminal, display);
    stream.write(Buffer.from("test-fixture\r"));
    await expect(result).resolves.toBe("test-fixture");
    expect(stream.setRawMode.mock.calls).toEqual([[true], [false]]);
    expect(stream.isPaused()).toBe(true);
    expect(JSON.stringify(display.write.mock.calls)).not.toContain("test-fixture");
  });
  it.each(["deadline", "interrupt", "end"])("discards partial input on %s and releases listeners", async reason => {
    const { stream, terminal, display } = tty();
    const controller = new AbortController();
    const result = readSigningPassphrase(controller.signal, terminal, display);
    stream.write("partial");
    if (reason === "deadline") controller.abort();
    else if (reason === "interrupt") stream.write("\u0003");
    else stream.end();
    await expect(result).rejects.toThrow(reason === "deadline" ? "window is closed" : "Signing cancelled");
    for (const event of ["data", "end", "close", "error"]) expect(stream.listenerCount(event)).toBe(0);
    expect(stream.setRawMode.mock.calls).toEqual([[true], [false]]);
    if (reason === "end") expect(stream.readableEnded).toBe(true);
    else expect(stream.isPaused()).toBe(true);
  });
});
