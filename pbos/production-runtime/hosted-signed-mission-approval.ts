/**
 * Hosted mission authorization verification boundary.
 * A valid signature is necessary but never sufficient for execution:
 * canonical Genesis identity, durable state, fenced lease, and host attestation
 * must be verified separately. No signing key is generated or stored here.
 */
import { a1Mode, matchesA1Mode } from "./a1-rehearsals";
import { isPlaybookRehearsalAttemptId } from "../master-builder/playbook-remote-mission";
import { rehearsalBranch, rehearsalFixture } from "./rehearsal-destination";
import type { PlanReadyHandoff } from "./plan-ready-lease-handoff";
import { createHash, createPublicKey, verify } from "node:crypto";

export interface HostedMissionScope {
  readonly branch: string;
  readonly path: string;
  readonly contentSha256: string;
}

export function hostedMissionScopeDigest(scope: HostedMissionScope): string {
  return createHash("sha256").update(JSON.stringify([
    scope.branch, scope.path, scope.contentSha256
  ])).digest("hex");
}

export interface SignedHostedMissionApproval {
  readonly payload: {
    readonly schema: "pbos.hosted-mission-approval.v1";
    readonly missionId: string;
    readonly repository: string;
    readonly commit: string;
    readonly operatorId: string;
    readonly scopeDigest: string;
    readonly issuedAt: string;
    readonly expiresAt: string;
    readonly nonce: string;
  };
  readonly signatureBase64: string;
}
export interface HostedMissionLineage {
  readonly missionId: string;
  readonly repository: string;
  readonly commit: string;
  readonly operatorId: string;
  readonly scope: HostedMissionScope;
}
export function verifyHostedMissionApproval(
  approval: SignedHostedMissionApproval,
  expected: HostedMissionLineage,
  trustedEd25519PublicKeyPem: string,
  now = new Date()
): boolean {
  try {
    return verifyEnvelope(approval, expected, trustedEd25519PublicKeyPem, now, "pbos.hosted-mission-approval.v1",
      hostedMissionScopeDigest(expected.scope));
  } catch {
    return false;
  }
}

export interface PlanReadyRecoveryAuthorization {
  readonly pin: PlanReadyHandoff;
  readonly publicationBase: string;
  readonly approval: SignedPlanReadyApproval;
}
export interface SignedPlanReadyApproval {
  readonly payload: Omit<SignedHostedMissionApproval["payload"], "schema"> & {
    readonly schema: "pbos.hosted-plan-ready-recovery.v1";
  };
  readonly signatureBase64: string;
}

// The original nonce identifies the interrupted attempt; the recovery signature
// has its own nonce. Normal admission rejects this schema even with the same key.
export function planReadyRecoveryDigest(pin: PlanReadyHandoff, publicationBase: string): string {
  return createHash("sha256").update(JSON.stringify([
    "EXECUTION_PLAN_READY", pin.runId, pin.missionId, pin.repository, pin.commit, pin.scopeDigest,
    pin.nonce, pin.oldLeaseId, pin.stateGeneration, pin.lockGeneration, pin.stateSha256, publicationBase
  ])).digest("hex");
}

export function verifyPlanReadyRecoveryApproval(recovery: PlanReadyRecoveryAuthorization,
  expected: HostedMissionLineage, key: string, now = new Date()): boolean {
  const { approval, pin, publicationBase } = recovery;
  return pin.commit === expected.commit && pin.repository === expected.repository &&
    pin.missionId === expected.missionId && pin.scopeDigest === hostedMissionScopeDigest(expected.scope) &&
    /^[a-f0-9]{40}$/.test(publicationBase) && approval.payload.nonce !== pin.nonce &&
    verifyEnvelope(approval, expected, key, now, "pbos.hosted-plan-ready-recovery.v1", planReadyRecoveryDigest(pin, publicationBase));
}

export interface SignedTerminalSuccessorApproval {
  readonly payload: Omit<SignedHostedMissionApproval["payload"], "schema"> & {
    readonly schema: "pbos.hosted-terminal-successor.v1";
  };
  readonly signatureBase64: string;
}

export interface SignedForwardContinuationApproval {
  readonly payload: Omit<SignedHostedMissionApproval["payload"], "schema"> & {
    readonly schema: "pbos.hosted-forward-continuation.v1";
    // Earlier offline decision fixtures remain readable. Protected entry requires both.
    readonly a1BoundarySha256?: string;
    readonly a1ManifestSha256?: string;
  };
  readonly gateAComment?: number;
  readonly ownerComment?: number;
  readonly signatureBase64: string;
}

export function verifyForwardContinuationApproval(
  approval: SignedForwardContinuationApproval,
  expected: HostedMissionLineage,
  key: string,
  now: Date,
  reviewedDecisionDigest: string
): boolean {
  return verifyEnvelope(
    approval, expected, key, now,
    "pbos.hosted-forward-continuation.v1",
    reviewedDecisionDigest
  );
}

export interface SignedHostedRehearsalApproval {
  readonly payload: Omit<SignedHostedMissionApproval["payload"], "schema"> & {
    readonly schema: "pbos.hosted-disposable-rehearsal.v1";
    readonly a1ManifestSha256?: string;
  };
  readonly signatureBase64: string;
}

