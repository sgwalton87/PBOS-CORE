// Offline verifier invoked by the rehearsal gate with the actual execution pins.
import { strict as assert } from "node:assert";
import { createPublicKey } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ed25519PublicPemFingerprint, evidenceDigest, evidenceJson } from "../master-builder/remote-attestation";
import type { SignedRemoteEvidence } from "../master-builder/remote-attestation";
import { verifyProvision, verifyRemoteReturn, verifyRemoteDisposal } from "../master-builder/trusted-remote-worker";
import type { RemoteProvision, RemoteReturn, RemoteDisposal, RemoteWorkerBinding } from "../master-builder/trusted-remote-worker";
import { rehearsalWorker, vercelIsolationProfile } from "../master-builder/vercel-remote-provider";
import { playbookRemotePath } from "../master-builder/playbook-remote-mission";

interface ShutdownInput {
    worker: { binding: RemoteWorkerBinding; manifest: unknown; provision: SignedRemoteEvidence<RemoteProvision>;
        receipt: SignedRemoteEvidence<RemoteReturn>; disposal: SignedRemoteEvidence<RemoteDisposal> };
    providerPublicKeyPem: string; providerPublicKeySha256: string; providerId: string;
    workerImage: string; codexBinary: string; model: string; modelOrigin: string; sandboxTeam: string; sandboxProject: string;
}

function check(input: ShutdownInput) {
    assert.ok(ed25519PublicPemFingerprint(input.providerPublicKeyPem) === input.providerPublicKeySha256, "Provider public key pin mismatch");
    const publicKey = createPublicKey(input.providerPublicKeyPem);
    const worker = input.worker;
    const missionId = "MB03-MISSION-001";
    const before = readFileSync(resolve(__dirname, "../production-runtime/tests/fixtures/mission-001-reviewed-input.md"), "utf8");
    assert.ok(evidenceDigest(before) === rehearsalWorker.beforeSha256, "Reviewed worker preimage mismatch");
    const after = "# Disposable MB-03 worker edit verified\n";
    const manifest = [{ path: playbookRemotePath(missionId), digest: evidenceDigest(after) }];
    const isolationProfile = vercelIsolationProfile({ image: input.workerImage, sourceSha: worker.binding.mission.sourceSha,
        teamId: input.sandboxTeam, projectId: input.sandboxProject, codexBinaryDigest: input.codexBinary, model: input.model,
        playbook: { missionId, before, after } }, input.modelOrigin);
    const provision = verifyProvision(worker.binding, worker.provision, { publicKey, isolationProfile, providerId: input.providerId },
        Date.parse(worker.provision.payload.issuedAt));
    const completed = Date.parse(worker.receipt.payload.completedAt);
    const returned = verifyRemoteReturn(worker.binding, provision, worker.receipt, publicKey, completed);
    assert.ok(evidenceJson(manifest) === evidenceJson(worker.manifest) && returned.outputsDigest === evidenceDigest(evidenceJson(manifest)),
        "Signed output differs from reviewed rehearsal edit");
    // Python checks the exact provider window at nanosecond precision before calling us.
    verifyRemoteDisposal(worker.binding, provision, worker.disposal, publicKey, completed, Date.parse(worker.disposal.payload.disposedAt));
}

if (require.main === module) {
    try {
        check(JSON.parse(readFileSync(0, "utf8")));
    } catch (error) {
        // Only fixed diagnostics cross the process boundary. Never echo the input.
        const message = error instanceof Error ? error.message : "";
        const safe = ["Provider public key pin mismatch", "Reviewed worker preimage mismatch", "Signed output differs from reviewed rehearsal edit",
            "Remote attestation signature rejected.", "Remote provision binding or lifetime rejected.",
            "Remote execution receipt rejected.", "Remote disposal receipt rejected."];
        console.error(safe.includes(message) ? message : "Malformed worker shutdown evidence");
        process.exitCode = 1;
    }
}
