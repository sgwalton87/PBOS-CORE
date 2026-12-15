import { createPrivateKey, randomUUID, sign } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readFileSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { StringDecoder } from "node:string_decoder";
import { stdin as input, stderr as output } from "node:process";
import {
  approvalWindowIsOpen, hostedApprovalSigningBytes, hostedMissionScopeDigest, planReadyRecoveryDigest, verifyHostedMissionApproval, verifyPlanReadyRecoveryApproval,
  verifyTerminalSuccessorApproval, type SignedTerminalSuccessorApproval, type SignedPlanReadyApproval,
  type SignedHostedMissionApproval, type HostedMissionLineage
} from "../production-runtime/hosted-signed-mission-approval";

import { interruptedPlan } from "../production-runtime/hosted-plan-ready-inspection";

import reviewed from "../../infra/mb03/mission-001-continuation-review.json";
import { policyDigest, successorLineage } from "../production-runtime/terminal-successor-admission";
import { ed25519PublicPemFingerprint, evidenceDigest, evidenceJson } from "../master-builder/remote-attestation";

export const MB03_PLAYBOOK_SOURCE_SHA = "b2c2259d67f30ca068f32cd1889542991f294e42";
export const MB03_PLAYBOOK_REPOSITORY = "sgwalton87/playbook-platform";
export const MB03_MISSION_SCOPES = {
  "MB03-MISSION-001": { branch: "pbos/mission-MB03-MISSION-001", path: "docs/pbos-missions/MB03-MISSION-001.md", contentSha256: "bc314aa604692bd5545efe8346b1ad41cbddd97c6aa75a9beae75c98e8b6665f" },
  "MB03-MISSION-002": { branch: "pbos/mission-MB03-MISSION-002", path: "docs/pbos-missions/MB03-MISSION-002.md", contentSha256: "a589864a241ac2d8d35416c317369d2ac350a4f1c254a6d1da0f1af575a2379b" }
} as const;
const SOURCE = MB03_PLAYBOOK_SOURCE_SHA;
const REPOSITORY = MB03_PLAYBOOK_REPOSITORY;
const MISSIONS = MB03_MISSION_SCOPES;

export function makeUnsignedMissionPayload(missionId: keyof typeof MISSIONS, operatorId: string, now = new Date(), nonce = randomUUID()) {
  const scope = MISSIONS[missionId];
  const issuedAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + 15 * 60_000).toISOString();
  return { schema: "pbos.hosted-mission-approval.v1" as const, missionId, repository: REPOSITORY,
    commit: SOURCE, operatorId, scopeDigest: hostedMissionScopeDigest(scope), issuedAt, expiresAt, nonce };
}

export const recoveryPublicationBase = "c556c418ec453a866cbec266922f394edeab6fb6";
export const recoveryKeyFingerprint = "44f5ac7bb1e41e9f979ca0733a3eae1b73bf4745151f1071c7dfda630da0e99a";
export const recoveryLineage = Object.freeze({
  missionId: interruptedPlan.missionId, repository: REPOSITORY, commit: SOURCE,
  operatorId: "viveca-walton", scope: MISSIONS["MB03-MISSION-001"]
});

export function recoveryPreview() {
  if (interruptedPlan.commit !== SOURCE || interruptedPlan.repository !== REPOSITORY ||
      hostedMissionScopeDigest(recoveryLineage.scope) !== interruptedPlan.scopeDigest) throw Error("RECOVERY_SCOPE_PIN");
  return { schema: "pbos.hosted-plan-ready-recovery.v1" as const, lineage: recoveryLineage,
    pin: interruptedPlan, publicationBase: recoveryPublicationBase, operatorPublicKeySha256: recoveryKeyFingerprint,
    scopeDigest: planReadyRecoveryDigest(interruptedPlan, recoveryPublicationBase) };
}

export function terminalSuccessorPreview() {
  if (reviewed.executionAuthorized !== false || reviewed.decisionSha256 !== policyDigest ||
      evidenceDigest(evidenceJson(reviewed.decision)) !== policyDigest) throw Error("SUCCESSOR_PACKET_CHANGED");
  return { schema: "pbos.hosted-terminal-successor.v1" as const, lineage: successorLineage,
    decision: reviewed.decision, scopeDigest: policyDigest, operatorPublicKeySha256: recoveryKeyFingerprint };
}

export function makeSuccessorPayload(now = new Date(), nonce = randomUUID()): SignedTerminalSuccessorApproval["payload"] {
  const preview = terminalSuccessorPreview();
  return { ...makeUnsignedMissionPayload("MB03-MISSION-001", successorLineage.operatorId, now, nonce),
    schema: preview.schema, scopeDigest: preview.scopeDigest };
}

