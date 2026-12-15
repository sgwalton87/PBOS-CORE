import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildProtectedRehearsalFile, previewProtectedRehearsalApproval } from "../mb03-mission-package";
import { signReviewedRehearsalApproval, validateRehearsalSigningPreview } from "../mb03-sign-rehearsal";

describe("MB-03 local rehearsal signer", () => {
  const keys = generateKeyPairSync("ed25519");
  const passphrase = "synthetic rehearsal key test";
  const privatePem = Buffer.from(keys.privateKey.export({ format: "pem", type: "pkcs8", cipher: "aes-256-cbc", passphrase }));
  const publicKeyPem = keys.publicKey.export({ format: "pem", type: "spki" }).toString();
  const bindings = { publicKeyPem, writerBotId: 365019426, storageId: "d4a53f92-b93d-49d9-85db-adfc9b0c5870" };
  const issuedAt = new Date("2026-12-04T00:00:00Z");
  const now = new Date("2026-12-04T00:01:00Z");
  const preview = previewProtectedRehearsalApproval("rehearsal-custodian", bindings, issuedAt);
  const before = readFileSync("pbos/production-runtime/tests/fixtures/mission-001-reviewed-input.md", "utf8");

  it.each([false, true])("produces an approval accepted by the packager (ack drill: %s)", ackDrill => {
    const mode = { ...bindings, ackDrill };
    const reviewed = JSON.parse(JSON.stringify(previewProtectedRehearsalApproval("rehearsal-custodian", mode, issuedAt)));
    const signed = signReviewedRehearsalApproval(reviewed, publicKeyPem, privatePem, passphrase, ackDrill, now);
    expect(signed.payload).toEqual(reviewed.payload);
    expect(buildProtectedRehearsalFile(signed, before, mode, now).approval).toEqual(signed);
    expect(() => buildProtectedRehearsalFile(signed, before, { ...mode, ackDrill: !ackDrill }, now))
      .toThrow("signature or lineage");
  });

  it("rejects modified previews and a mismatch between preview and requested rehearsal mode", () => {
    for (const changed of [
      { ...preview, signingBytesBase64: "altered" },
      { ...preview, publicationRepository: "sgwalton87/playbook-platform" },
      { ...preview, testPublicKeySha256: "0".repeat(64) },
      { ...preview, rehearsalExecutionAuthorized: true },
      { ...preview, payload: { ...preview.payload, nonce: "fe459ed7-a16f-408f-b870-64db012dd8f0" } },
      { ...preview, payload: { ...preview.payload, expiresAt: "2026-12-04T00:16:00.000Z" } }
    ]) {
      expect(() => validateRehearsalSigningPreview(changed, publicKeyPem, false, now)).toThrow("differs from the reviewed scope");
    }
    expect(() => validateRehearsalSigningPreview(preview, publicKeyPem, true, now)).toThrow("differs from the reviewed scope");
    for (const writerBotId of [6065703, 189184418]) {
      const wrongWriter = previewProtectedRehearsalApproval("rehearsal-custodian", { ...bindings, writerBotId }, issuedAt);
      expect(() => validateRehearsalSigningPreview(wrongWriter, publicKeyPem, false, now)).toThrow("fixture writer bot user ID");
    }
  });

  it("rejects an unopened or expired signing window before loading a private key", () => {
    for (const time of [new Date(issuedAt.getTime() - 1), new Date(preview.payload.expiresAt)]) {
      expect(() => signReviewedRehearsalApproval(preview, publicKeyPem, Buffer.alloc(0), "", false, time))
        .toThrow("Signing window is closed");
    }
  });

  it("requires the reviewed public key and a matching encrypted private key", () => {
    const other = generateKeyPairSync("ed25519");
    const otherPublic = other.publicKey.export({ format: "pem", type: "spki" }).toString();
    const otherPrivate = Buffer.from(other.privateKey.export({ format: "pem", type: "pkcs8", cipher: "aes-256-cbc", passphrase }));
    expect(() => signReviewedRehearsalApproval(preview, otherPublic, privatePem, passphrase, false, now))
      .toThrow("differs from the reviewed scope");
    expect(() => signReviewedRehearsalApproval(preview, publicKeyPem, otherPrivate, passphrase, false, now))
      .toThrow("failed verification against the reviewed public key");
    expect(() => signReviewedRehearsalApproval(preview, publicKeyPem, privatePem, "wrong passphrase", false, now)).toThrow();
  });

  it("accepts a matching PEM from an unlocked custody volume with an empty passphrase", () => {
    const volumePem = Buffer.from(keys.privateKey.export({ format: "pem", type: "pkcs8" }));
    try {
      const signed = signReviewedRehearsalApproval(preview, publicKeyPem, volumePem, "", false, now);
      expect(buildProtectedRehearsalFile(signed, before, bindings, now).approval).toEqual(signed);
    } finally { volumePem.fill(0); }
  });
});
