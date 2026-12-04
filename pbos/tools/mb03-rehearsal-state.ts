import { lstatSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { GenesisStateRepository } from "../genesis-state";
import { isPlaybookRehearsalScope, PLAYBOOK_REMOTE_REPOSITORY } from "../master-builder/playbook-remote-mission";
import { evidenceDigest } from "../master-builder/remote-attestation";
import { ProductionRuntimeService } from "../production-runtime/production-runtime-service";
import { assertRehearsalQueueAdmission } from "./mb03-protected-playbook-codex";
import { MB03_PROTECTED_PACKAGE_BINDINGS, REHEARSAL_MISSION } from "./mb03-mission-package";

/** Prepare one new local file for independent review before any rehearsal provisioning. */
export function seedDisposableRehearsalState(storageId: string, outputPath: string) {
    if (process.env.CLOUD_RUN_JOB !== undefined) throw new Error("Rehearsal state preparation must run outside Cloud Run jobs.");
    const namespace = `mb03-rehearsal-${storageId}`;
    if (!isPlaybookRehearsalScope({ repository: PLAYBOOK_REMOTE_REPOSITORY, missionId: REHEARSAL_MISSION,
        stateNamespace: namespace, attemptId: storageId })) {
        throw new Error("Expected a v4 UUID for the disposable rehearsal storage ID.");
    }
    const path = resolve(outputPath);
    const state = GenesisStateRepository.createDisposable(path, namespace, [{
        systemId: MB03_PROTECTED_PACKAGE_BINDINGS.systemId, missionId: REHEARSAL_MISSION,
        title: "Disposable Playbook worker rehearsal", rationale: "Verify the exact one-file edit in a disposable worker.",
        status: "QUEUED", approvalRequired: true, dependencies: [], evidenceIds: []
    }]);
    const bytes = readFileSync(path);
    const { disposableAuthorityId: authorityId } = JSON.parse(bytes.toString("utf8")) as { disposableAuthorityId: string };
    state.assertDisposableAuthority(authorityId);
    return { status: "REHEARSAL_STATE_SEEDED", path, namespace, authorityId, stateSha256: evidenceDigest(bytes),
        rehearsalExecutionAuthorized: false, missionExecutionAuthorized: false } as const;
}

/** Exercise the hosted observer on the exact seed bytes without opening a writer. */
export function inspectRehearsalState(storageId: string, authorityId: string, expectedSha: string, seedPath: string) {
    if (process.env.CLOUD_RUN_JOB !== undefined) throw Error("Seed inspection must run outside Cloud Run jobs.");
    const namespace = `mb03-rehearsal-${storageId}`;
    if (!isPlaybookRehearsalScope({ repository: PLAYBOOK_REMOTE_REPOSITORY, missionId: REHEARSAL_MISSION,
        stateNamespace: namespace, attemptId: storageId })) throw Error("Invalid rehearsal storage ID.");
    const stat = lstatSync(seedPath);
    if (!stat.isFile() || stat.size < 1 || stat.size > 32 * 1024 * 1024) throw Error("Invalid rehearsal seed file.");
    const bytes = readFileSync(seedPath);
    if (evidenceDigest(bytes) !== expectedSha) throw Error("Seed digest mismatch.");
    const state = new GenesisStateRepository(seedPath, namespace, {
        readOnlyRemote: true, readOnlySnapshot: bytes.toString("utf8")
    });
    state.assertDisposableAuthority(authorityId);
    if (!new ProductionRuntimeService(state).verifyIntegrity().valid) throw Error("Disposable state integrity failed.");
    assertRehearsalQueueAdmission(state, namespace, storageId);
    return {status: "REHEARSAL_SEED_ADMISSION_VERIFIED", stateSha256: expectedSha, namespace, authorityId,
        queueHead: REHEARSAL_MISSION};
}

if (require.main === module) {
    const args = process.argv.slice(2);
    if (args[0] === "--inspect" && args.length === 5) {
        try {
            process.stdout.write(JSON.stringify(inspectRehearsalState(args[1], args[2], args[3], args[4])) + "\n");
        } catch (error) {
            const safeReasons = new Set(["Disposable state integrity failed.", "Seed digest mismatch.",
                "Hosted repository already has an active run or lease.",
                "Hosted disposable mission or approval was already claimed.",
                "Hosted mission is not the approval-required queue head.",
                "Trusted disposable authority is unavailable or does not match deployment."]);
            const reason = error instanceof Error && safeReasons.has(error.message) ? error.message : "Invalid disposable seed.";
            process.stderr.write(reason + "\n");
            process.exitCode = 1;
        }
    } else if (args.length === 2 && args[0] !== "--inspect") {
        process.stdout.write(JSON.stringify(seedDisposableRehearsalState(args[0], args[1])) + "\n");
    } else {
        throw Error("Usage: mb03-rehearsal-state <storage-uuid> <new-file> | --inspect <storage-uuid> <authority-uuid> <sha256> <existing-file>");
    }
}
