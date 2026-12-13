import { createPrivateKey, sign } from "node:crypto";
import { realpathSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { stdin as input, stderr as output } from "node:process";
import { createInterface } from "node:readline/promises";
import { isDeepStrictEqual } from "node:util";
import { approvalWindowIsOpen, hostedApprovalSigningBytes, verifyHostedRehearsalApproval,
  type SignedHostedRehearsalApproval } from "../production-runtime/hosted-signed-mission-approval";
import { previewProtectedRehearsalApproval } from "./mb03-mission-package";
import { confirmSigningPhrase, readProtected, readSigningPassphrase } from "./mb03-sign-mission";

// Dedicated fixture writer bot user ID recorded in the reviewed App setup.
// https://github.com/sgwalton87/PBOS-CORE/issues/95#issuecomment-7426735129
const WRITER_BOT_ID = 365019426;

export function validateRehearsalSigningPreview(reviewed: unknown, publicKeyPem: string, ackDrill: boolean, now = new Date(), a1ManifestSha256?: string) {
  if (!reviewed || typeof reviewed !== "object") throw Error("Invalid rehearsal approval preview.");
  const { payload, writerBotId } = reviewed as {
    payload?: Partial<SignedHostedRehearsalApproval["payload"]>;
    writerBotId?: unknown;
  };
  if (typeof payload?.issuedAt !== "string" || typeof payload.nonce !== "string" || typeof payload.operatorId !== "string") {
    throw Error("Invalid rehearsal approval preview.");
  }
  if (writerBotId !== WRITER_BOT_ID) throw Error("Expected the reviewed fixture writer bot user ID.");
  const issuedAt = new Date(payload.issuedAt);
  if (!Number.isFinite(issuedAt.getTime())) throw Error("Invalid rehearsal approval preview issuance time.");
  const expected = previewProtectedRehearsalApproval(payload.operatorId, {
    storageId: payload.nonce, writerBotId: WRITER_BOT_ID, publicKeyPem, ackDrill, a1ManifestSha256
  }, issuedAt);
  if (!isDeepStrictEqual(reviewed, expected)) throw Error("Rehearsal approval preview differs from the reviewed scope, mode, or public key.");
  if (!approvalWindowIsOpen(expected.payload, now)) throw Error("Signing window is closed.");
  return expected;
}

export function signReviewedRehearsalApproval(reviewed: unknown, publicKeyPem: string, privatePem: Buffer,
    passphrase: string, ackDrill: boolean, now = new Date(), a1ManifestSha256?: string): SignedHostedRehearsalApproval {
  const { payload, scope, stateNamespace } = validateRehearsalSigningPreview(reviewed, publicKeyPem, ackDrill, now, a1ManifestSha256);
  const privateKey = createPrivateKey({ key: privatePem, format: "pem", passphrase });
  if (privateKey.asymmetricKeyType !== "ed25519") throw Error("The rehearsal custodian key must be Ed25519.");
  const envelope = { payload, signatureBase64: sign(null, hostedApprovalSigningBytes(payload), privateKey).toString("base64") };
  const { missionId, repository, commit, operatorId } = payload;
  if (!verifyHostedRehearsalApproval(envelope, { missionId, repository, commit, operatorId, scope },
    stateNamespace, WRITER_BOT_ID, publicKeyPem, now, ackDrill)) {
    throw Error("Rehearsal signature failed verification against the reviewed public key.");
  }
  return envelope;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const ackDrill = args.at(-1) === "--ack-drill";
  if (ackDrill) args.pop();
  let manifestBytes: Buffer | undefined;
  if (args.length === 6 && args[4] === "--a1-manifest" && ackDrill) {
    manifestBytes = readProtected(args[5],262144);
    args.splice(4);
  }
  const [previewPath, publicPath, privatePath, outputPath] = args;
  if (args.length !== 4 || !previewPath || !publicPath || !privatePath || !outputPath) {
    throw Error("Usage: mb03-sign-rehearsal <reviewed-preview.json> <public.pem> <private.pem> <new-output.json> [--a1-manifest <protected-admission-manifest.json>] [--ack-drill]");
  }
  if (!input.isTTY || !output.isTTY) throw Error("Signing requires the custodian's interactive terminal.");
  const publicKeyPem = readProtected(publicPath).toString("utf8");
  const previewJson = readProtected(previewPath).toString("utf8");
  let reviewed: unknown;
  try {
    reviewed = JSON.parse(previewJson);
  } catch {
    throw Error("Invalid rehearsal approval preview JSON.");
  }
  // The private-key machine parses local files only. Preview preparation and final admission
  // independently validate the actual GitHub decision outside this process.
  const a1 = manifestBytes && (require("../../scripts/mb03_review/a1/issuer") as
    typeof import("../../scripts/mb03_review/a1/issuer")).readCustodyManifest(manifestBytes,publicKeyPem);
  const a1ManifestSha256 = a1?.cfg.manifest;
  const preview = validateRehearsalSigningPreview(reviewed, publicKeyPem, ackDrill, new Date(), a1ManifestSha256);
  if (a1 && Date.parse(preview.payload.issuedAt) !== a1.cfg.validFrom) throw Error("A1 signing window mismatch.");
  const deadline = Math.min(Date.parse(preview.payload.expiresAt), a1?.cfg.expires ?? Infinity);
  const destination = resolve(outputPath);
  const directory = dirname(destination);
  if (realpathSync(directory) !== directory) throw Error("Rehearsal approval output directory must be canonical.");
  if (manifestBytes) console.error(JSON.stringify(JSON.parse(manifestBytes.toString("utf8")), null, 2));
  console.error(JSON.stringify(preview, null, 2));
  const phrase = `SIGN REHEARSAL ${preview.payload.nonce} ${ackDrill ? "ACK-DRILL" : "FULL-CHAIN"}`;
  const terminal = createInterface({ input, output });
  const signal = AbortSignal.timeout(Math.max(0, deadline - Date.now()));
  try {
    await confirmSigningPhrase(phrase, false, prompt => terminal.question(prompt, { signal }));
  } finally { terminal.close(); }
  const passphrase = await readSigningPassphrase(signal);
  if (Date.now() >= deadline || !approvalWindowIsOpen(preview.payload, new Date())) throw Error("Signing window is closed.");
  const privatePem = readProtected(privatePath);
  try {
    const approval = signReviewedRehearsalApproval(reviewed, publicKeyPem, privatePem, passphrase, ackDrill, new Date(), a1ManifestSha256);
    if (Date.now() >= deadline || !approvalWindowIsOpen(approval.payload, new Date())) throw Error("Signing window is closed.");
    writeFileSync(destination, JSON.stringify(approval) + "\n", { encoding: "utf8", mode: 0o600, flag: "wx" });
  } finally { privatePem.fill(0); }
}

if (require.main === module) main().catch(error => {
  console.error(error instanceof Error ? error.message : "Rehearsal signing failed.");
  process.exitCode = 1;
});