export function hostedRehearsalScopeDigest(scope: HostedMissionScope, namespace: string, writerBotId: number, ackDrill = false): string {
  const prefix = "mb03-rehearsal-";
  if (!namespace.startsWith(prefix)) throw Error("Invalid rehearsal publication namespace.");
  const branch = rehearsalBranch(namespace.slice(prefix.length), ackDrill);
  return createHash("sha256").update(JSON.stringify([
    "pbos-mb03-playbook-rehearsal", rehearsalFixture.repository, rehearsalFixture.repositoryId, namespace, writerBotId,
    hostedMissionScopeDigest(scope), rehearsalFixture.baseRef, rehearsalFixture.baseSha, branch
  ])).digest("hex");
}

export function verifyHostedRehearsalApproval(approval: SignedHostedRehearsalApproval, expected: HostedMissionLineage,
  namespace: string, writerBotId: number, key: string, now = new Date(), ackDrill = false): boolean {
  if (!approval?.payload || (approval.payload.a1ManifestSha256 !== undefined && !matchesA1Mode(approval.payload.nonce, ackDrill)) ||
      !isPlaybookRehearsalAttemptId(approval.payload.nonce) ||
      namespace !== `mb03-rehearsal-${approval.payload.nonce}`) return false;
  return verifyEnvelope(approval, expected, key, now, "pbos.hosted-disposable-rehearsal.v1",
    hostedRehearsalScopeDigest(expected.scope, namespace, writerBotId, ackDrill));
}

type HostedApproval = SignedForwardContinuationApproval | SignedHostedMissionApproval | SignedPlanReadyApproval | SignedTerminalSuccessorApproval | SignedHostedRehearsalApproval;

export function verifyTerminalSuccessorApproval(approval: SignedTerminalSuccessorApproval,
  expected: HostedMissionLineage, key: string, now: Date, reviewedDecisionDigest: string): boolean {
  return verifyEnvelope(approval, expected, key, now, "pbos.hosted-terminal-successor.v1", reviewedDecisionDigest);
}

export function hostedApprovalSigningBytes(p: HostedApproval["payload"]): Buffer {
  const fields = [p.schema, p.missionId, p.repository, p.commit,
    p.operatorId, p.scopeDigest, p.issuedAt, p.expiresAt, p.nonce];
  if (p.schema === "pbos.hosted-forward-continuation.v1" &&
      ("a1BoundarySha256" in p || "a1ManifestSha256" in p)) {
    const digest = /^(?!0{64})[a-f0-9]{64}$/;
    if (a1Mode(p.nonce) !== undefined ||
        typeof p.a1BoundarySha256 !== "string" || !digest.test(p.a1BoundarySha256) ||
        typeof p.a1ManifestSha256 !== "string" || !digest.test(p.a1ManifestSha256) ||
        p.a1BoundarySha256 === p.a1ManifestSha256) throw Error("Invalid A1 forward binding.");
    fields.push("pbos.mb03.a1.gate-boundary.v1", p.a1BoundarySha256,
      "pbos.mb03.a1.manifest.v1", p.a1ManifestSha256);
  } else if ("a1ManifestSha256" in p) {
    if (p.schema !== "pbos.hosted-disposable-rehearsal.v1" || !a1Mode(p.nonce) ||
        typeof p.a1ManifestSha256 !== "string" || !/^(?!0{64})[a-f0-9]{64}$/.test(p.a1ManifestSha256))
      throw Error("Invalid A1 rehearsal manifest binding.");
    fields.push("pbos.mb03.a1.manifest.v1", p.a1ManifestSha256);
  }
  return Buffer.from(JSON.stringify(fields), "utf8");
}

export function approvalWindowIsOpen(payload: { issuedAt: string; expiresAt: string }, now: Date): boolean {
    const issued = Date.parse(payload.issuedAt);
    const expires = Date.parse(payload.expiresAt);
    const current = now.getTime();
    return issued <= current && current < expires && expires - issued <= 15 * 60_000;
}

function verifyEnvelope(approval: HostedApproval, expected: HostedMissionLineage,
  trustedEd25519PublicKeyPem: string, now: Date, schema: typeof approval.payload.schema, digest: string): boolean {
  try {
    const p = approval.payload;
    if (p.schema !== schema ||
        !p.missionId || !p.repository || !p.operatorId ||
        !/^[a-f0-9]{40}$/i.test(p.commit) ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(p.nonce) ||
        p.missionId !== expected.missionId ||
        p.repository !== expected.repository ||
        p.commit !== expected.commit ||
        p.operatorId !== expected.operatorId ||
        !/^[a-f0-9]{64}$/.test(p.scopeDigest) ||
        p.scopeDigest !== digest) return false;
    if (!approvalWindowIsOpen(p, now)) return false;
    if (!/^[A-Za-z0-9+/]{86}==?$/.test(approval.signatureBase64)) return false;
    const key = createPublicKey(trustedEd25519PublicKeyPem);
    if (key.asymmetricKeyType !== "ed25519") return false;
    return verify(null, hostedApprovalSigningBytes(p), key,
      Buffer.from(approval.signatureBase64, "base64"));
  } catch {
    return false;
  }
}
