/**
 * MB03 hosted execution boundary for the existing ProductionMissionRunner.
 * Deliberately injects persistent storage, attestation, and fenced lease providers;
 * never falls back to local JSON or an in-memory lease in hosted execution.
 */
import { createHash, randomUUID } from "node:crypto";
import { ProductionMissionRunner, ProductionMissionRequest, ProductionMissionExecutor, ProductionMissionSequence } from "./production-mission-runner";
import { rehearsalRepository } from "./fenced-playbook-pr-executor";
import { isPlaybookRehearsalAttemptId, isPlaybookRehearsalScope,
  PLAYBOOK_REMOTE_REPOSITORY } from "../master-builder/playbook-remote-mission";
import { MissionQueueItem } from "./contracts";
import { HostedMissionScope, SignedHostedMissionApproval, SignedHostedRehearsalApproval,
  verifyHostedMissionApproval, verifyHostedRehearsalApproval } from "./hosted-signed-mission-approval";

export interface HostedExecutionLease {
  readonly resource: string;
  readonly ownerId: string;
  readonly fencingToken: bigint;
}
export interface HostedExecutionDependencies {
  readonly disposableNamespace: string;
  readonly trustedPublicKeyPem: string;
  readonly canonicalStateVerified: () => Promise<boolean>;
  readonly hostAttested: () => Promise<boolean>;
  readonly durableStateVerified?: () => Promise<boolean>;
  readonly acquireFencedLease: (resource: string, ownerId: string) => Promise<HostedExecutionLease | null>;
  readonly assertFencedLease: (lease: HostedExecutionLease) => Promise<boolean>;
  readonly releaseFencedLease: (lease: HostedExecutionLease) => Promise<void>;
  readonly renewFencedLease: (lease: HostedExecutionLease) => Promise<boolean>;
  readonly recordApprovalNonce: (nonce: string, missionId: string, repository: string, expiresAt: string) => Promise<boolean>;
}
type ExecutorFor = (mission: MissionQueueItem, lease: HostedExecutionLease,
  current: HostedExecutionDependencies["assertFencedLease"]) => ProductionMissionExecutor | undefined;
interface RehearsalPublication {
  readonly ackDrill?: boolean;
  verifyPublication(): Promise<void>;
  finish(sequence: ProductionMissionSequence, lease: HostedExecutionLease,
    current: HostedExecutionDependencies["assertFencedLease"]): Promise<void>;
}

export function rehearsalCheckpointMissionId(attemptId: string): string {
  if (!isPlaybookRehearsalAttemptId(attemptId)) throw Error("Invalid rehearsal checkpoint attempt.");
  return `MB03-MISSION-001:rehearsal:${attemptId}`;
}

export function runHostedApprovedMission(
  runner: ProductionMissionRunner,
  request: ProductionMissionRequest,
  approval: SignedHostedMissionApproval,
  dependencies: HostedExecutionDependencies,
  missionScope: HostedMissionScope,
  executorFor: ExecutorFor
): Promise<ProductionMissionSequence> {
  return runHostedAuthorizedMission(runner, request, approval, dependencies, executorFor, () =>
    verifyHostedMissionApproval(approval, {
      missionId: approval.payload.missionId, repository: request.repository,
      commit: request.commit, operatorId: request.actorId, scope: missionScope
    }, dependencies.trustedPublicKeyPem));
}

export function runHostedApprovedRehearsal(
  runner: ProductionMissionRunner, request: ProductionMissionRequest, approval: SignedHostedRehearsalApproval,
  dependencies: HostedExecutionDependencies, scope: HostedMissionScope, writerBotId: number,
  executorFor: ExecutorFor, publication: RehearsalPublication
) {
  const authorized = () => {
    const { missionId, nonce } = approval.payload;
    return isPlaybookRehearsalScope({ repository: request.repository, missionId, attemptId: nonce,
      stateNamespace: dependencies.disposableNamespace }) &&
      Number.isSafeInteger(writerBotId) && writerBotId > 0 &&
      verifyHostedRehearsalApproval(approval, {
        missionId, repository: request.repository, commit: request.commit, operatorId: request.actorId, scope
      }, dependencies.disposableNamespace, writerBotId, dependencies.trustedPublicKeyPem, new Date(), publication.ackDrill);
  };
  return runHostedAuthorizedMission(runner, request, approval, dependencies, executorFor, authorized, {
    verifyPublication: publication.verifyPublication,
    async finish(sequence, lease, current) {
      const currentRehearsal = async (candidate: HostedExecutionLease) => authorized() && await current(candidate);
      if (!await currentRehearsal(lease)) throw new Error("Disposable rehearsal authority expired or fence was lost.");
      await publication.finish(sequence, lease, currentRehearsal);
    }
  });
}

