import { existsSync, lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GenesisStateRepository } from "../../genesis-state";
import { PLAYBOOK_REMOTE_REPOSITORY } from "../../master-builder/playbook-remote-mission";
import { evidenceDigest } from "../../master-builder/remote-attestation";
import { GovernedMissionQueue } from "../../production-runtime/mission-queue";
import { ProductionMissionRunner } from "../../production-runtime/production-mission-runner";
import { ProductionRuntimeService } from "../../production-runtime/production-runtime-service";
import { MB03_PROTECTED_PACKAGE_BINDINGS, REHEARSAL_MISSION } from "../mb03-mission-package";
import { inspectRehearsalState, seedDisposableRehearsalState } from "../mb03-rehearsal-state";

const storageId = "11111111-1111-4111-8111-111111111111";
const systemId = MB03_PROTECTED_PACKAGE_BINDINGS.systemId;
let directory: string;
let path: string;

beforeEach(() => {
    directory = realpathSync(mkdtempSync(join(tmpdir(), "mb03-rehearsal-state-")));
    path = join(directory, "genesis-state.json");
});

afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(directory, { recursive: true, force: true });
});

describe("offline disposable rehearsal state", () => {
    it("writes a private fresh state with one approval-required queue head and a verifiable digest", () => {
        const receipt = seedDisposableRehearsalState(storageId, path);
        expect(receipt).toMatchObject({ status: "REHEARSAL_STATE_SEEDED", path, namespace: `mb03-rehearsal-${storageId}`,
            stateSha256: evidenceDigest(readFileSync(path)), rehearsalExecutionAuthorized: false, missionExecutionAuthorized: false });
        expect(lstatSync(path).mode & 0o777).toBe(0o600);
        const state = new GenesisStateRepository(path, receipt.namespace);
        state.assertDisposableAuthority(receipt.authorityId);
        const runtime = new ProductionRuntimeService(state);
        expect(runtime.verifyIntegrity().valid).toBe(true);
        expect(state.productionRuns()).toEqual([]);
        expect(state.executionLeases()).toEqual([]);
        const items = state.missionQueue();
        expect(items).toEqual([expect.objectContaining({ systemId, missionId: REHEARSAL_MISSION, status: "ELIGIBLE",
            approvalRequired: true, dependencies: [], evidenceIds: [] })]);
        expect(new GovernedMissionQueue().next(items)?.missionId).toBe(REHEARSAL_MISSION);
        new ProductionMissionRunner(state, runtime).assertHostedDisposableAdmission({ systemId, repository: PLAYBOOK_REMOTE_REPOSITORY,
            authorizationArtifactId: `hosted-approval:${storageId}` }, { namespace: receipt.namespace, attemptId: storageId, missionId: REHEARSAL_MISSION });
    });

    it("inspects the same bytes as hosted readiness without changing the seed", () => {
        const receipt = seedDisposableRehearsalState(storageId, path);
        const bytes = readFileSync(path);
        expect(inspectRehearsalState(storageId, receipt.authorityId, receipt.stateSha256, path)).toEqual({
            status: "REHEARSAL_SEED_ADMISSION_VERIFIED", stateSha256: receipt.stateSha256, namespace: receipt.namespace,
            authorityId: receipt.authorityId, queueHead: REHEARSAL_MISSION
        });
        expect(() => inspectRehearsalState(storageId, receipt.authorityId, "a".repeat(64), path)).toThrow("digest mismatch");
        expect(readFileSync(path)).toEqual(bytes);
    });

    it.each(["queue empty", "active lease", "bad event"] as const)("rejects digest-matched state with %s", problem => {
        const {authorityId} = seedDisposableRehearsalState(storageId, path);
        const state = JSON.parse(readFileSync(path, "utf8"));
        if (problem === "queue empty") state.missionQueue = [];
        if (problem === "active lease") state.executionLeases = [{repository: PLAYBOOK_REMOTE_REPOSITORY, status: "ACTIVE"}];
        if (problem === "bad event") state.productionEvents = [{runId: "absent-run", eventId: "fixture", sequence: 1}];
        const bytes = Buffer.from(JSON.stringify(state));
        writeFileSync(path, bytes);
        const reason = {"queue empty": "queue head", "active lease": "active run or lease", "bad event": "integrity failed"};
        expect(() => inspectRehearsalState(storageId, authorityId, evidenceDigest(bytes), path)).toThrow(reason[problem]);
        expect(readFileSync(path)).toEqual(bytes);
    });

    it("does not replace an existing file or resolve a symbolic link", () => {
        const original = Buffer.from("existing local state\n");
        writeFileSync(path, original, { mode: 0o600 });
        expect(() => seedDisposableRehearsalState(storageId, path)).toThrow(/EEXIST/);
        expect(readFileSync(path)).toEqual(original);
        const alias = join(directory, "alias");
        symlinkSync(path, alias);
        expect(() => seedDisposableRehearsalState(storageId, alias)).toThrow(/EEXIST/);
        expect(readFileSync(path)).toEqual(original);
    });

    it("inspects the exact verified snapshot even if the mounted state changes", () => {
        const receipt = seedDisposableRehearsalState(storageId, path);
        const snapshot = readFileSync(path, "utf8");
        const observer = new GenesisStateRepository(path, receipt.namespace, { readOnlyRemote: true, readOnlySnapshot: snapshot });
        const writer = new GenesisStateRepository(path, receipt.namespace);
        new ProductionRuntimeService(writer).reconcileQueue(systemId, []);
        expect(writer.missionQueue(systemId)).toEqual([]);
        observer.assertDisposableAuthority(receipt.authorityId);
        expect(observer.missionQueue(systemId).map(item => item.missionId)).toEqual([REHEARSAL_MISSION]);
        const current = readFileSync(path, "utf8");
        expect(() => new ProductionRuntimeService(observer).reconcileQueue(systemId, [])).toThrow("snapshot is read-only");
        expect(readFileSync(path, "utf8")).toBe(current);
        expect(() => new GenesisStateRepository(path, receipt.namespace, { readOnlySnapshot: snapshot }))
            .toThrow("read-only observer boundary");
    });

    it("rejects non-rehearsal UUIDs and hosted invocations before writing", () => {
        for (const id of [MB03_PROTECTED_PACKAGE_BINDINGS.stateNamespace, "11111111-1111-3111-8111-111111111111"]) {
            expect(() => seedDisposableRehearsalState(id, path)).toThrow("v4 UUID");
        }
        vi.stubEnv("CLOUD_RUN_JOB", "pbos-mb03-playbook-rehearsal");
        expect(() => seedDisposableRehearsalState(storageId, path)).toThrow("outside Cloud Run jobs");
        expect(existsSync(path)).toBe(false);
    });

    it("validates the initial queue before creating a file", () => {
        expect(() => GenesisStateRepository.createDisposable(path, `mb03-rehearsal-${storageId}`, [{
            systemId, missionId: REHEARSAL_MISSION, title: "Rejected queue", rationale: "Invalid dependency",
            status: "QUEUED", approvalRequired: true, dependencies: ["unseeded-dependency"], evidenceIds: []
        }])).toThrow("unknown dependency");
        expect(existsSync(path)).toBe(false);
    });
});