export function signSuccessorPayload(payload: SignedTerminalSuccessorApproval["payload"], privatePem: Buffer,
    passphrase: string, publicPem: string, now = new Date()): SignedTerminalSuccessorApproval {
  requireOpenWindow(payload, now);
  const key = createPrivateKey({ key: privatePem, format: "pem", passphrase });
  if (key.asymmetricKeyType !== "ed25519") throw Error("SUCCESSOR_SIGNER_KEY_TYPE");
  const approval = { payload, signatureBase64: sign(null, hostedApprovalSigningBytes(payload), key).toString("base64") };
  if (!verifyTerminalSuccessorApproval(approval, successorLineage, publicPem, now, policyDigest))
    throw Error("SUCCESSOR_SIGNATURE_INVALID");
  return approval;
}

export function readProtected(path: string, max = 64 * 1024): Buffer {
  const full = resolve(path);
  if (realpathSync(full) !== full) throw Error("Signing file path contains an alias.");
  const fd = openSync(full, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const meta = fstatSync(fd);
    if (!meta.isFile() || meta.size < 1 || meta.size > max || (meta.mode & 0o077) !== 0 ||
        meta.uid !== process.getuid?.()) throw Error("Signing file ownership, permissions or size failed verification.");
    return readFileSync(fd);
  } finally { closeSync(fd); }
}

export function makeRecoveryPayload(now = new Date(), nonce = randomUUID()): SignedPlanReadyApproval["payload"] {
  const preview = recoveryPreview();
  return { ...makeUnsignedMissionPayload("MB03-MISSION-001", recoveryLineage.operatorId, now, nonce),
    schema: preview.schema, scopeDigest: preview.scopeDigest };
}

export function signRecoveryPayload(payload: SignedPlanReadyApproval["payload"], privatePem: Buffer,
    passphrase: string, publicPem: string, now = new Date()) {
  requireOpenWindow(payload, now);
  const privateKey = createPrivateKey({ key: privatePem, format: "pem", passphrase });
  if (privateKey.asymmetricKeyType !== "ed25519") throw Error("Recovery requires an Ed25519 key.");
  const approval = { payload, signatureBase64: sign(null, hostedApprovalSigningBytes(payload), privateKey).toString("base64") };
  const recovery = { pin: interruptedPlan, publicationBase: recoveryPublicationBase, approval };
  if (!verifyPlanReadyRecoveryApproval(recovery, recoveryLineage, publicPem, now)) throw Error("RECOVERY_SIGNATURE_INVALID");
  return recovery;
}

export function signMissionPayload(payload: ReturnType<typeof makeUnsignedMissionPayload>, privatePem: Buffer, passphrase: string, publicPem: string, now = new Date()): SignedHostedMissionApproval {
  requireOpenWindow(payload, now);
  const privateKey = createPrivateKey({ key: privatePem, format: "pem", passphrase });
  if (privateKey.asymmetricKeyType !== "ed25519") throw new Error("The custodian key must be Ed25519.");
  const envelope: SignedHostedMissionApproval = { payload, signatureBase64: sign(null, hostedApprovalSigningBytes(payload), privateKey).toString("base64") };
  const expected: HostedMissionLineage = { missionId: payload.missionId, repository: REPOSITORY, commit: SOURCE, operatorId: payload.operatorId,
    scope: MISSIONS[payload.missionId as keyof typeof MISSIONS] };
  if (!verifyHostedMissionApproval(envelope, expected, publicPem, now)) throw new Error("Generated signature failed independent verification.");
  return envelope;
}

function requireOpenWindow(payload: { issuedAt: string; expiresAt: string }, now = new Date()): void {
  if (!approvalWindowIsOpen(payload, now)) throw Error("Signing window is closed.");
}

