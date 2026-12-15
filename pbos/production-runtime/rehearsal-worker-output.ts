import routes from "../genesis-state/mb03-storage-routes.json";
import reviewed from "../../infra/mb03/mission-001-continuation-review.json";
import { evidenceDigest, evidenceJson, evidenceSha256 } from "../master-builder/remote-attestation";
import { verifyProvision, verifyRemoteDisposal, verifyRemoteReturn } from "../master-builder/trusted-remote-worker";
import type { RemoteWorkerBinding, RemoteWorkerTrust } from "../master-builder/trusted-remote-worker";
import { isPlaybookRehearsalScope, playbookRemotePath } from "../master-builder/playbook-remote-mission";

/** The host supplies the admitted binding and trust separately from the two stored byte streams. */
export interface RehearsalPublicationContext {
  execution: string;
  executionStartedAt: number;
  executionAttemptNonce: string;
  writerBotId: number;
  ackDrill?: boolean;
  checkpointSha256: string;
  binding: RemoteWorkerBinding;
  trust: Pick<RemoteWorkerTrust, "authorityId" | "providerId" | "publicKey" | "isolationProfile">;
}

export function verifyRehearsalWorkerOutput(context: RehearsalPublicationContext, checkpointBytes: Buffer, archiveBytes: Buffer) {
  if (checkpointBytes.length > 1024 * 1024 || archiveBytes.length > 8 * 1024 * 1024 ||
      evidenceDigest(checkpointBytes) !== context.checkpointSha256) throw Error("Disposable checkpoint digest mismatch");
  const output = JSON.parse(checkpointBytes.toString("utf8"));
  const workerEvidenceSha256 = evidenceDigest(archiveBytes);
  if (output.schema !== "pbos.mb03.hosted-remote-output.v1" || output.remoteEvidenceDigest !== workerEvidenceSha256)
    throw Error("Disposable checkpoint does not reference this worker archive");
  const archive = JSON.parse(archiveBytes.toString("utf8"));
  // Older receipts use the two-field archive. A retained worker envelope
  // must bind to the actual publication execution, even during reconciliation.
  if (archive.schema !== undefined || archive.execution !== undefined || archive.job !== undefined) {
    if (archive.schema !== "mb03.retained.v1" || archive.job !== "pbos-mb03-playbook-rehearsal" ||
        archive.execution !== context.execution.split("/").at(-1) ||
        archive.evidencePrefix !== "rehearsals/" + context.executionAttemptNonce + "/evidence" ||
        archive.bucket !== routes.rehearsalBucket ||
        !Number.isSafeInteger(archive.preparedAt) || archive.preparedAt < context.executionStartedAt ||
        archive.preparedAt > Date.now() ||
        Date.parse(archive.retainUntil) !== archive.preparedAt + 900_000 + 90 * 86_400_000)
      throw Error("Disposable archive execution binding mismatch");
  }
  const evidence = archive.value;
  const { binding, trust } = context;
  const mission = binding.mission;
  if (mission.sourceSha !== reviewed.decision.originalSource) throw Error("Disposable worker source revision mismatch");
  if (!isPlaybookRehearsalScope(mission) || mission.attemptId !== context.executionAttemptNonce)
    throw Error("Disposable worker attempt or state namespace mismatch");
  const path = playbookRemotePath("MB03-MISSION-001");
  const now = Date.now();
  if (evidence.schema !== "pbos.mb03.hosted-remote-worker.v1" || evidenceJson(evidence.binding) !== evidenceJson(binding) ||
      binding.authorityId !== trust.authorityId || !evidenceSha256(binding.approvalDigest) ||
      mission.environment !== "DISPOSABLE" ||
      evidenceJson(mission.allowedPaths) !== evidenceJson([path]) || output.missionId !== mission.missionId ||
      output.repository !== mission.repository || output.revision !== mission.sourceSha || output.path !== path ||
      !(Date.parse(archive.retainUntil) > now)) throw Error("Disposable worker binding or retention mismatch");

  const content = "# Disposable MB-03 worker edit verified\n";
  const manifest = [{ path, digest: evidenceDigest(content) }];
  if (output.contentBase64 !== Buffer.from(content).toString("base64") || evidenceJson(evidence.manifest) !== evidenceJson(manifest))
    throw Error("Disposable worker output scope mismatch");
  const issued = Date.parse(evidence.provision.payload.issuedAt);
  const completed = Date.parse(evidence.receipt.payload.completedAt);
  if (!(context.executionStartedAt <= issued && issued <= completed && completed <= now))
    throw Error("Worker evidence outside the disposable execution window");
  const provision = verifyProvision(binding, evidence.provision, trust, issued);
  const result = verifyRemoteReturn(binding, provision, evidence.receipt, trust.publicKey, completed);
  if (result.outputsDigest !== evidenceDigest(evidenceJson(manifest))) throw Error("Disposable signed output digest mismatch");
  verifyRemoteDisposal(binding, provision, evidence.disposal, trust.publicKey, completed, now);
  return { content: Buffer.from(output.contentBase64, "base64").toString("utf8"), workerEvidenceSha256 };
}
