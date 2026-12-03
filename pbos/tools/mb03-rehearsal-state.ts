import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { GenesisStateRepository } from "../genesis-state";
import { isPlaybookRehearsalScope, PLAYBOOK_REMOTE_REPOSITORY } from "../master-builder/playbook-remote-mission";
import { evidenceDigest } from "../master-builder/remote-attestation";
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

if (require.main === module) {
    const [storageId, outputPath] = process.argv.slice(2);
    if (process.argv.length !== 4 || !storageId || !outputPath) {
        throw new Error("Usage: mb03-rehearsal-state <storage-uuid> <new-genesis-state.json>");
    }
    process.stdout.write(JSON.stringify(seedDisposableRehearsalState(storageId, outputPath)) + "\n");
}