export async function readSigningPassphrase(signal: AbortSignal, terminal: NodeJS.ReadStream = input,
    display: Pick<NodeJS.WriteStream, "write"> = output): Promise<string> {
  if (signal.aborted) throw Error("Signing window is closed.");
  const raw = terminal.isRaw;
  const paused = terminal.isPaused();
  const decoder = new StringDecoder("utf8");
  const chars: string[] = [];
  terminal.setRawMode(true);
  try {
    return await new Promise<string>((resolve, reject) => {
      const abort = () => finish(Error("Signing window is closed."));
      const cancel = () => finish(Error("Signing cancelled."));
      function finish(error?: Error) {
        terminal.off("data", onData).off("end", cancel).off("close", cancel).off("error", cancel);
        signal.removeEventListener("abort", abort);
        if (error) reject(error);
        else resolve(chars.join(""));
      }
      function onData(chunk: string | Buffer) {
        for (const character of typeof chunk === "string" ? chunk : decoder.write(chunk)) {
          if (character === "\r" || character === "\n") return finish();
          if (character === "\u0003" || character === "\u0004") return cancel();
          if (character === "\u007f" || character === "\b") chars.pop();
          else chars.push(character);
        }
      }
      terminal.on("data", onData).once("end", cancel).once("close", cancel).once("error", cancel);
      signal.addEventListener("abort", abort, { once: true });
      display.write("Private-key passphrase (hidden): ");
      terminal.resume();
    });
  } finally {
    terminal.setRawMode(raw);
    if (paused) terminal.pause();
    chars.length = 0;
    display.write("\n");
  }
}

export function assertRegisteredStagingKey(publicPem: string): void {
  if (ed25519PublicPemFingerprint(publicPem) !== recoveryKeyFingerprint)
    throw Error("RECOVERY_PUBLIC_KEY_PIN");
}

export async function confirmSigningPhrase(phrase: string, successor: boolean, ask: (prompt: string) => Promise<string>): Promise<void> {
  const answer = await ask(`Type ${phrase} to continue: `);
  if (answer === phrase) return;
  if (successor && answer !== "" && answer.toUpperCase() !== "CANCEL") {
    const correction = await ask(`Phrase did not match. Paste the exact line below once, or press Return to cancel.\n${phrase}\n> `);
    if (correction === phrase) return;
  }
  throw Error("Signing cancelled.");
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === "--preview-plan-ready") {
    console.log(JSON.stringify(recoveryPreview(), null, 2));
    return;
  }
  if (args.length === 1 && args[0] === "--preview-terminal-successor") {
    console.log(JSON.stringify(terminalSuccessorPreview(), null, 2));
    return;
  }
  const successor = args[0] === "--sign-terminal-successor";
  const recovery = args[0] === "--recover-plan-ready";
  if (recovery || successor) args.shift();
  const [missionId, operatorId, privatePath, publicPath] = args;
  if (args.length !== 4 || !Object.hasOwn(MISSIONS, missionId) || !operatorId || !privatePath || !publicPath)
    throw Error("Expected a supported mission, operator ID, private-key path and public-key path.");
  if (operatorId !== recoveryLineage.operatorId || ((recovery || successor) && missionId !== recoveryLineage.missionId)) throw Error("RECOVERY_OPERATOR_OR_MISSION");
  if (!input.isTTY || !output.isTTY) throw Error("Signing requires the custodian's interactive terminal.");
  const publicPem = readProtected(publicPath).toString("utf8");
  assertRegisteredStagingKey(publicPem);
  const id = missionId as keyof typeof MISSIONS;
  const payload = successor ? makeSuccessorPayload() : recovery ? makeRecoveryPayload() : makeUnsignedMissionPayload(id, operatorId);
  console.error(JSON.stringify({ reviewRequired: true, ...MISSIONS[id], ...(successor ? terminalSuccessorPreview() : recovery ? recoveryPreview() : {}), ...payload }, null, 2));
  const phrase = successor ? `SUCCESSOR ${interruptedPlan.runId} ${missionId}` : recovery ? `RECOVER ${interruptedPlan.runId} ${missionId}` : `SIGN ${missionId}`;
  const rl = createInterface({ input, output });
  const signal = AbortSignal.timeout(Math.max(0, Date.parse(payload.expiresAt) - Date.now()));
  try {
    await confirmSigningPhrase(phrase, successor, prompt => rl.question(prompt, { signal }));
  } finally { rl.close(); }
  const passphrase = await readSigningPassphrase(signal);
  requireOpenWindow(payload);
  const privatePem = readProtected(privatePath);
  try {
    const signed = payload.schema === "pbos.hosted-terminal-successor.v1"
      ? signSuccessorPayload(payload, privatePem, passphrase, publicPem)
      : payload.schema === "pbos.hosted-plan-ready-recovery.v1"
      ? signRecoveryPayload(payload, privatePem, passphrase, publicPem)
      : signMissionPayload(payload, privatePem, passphrase, publicPem);
    requireOpenWindow(payload);
    console.log(JSON.stringify(signed));
  } finally { privatePem.fill(0); }
}

if (require.main === module) main().catch(error => { console.error(error instanceof Error ? error.message : "Signing failed."); process.exitCode = 1; });