async function runHostedAuthorizedMission(
  runner: ProductionMissionRunner, request: ProductionMissionRequest,
  approval: SignedHostedMissionApproval | SignedHostedRehearsalApproval, dependencies: HostedExecutionDependencies,
  executorFor: ExecutorFor, authorized: () => boolean,
  rehearsal?: RehearsalPublication
): Promise<ProductionMissionSequence> {
  if (request.disposableAttempt || request.triggerSource === "CONTINUATION" ||
      request.autonomousContinuation !== false || request.maximumMissions !== 1 ||
      request.approvedMissionIds?.length !== 1 ||
      request.approvedMissionIds[0] !== approval.payload.missionId) {
    throw new Error("Hosted admission requires one explicitly approved mission and no autonomous continuation.");
  }
  if (!authorized()) throw new Error("Hosted mission signature or lineage invalid.");
  if (!(await dependencies.canonicalStateVerified())) throw new Error("Canonical Genesis state is not verified.");
  if (!(await dependencies.hostAttested())) throw new Error("Hosted execution identity is not attested.");
  if (dependencies.durableStateVerified && !(await dependencies.durableStateVerified())) {
    throw new Error("Durable disposable Genesis state binding is not verified.");
  }
  const attempt = {
    missionId: approval.payload.missionId,
    namespace: dependencies.disposableNamespace,
    attemptId: approval.payload.nonce,
    approvalDigest: createHash("sha256").update(approval.signatureBase64).digest("hex"),
    scopeDigest: approval.payload.scopeDigest,
  };
  runner.assertHostedDisposableAdmission(request, attempt);
  if (rehearsal) await rehearsal.verifyPublication();
  const checkpointMissionId = rehearsal ? rehearsalCheckpointMissionId(attempt.attemptId) : attempt.missionId;
  const resource = `pbos:mission:${request.repository}:${checkpointMissionId}`;
  return withHostedFence(resource, dependencies, async (lease, assertCurrent) => {
    if (!(await assertCurrent(lease))) throw new Error("Fenced lease ownership lost.");
    if (!authorized()) throw new Error("Hosted mission signature or lineage expired before admission.");
    runner.assertHostedDisposableAdmission(request, attempt);
    // Nonce persistence MUST be atomic/unique on the durable host. A false result
    // means replay or storage failure. No mission starts before this succeeds.
    if (!(await dependencies.recordApprovalNonce(approval.payload.nonce, approval.payload.missionId, approval.payload.repository, approval.payload.expiresAt))) {
      throw new Error("Mission approval nonce already consumed or cannot be persisted.");
    }
    const sequence = await runner.run({ ...request, disposableAttempt: attempt }, mission => {
      const executor = executorFor(mission, lease, assertCurrent);
      if (!executor || mission.missionId !== approval.payload.missionId) return undefined;
      return async context => {
        if (!(await assertCurrent(lease))) throw new Error("Fenced lease ownership lost before mission execution.");
        const result = await executor(context);
        if (!(await assertCurrent(lease))) throw new Error("Fenced lease ownership lost during mission execution.");
        return result;
      };
    });
    if (rehearsal) await rehearsal.finish(sequence, lease, assertCurrent);
    return sequence;
  });
}

export async function withHostedFence<T>(resource: string, dependencies: HostedExecutionDependencies,
  work: (lease: HostedExecutionLease, assertCurrent: HostedExecutionDependencies["assertFencedLease"]) => Promise<T>): Promise<T> {
  return withOwnedFence(resource, randomUUID(), dependencies, work);
}

type LeaseStore = Pick<HostedExecutionDependencies,
  "acquireFencedLease" | "assertFencedLease" | "releaseFencedLease" | "renewFencedLease">;
type CurrentLease = HostedExecutionDependencies["assertFencedLease"];
export interface RehearsalWorkerFence {
  readonly workerLease: HostedExecutionLease;
  readonly publisherLeases: LeaseStore;
}

/** The rehearsal host supplies its isolated store and the active worker heartbeat.
 * Acquire a distinct durable row for the disposable repository under that same worker owner. */
export async function withRehearsalPublisherFence<T>(
  source: RehearsalWorkerFence, attemptId: string, current: CurrentLease,
  work: (lease: HostedExecutionLease, assertCurrent: CurrentLease) => Promise<T>
): Promise<T> {
  const worker = source.workerLease;
  if (worker.resource !== `pbos:mission:${PLAYBOOK_REMOTE_REPOSITORY}:${rehearsalCheckpointMissionId(attemptId)}` ||
      worker.fencingToken < 1n || !await current(worker) || !await source.publisherLeases.assertFencedLease(worker)) throw Error("Disposable worker lease lost or out of scope.");
  return withOwnedFence(`pbos:mission:${rehearsalRepository}:MB03-MISSION-001`, worker.ownerId,
    source.publisherLeases, (destination, currentDestination) =>
      work(destination, async candidate => await current(worker) && await currentDestination(candidate)));
}

async function withOwnedFence<T>(resource: string, owner: string, dependencies: LeaseStore,
  work: (lease: HostedExecutionLease, assertCurrent: CurrentLease) => Promise<T>): Promise<T> {
  const lease = await dependencies.acquireFencedLease(resource, owner);
  if (!lease || lease.resource !== resource || lease.ownerId !== owner || lease.fencingToken < 1n) {
    throw new Error("Durable fenced execution lease unavailable.");
  }
  let leaseLost = false;
  let renewing = false;
  const heartbeat = setInterval(async () => {
    if (renewing || leaseLost) return;
    renewing = true;
    try { if (!(await dependencies.renewFencedLease(lease))) leaseLost = true; }
    catch { leaseLost = true; }
    finally { renewing = false; }
  }, 10_000);
  let failure: Error | undefined;
  try {
    return await work(lease, async candidate => candidate === lease && !leaseLost &&
      await dependencies.assertFencedLease(lease) && !leaseLost);
  } catch (error) {
    failure = error instanceof Error ? error : new Error("Hosted mission failed.");
    throw error;
  } finally {
    clearInterval(heartbeat);
    try {
      await dependencies.releaseFencedLease(lease);
    } catch (releaseError) {
      if (!failure) throw releaseError;
      throw new Error(failure.message + " Fenced lease release also failed; reconcile the existing attempt.", { cause: failure });
    }
  }
}
