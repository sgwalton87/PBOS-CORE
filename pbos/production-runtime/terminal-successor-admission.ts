import historical from "../../infra/mb03/mission-001-terminal-review.json";
import { interruptedPlan } from "./hosted-plan-ready-inspection";
import reviewed from "../../infra/mb03/mission-001-continuation-review.json";
import { evidenceDigest, evidenceJson } from "../master-builder/remote-attestation";
import type { GcsRemoteDispatchJournal } from "../master-builder/remote-dispatch-journal";
import { verifyTerminalSuccessorApproval, type SignedTerminalSuccessorApproval } from "./hosted-signed-mission-approval";

export const policyDigest = "a237997d338592f635826878c3b9b7763adbaf90ca68429175e3a89f92e56ec4";
const { decision } = reviewed;
export const successorLineage = {
  missionId: decision.missionId, repository: decision.repository, commit: decision.originalSource,
  operatorId: "viveca-walton",
  scope: { branch: decision.branch, path: decision.path, contentSha256: decision.contentSha256 }
};

export function isNewTerminalExecution(name: string) {
  return /^pbos-mb03-playbook-codex-[a-z0-9]+$/.test(name) &&
    name !== reviewed.decision.terminalExecution && name !== historical.decision.terminalExecution;
}

export function isFreshTerminalNonce(nonce: string) {
  return nonce !== interruptedPlan.nonce && nonce !== decision.predecessorNonce;
}

interface SuccessorSubmission {
  readonly generation: string;
  readonly decisionSha256: string;
  readonly nonce: string;
  readonly decision: typeof reviewed.decision;
}

/** inspect must perform the authenticated terminal_successor inspection
 * on each invocation. The protected caller supplies the registered key and independent owner confirmation.
 * The submitOnce transport must have retransmission disabled.
 */
export async function submitReviewedMission001Successor<T>(input: {
  inspect: () => Promise<typeof reviewed>;
  approval: SignedTerminalSuccessorApproval;
  registeredPublicKey: string;
  ownerConfirmedNonce: string;
  journal: Pick<GcsRemoteDispatchJournal, "claimMission001Continuation">;
  submitOnce: (submission: SuccessorSubmission, signal: AbortSignal) => Promise<T>;
  signal: AbortSignal;
}, clock: () => Date = () => new Date()): Promise<T> {
  async function inspectCurrent() {
    const packet = await input.inspect();
    if (packet.executionAuthorized !== false || packet.status !== "READY_FOR_POLICY_REVIEW" ||
      packet.decisionSha256 !== policyDigest || evidenceDigest(evidenceJson(packet.decision)) !== policyDigest ||
      evidenceDigest(evidenceJson(decision)) !== policyDigest) throw Error("SUCCESSOR_PACKET_CHANGED");
  }
  await inspectCurrent();

  const { approval, registeredPublicKey, ownerConfirmedNonce } = input;
  const nonce = approval.payload.nonce;
  function verifyAuthority() {
    input.signal.throwIfAborted();
    if (!isFreshTerminalNonce(nonce) || ownerConfirmedNonce !== nonce || !verifyTerminalSuccessorApproval(approval, successorLineage,
      registeredPublicKey, clock(), policyDigest)) throw Error("SUCCESSOR_AUTHORITY_REJECTED");
  }
  verifyAuthority();
  const generation = await input.journal.claimMission001Continuation({
    decisionSha256: policyDigest, nonce, originalGeneration: decision.reservationGeneration, parentGeneration: decision.predecessorGeneration
  }, input.signal);
  // An expired or interrupted handoff leaves the claim in place, even if it never reached a worker.
  verifyAuthority();
  await inspectCurrent();
  verifyAuthority();
  return input.submitOnce({ generation, decisionSha256: policyDigest, nonce, decision: structuredClone(decision) }, input.signal);
}
