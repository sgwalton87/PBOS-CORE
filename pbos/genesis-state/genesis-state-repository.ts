import { isDeepStrictEqual } from "node:util";
import { assertMissionQueueEntry, boundMissionId, GovernedMissionQueue } from "../production-runtime/mission-queue";
import { AutonomousBuildGrant, hasBuildGrantRevocation } from "../autonomous-authority";
import { GenesisBuildSession } from "../genesis-console/genesis-control-plane";
import { GenesisSystemDefinition } from "../genesis-console/system-definition";
import { SystemBlueprint } from "../system-blueprint";
import { GenerationObject, GenerationStateStore } from "./generation-state-store";
import { JsonStateStore } from "./json-state-store";
import { lstatSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { hostname } from "node:os";
import { disposableLeaseHost } from "../production-runtime/disposable-lease-host";
import { createHash, randomUUID } from "node:crypto";
import { DISPOSABLE_EVIDENCE_STAGES, TERMINAL_PRODUCTION_STATUSES } from "../production-runtime/contracts";
import type { RemediationRun } from "../validation-automation/contracts";
import type { AutonomousBuildBatch, BackgroundMonitorJob, BatchTelemetryEvent, OperatorMemoRecord } from "../operator-continuity/contracts";
import type { DisposableEvidenceRecord, DisposableEvidenceStage, ExecutionLease, MissionQueueItem, PreviewManifest, ProductionEvent, ProductionRecoveryEpoch, ProductionRun, ProductionStage } from "../production-runtime/contracts";

export interface GenesisAuditEvent {
    readonly eventId: string;
    readonly type: string;
    readonly actorId: string;
    readonly resource: string;
    readonly occurredAt: string;
    readonly evidence: Readonly<Record<string, unknown>>;
}

interface DurableGenesisState {
    readonly disposableNamespace?: string;
    readonly disposableAuthorityId?: string;
    readonly disposablePlacement?: readonly [host: string, statePath: string, device: string, directoryInode: string];
    readonly disposableEvidence?: readonly DisposableEvidenceRecord[];
    readonly systems: readonly GenesisSystemDefinition[];
    readonly blueprints: readonly unknown[];
    readonly sessions: readonly unknown[];
    readonly grants: readonly unknown[];
    readonly audit: readonly GenesisAuditEvent[];
    readonly remediationRuns?: readonly RemediationRun[];
    readonly memos?: readonly OperatorMemoRecord[];
    readonly backgroundJobs?: readonly BackgroundMonitorJob[];
    readonly autonomousBatches?: readonly AutonomousBuildBatch[];
    readonly batchTelemetry?: readonly BatchTelemetryEvent[];
    readonly productionRuns?: readonly ProductionRun[];
    readonly productionStages?: readonly ProductionStage[];
    readonly productionEvents?: readonly ProductionEvent[];
    readonly productionRecoveryEpochs?: readonly ProductionRecoveryEpoch[];
    readonly executionLeases?: readonly ExecutionLease[];
    readonly missionQueue?: readonly MissionQueueItem[];
    readonly previewManifests?: readonly PreviewManifest[];
}

const dateKeys = new Set(["createdAt", "activatedAt", "issuedAt", "expiresAt", "revokedAt", "decidedAt", "requestedAt"]);
const revive = <T>(value: unknown): T => JSON.parse(JSON.stringify(value), (key, item) =>
    dateKeys.has(key) && typeof item === "string" ? new Date(item) : item) as T;

export class GenesisStateRepository {
    private readonly store: Pick<JsonStateStore<DurableGenesisState>, "read" | "update">;
    private readonly disposableAuthorityId?: string;
    private readonly disposablePlacement?: DurableGenesisState["disposablePlacement"];
    constructor(path: string, private readonly requireDisposableNamespace?: string,
        options?: { readonly readOnlyRemote?: boolean; readonly managedRemote?: boolean;
            readonly versionedObject?: GenerationObject; readonly readOnlySnapshot?: string }) {
        const readOnlyRemote = options?.readOnlyRemote === true;
        const managedRemote = options?.managedRemote === true;
        const validate = (current: DurableGenesisState) => {
            if (current.disposableNamespace !== requireDisposableNamespace ||
                (this.disposableAuthorityId && current.disposableAuthorityId !== this.disposableAuthorityId) ||
                (!readOnlyRemote && !managedRemote && this.disposablePlacement &&
                    JSON.stringify(current.disposablePlacement) !== JSON.stringify(disposablePlacement(path)))) {
                throw new Error("Disposable authority changed or is inconsistent.");
            }
        };
        const snapshot = options?.readOnlySnapshot;
        if (snapshot !== undefined) {
            if (!requireDisposableNamespace || !readOnlyRemote || managedRemote || options?.versionedObject) {
                throw new Error("A disposable snapshot requires the read-only observer boundary.");
            }
            this.store = {
                read() {
                    const state = JSON.parse(snapshot) as DurableGenesisState;
                    validate(state);
                    return state;
                },
                update() { throw new Error("Disposable snapshot is read-only."); }
            };
        } else if (options?.versionedObject) {
            if (!requireDisposableNamespace || !managedRemote || readOnlyRemote) throw new Error("Invalid hosted writer boundary.");
            this.store = new GenerationStateStore(options.versionedObject, validate);
        } else {
            this.store = new JsonStateStore<DurableGenesisState>(path,
                () => ({ systems: [], blueprints: [], sessions: [], grants: [], audit: [] }),
                !requireDisposableNamespace, requireDisposableNamespace ? value => validate(value as DurableGenesisState) : undefined);
        }
        if (requireDisposableNamespace) {
            const metadata = lstatSync(path);
            if ((!readOnlyRemote && realpathSync(path) !== resolve(path)) || !metadata.isFile() ||
                (!readOnlyRemote && (metadata.mode & 0o077) !== 0) ||
                this.store.read().disposableNamespace !== requireDisposableNamespace) {
                throw new Error("Expected a private, initialized disposable Genesis state.");
            }
            const loaded = this.store.read();
            this.disposableAuthorityId = loaded.disposableAuthorityId;
            this.disposablePlacement = loaded.disposablePlacement;
            if (this.disposablePlacement) this.store.read();
        }
    }

    assertDisposableAuthority(expectedId: string): void {
        if (!/^[a-f0-9-]{36}$/.test(expectedId) || !this.requireDisposableNamespace || !this.disposablePlacement ||
            this.disposableAuthorityId !== expectedId || this.store.read().disposableAuthorityId !== expectedId) {
            throw new Error("Trusted disposable authority is unavailable or does not match deployment.");
        }
    }

    static createDisposable(path: string, namespace: string, initialQueue?: readonly MissionQueueItem[]): GenesisStateRepository {
        const directory = lstatSync(dirname(path));
        if (!/^[A-Za-z0-9._-]+$/.test(namespace) || realpathSync(dirname(path)) !== resolve(dirname(path)) ||
            !directory.isDirectory() || (directory.mode & 0o077) !== 0) {
            throw new Error("Disposable Genesis requires a canonical private directory and namespace.");
        }
        const queue = initialQueue === undefined ? {} : { missionQueue: new GovernedMissionQueue().reconcile(initialQueue) };
        writeFileSync(path, JSON.stringify({ disposableNamespace: namespace, disposableAuthorityId: randomUUID(),
            disposablePlacement: disposablePlacement(path), systems: [], blueprints: [],
            sessions: [], grants: [], audit: [], ...queue }) + "\n", { flag: "wx", mode: 0o600 });
        return new GenesisStateRepository(path, namespace);
    }

    assertDisposableNamespace(namespace: string): void {
        if (this.requireDisposableNamespace !== namespace || this.store.read().disposableNamespace !== namespace) {
            throw new Error("Disposable mission state is missing or does not match its signed namespace.");
        }
    }

    assertRunNamespace(namespace: string | undefined): void {
        if (this.store.read().disposableNamespace !== namespace || this.requireDisposableNamespace !== namespace) {
            throw new Error("Run and authoritative state must share the same execution namespace.");
        }
    }

    /** Reserve the mission and existing PBOS execution lease in the same cross-process transaction. */
    claimDisposableRun(run: ProductionRun, lease: ExecutionLease): void {
        const attempt = run.disposableAttempt;
        if (!attempt || this.requireDisposableNamespace !== attempt.namespace) throw new Error("Disposable state binding is required.");
        this.store.update(state => {
            if (state.disposableNamespace !== attempt.namespace) throw new Error("Disposable state namespace changed.");
            const runs = state.productionRuns ?? [];
            const leases = state.executionLeases ?? [];
            if (runs.some(previous => previous.runId === run.runId || previous.authorizationArtifactId === run.authorizationArtifactId ||
                previous.disposableAttempt?.attemptId === attempt.attemptId ||
                (previous.repository.toLowerCase() === run.repository.toLowerCase() &&
                    previous.disposableAttempt?.missionId === attempt.missionId))) {
                throw new Error("Disposable mission or signed attempt has already been claimed.");
            }
            if (leases.some(existing => existing.repository.toLowerCase() === run.repository.toLowerCase() &&
                existing.status === "ACTIVE")) throw new Error("Existing execution lease requires review before admission.");
            const next = new GovernedMissionQueue().next((state.missionQueue ?? []).filter(item => item.systemId === run.systemId));
            if (next?.missionId !== attempt.missionId || next.title !== run.selectedMission || !next.approvalRequired) {
                throw new Error("Disposable mission is no longer the eligible governed queue entry.");
            }
            return { ...state, productionRuns: [...runs, run], executionLeases: [...leases, lease] };
        });
    }

    /** Atomically fence the sole dispatch and acknowledge an observed worker return. */
    markDisposableWorker(runId: string, phase: "started" | "finished", host: string, pid: number, now: Date): void {
        this.store.update(state => {
            const runs = state.productionRuns ?? [];
            const run = runs.find(item => item.runId === runId);
            const attempt = run?.disposableAttempt;
            const lease = (state.executionLeases ?? []).find(item => item.runId === runId && item.status === "ACTIVE");
            if (!attempt || attempt.quarantine || !run || this.requireDisposableNamespace !== attempt.namespace || state.disposableNamespace !== attempt.namespace ||
                run.status !== "RUNNING" || !lease || lease.host !== host || lease.processId !== pid ||
                !(Date.parse(lease.expiresAt) > now.getTime()) ||
                (phase === "started" ? Boolean(attempt.workerStartedAt) : !attempt.workerStartedAt || Boolean(attempt.workerFinishedAt))) {
                throw new Error("Disposable worker dispatch checkpoint or execution lease is invalid.");
            }
            const checkpoint = phase === "started" ? "workerStartedAt" : "workerFinishedAt";
            return { ...state, productionRuns: runs.map(item => item.runId === runId
                ? { ...run, disposableAttempt: { ...attempt, [checkpoint]: now.toISOString() } } : item) };
        });
    }

    renewDisposableLease(runId: string, host: string, pid: number, now: Date, expiresAt: string, fence?: string): ProductionRun {
        const updated = this.store.update(state => {
            const runs = state.productionRuns ?? [];
            const leases = state.executionLeases ?? [];
            const run = runs.find(item => item.runId === runId);
            const lease = leases.find(item => item.runId === runId && item.status === "ACTIVE");
            if (!run?.disposableAttempt || run.disposableAttempt.quarantine || this.requireDisposableNamespace !== run.disposableAttempt.namespace ||
                state.disposableNamespace !== run.disposableAttempt.namespace ||
                !lease || (fence !== undefined && lease.leaseId !== fence) || lease.host !== host || lease.processId !== pid ||
                !(Date.parse(lease.expiresAt) > now.getTime())) {
                throw new Error("Disposable execution lease is lost or expired.");
            }
            return { ...state, productionRuns: runs.map(item => item.runId === runId
                ? { ...run, lastHeartbeatAt: now.toISOString() } : item),
                executionLeases: leases.map(item => item.leaseId === lease.leaseId
                    ? { ...lease, lastRenewedAt: now.toISOString(), expiresAt } : item) };
        });
        return updated.productionRuns!.find(item => item.runId === runId)!;
    }

    inspectDisposableRun(runId: string) {
        const state = this.store.read();
        const run = state.productionRuns?.find(item => item.runId === runId);
        if (!run?.disposableAttempt || this.requireDisposableNamespace !== run.disposableAttempt.namespace ||
            state.disposableNamespace !== run.disposableAttempt.namespace) {
            throw new Error("Disposable recovery inspection requires a matching persisted run.");
        }
        return {
            run,
            activeLease: state.executionLeases?.find(item => item.runId === runId && item.status === "ACTIVE"),
            evidence: (state.disposableEvidence ?? []).filter(record => record.runId === runId),
        };
    }

    quarantineDisposableRun(runId: string, attemptId: string, operatorId: string, approvalDigest: string, now: Date): void {
        this.store.update(state => {
            const run = state.productionRuns?.find(item => item.runId === runId);
            const attempt = run?.disposableAttempt;
            if (!run || !attempt || attempt.attemptId !== attemptId || attempt.quarantine ||
                this.requireDisposableNamespace !== attempt.namespace || state.disposableNamespace !== attempt.namespace ||
                state.executionLeases?.some(lease => lease.runId === runId && lease.status === "ACTIVE" &&
                    !(Date.parse(lease.expiresAt) <= now.getTime()))) {
                throw new Error("Disposable attempt is already quarantined, still leased, or cannot be verified.");
            }
            return { ...state, productionRuns: state.productionRuns!.map(item => item.runId === runId
                ? { ...run, disposableAttempt: { ...attempt, quarantine: {
                    recordedAt: now.toISOString(), operatorId, approvalDigest,
                } } } : item) };
        });
    }

    disposableEvidence(runId: string): readonly DisposableEvidenceRecord[] {
        return (this.store.read().disposableEvidence ?? []).filter(record => record.runId === runId);
    }

    appendDisposableEvidence(runId: string, stage: DisposableEvidenceStage, payload: DisposableEvidenceRecord["payload"], fence?: string): DisposableEvidenceRecord {
        const updated = this.store.update(state => {
            const evidence = state.disposableEvidence ?? [];
            const run = state.productionRuns?.find(item => item.runId === runId);
            const attempt = run?.disposableAttempt;
            const chain = evidence.filter(item => item.runId === runId);
            if (!run || !attempt || attempt.quarantine || state.disposableNamespace !== attempt.namespace ||
                this.requireDisposableNamespace !== attempt.namespace || DISPOSABLE_EVIDENCE_STAGES[chain.length] !== stage ||
                !verifyDisposableEvidence(chain) || (stage === "BUILD" && !attempt.workerFinishedAt)) {
                throw new Error("Disposable evidence is out of order or lacks an authoritative run checkpoint.");
            }
            if (chain[2]?.payload.source === "provider-attested-return") {
                throw new Error("Provider evidence must be completed by the independent verifier.");
            }
            if (stage === "BUILD") {
                const lease = state.executionLeases?.find(item => item.runId === runId && item.status === "ACTIVE");
                if (!lease || lease.leaseId !== fence || lease.host !== disposableLeaseHost() || lease.processId !== process.pid ||
                    run.status !== "RUNNING" || !(Date.parse(lease.expiresAt) > Date.now())) {
                    throw new Error("BUILD evidence rejected by the active execution fence.");
                }
            }
            const unsigned = { runId, attemptId: attempt.attemptId, approvalDigest: attempt.approvalDigest,
                sourceSha: run.startingCommit, stage, recordedAt: new Date().toISOString(),
                previousDigest: chain.at(-1)?.digest ?? null, payload };
            const record = { ...unsigned, digest: hashEvidence(unsigned) };
            if (!verifyDisposableEvidence([...chain, record])) throw new Error("Invalid disposable stage evidence payload.");
            return { ...state, disposableEvidence: [...evidence, record] };
        });
        return updated.disposableEvidence!.at(-1)!;
    }

    completeDisposableEvidence(runId: string, expectedBuildDigest: string,
        suffix: readonly Readonly<{ stage: DisposableEvidenceStage; payload: DisposableEvidenceRecord["payload"] }>[]) {
        return this.store.update(state => {
            const evidence = state.disposableEvidence ?? [];
            const run = state.productionRuns?.find(item => item.runId === runId);
            const attempt = run?.disposableAttempt;
            const chain = evidence.filter(item => item.runId === runId);
            const build = chain.at(-1);
            if (!run || !attempt?.workerFinishedAt || attempt.quarantine ||
                state.disposableNamespace !== attempt.namespace || this.requireDisposableNamespace !== attempt.namespace ||
                chain.length !== 3 || suffix.length !== 4 || build?.digest !== expectedBuildDigest ||
                build.payload.source !== "provider-attested-return") {
                throw new Error("Independent evidence no longer matches the authoritative BUILD checkpoint.");
            }
            const records = suffix.map(({ stage, payload }) => {
                const record = { runId, attemptId: attempt.attemptId, approvalDigest: attempt.approvalDigest,
                    sourceSha: run.startingCommit, stage, recordedAt: new Date().toISOString(),
                    previousDigest: chain.at(-1)!.digest, payload };
                const signed = { ...record, digest: hashEvidence(record) };
                chain.push(signed);
                return signed;
            });
            if (!verifyDisposableEvidence(chain, true)) throw new Error("Independent evidence suffix is invalid.");
            return { ...state, disposableEvidence: [...evidence, ...records] };
        }).disposableEvidence!.filter(record => record.runId === runId);
    }

    systems(): readonly GenesisSystemDefinition[] { return [...this.store.read().systems]; }
    saveSystem(system: GenesisSystemDefinition): void {
        this.store.update(state => ({ ...state, systems: [...state.systems.filter(item => item.systemId !== system.systemId), system] }));
    }

    blueprints(): readonly SystemBlueprint[] { return this.store.read().blueprints.map(value => revive<SystemBlueprint>(value)); }
    saveBlueprint(blueprint: SystemBlueprint): void {
        this.store.update(state => ({ ...state, blueprints: [...state.blueprints.filter(item => (item as SystemBlueprint).blueprintId !== blueprint.blueprintId), blueprint] }));
    }

    sessions(): readonly GenesisBuildSession[] { return this.store.read().sessions.map(value => revive<GenesisBuildSession>(value)); }
    saveSession(session: GenesisBuildSession): void {
        this.store.update(state => ({ ...state, sessions: [...state.sessions.filter(item => (item as GenesisBuildSession).sessionId !== session.sessionId), session] }));
    }

    grants(): readonly AutonomousBuildGrant[] { return this.store.read().grants.map(value => revive<AutonomousBuildGrant>(value)); }
    saveGrant(grant: AutonomousBuildGrant): void {
        this.store.update(state => {
            const current = state.grants.find(item => (item as AutonomousBuildGrant).grantId === grant.grantId) as AutonomousBuildGrant | undefined;
            if (current && hasBuildGrantRevocation(current)) {
                if (!hasBuildGrantRevocation(grant)) throw new Error("Cannot reopen a revoked build grant.");
                return state;
            }
            return { ...state, grants: [...state.grants.filter(item => (item as AutonomousBuildGrant).grantId !== grant.grantId), grant] };
        });
    }
    grant(grantId: string): AutonomousBuildGrant | undefined { return this.grants().find(grant => grant.grantId === grantId); }

    appendAudit(event: GenesisAuditEvent): void {
        this.store.update(state => ({ ...state, audit: [...state.audit, event] }));
    }
    audit(): readonly GenesisAuditEvent[] { return [...this.store.read().audit]; }

    remediationRuns(): readonly RemediationRun[] { return [...(this.store.read().remediationRuns ?? [])]; }
    remediationRun(runId: string): RemediationRun | undefined { return this.remediationRuns().find(run => run.runId === runId); }
    saveRemediationRun(run: RemediationRun): void {
        this.store.update(state => ({ ...state, remediationRuns: [...(state.remediationRuns ?? []).filter(item => item.runId !== run.runId), run] }));
    }
    memos(): readonly OperatorMemoRecord[] { return [...(this.store.read().memos ?? [])]; }
    saveMemo(memo: OperatorMemoRecord): void { this.store.update(state => ({ ...state, memos: [...(state.memos ?? []), memo] })); }
    backgroundJobs(): readonly BackgroundMonitorJob[] { return [...(this.store.read().backgroundJobs ?? [])]; }
    saveBackgroundJob(job: BackgroundMonitorJob): void {
        this.store.update(state => ({ ...state, backgroundJobs: [...(state.backgroundJobs ?? []).filter(item => item.jobId !== job.jobId), job] }));
    }
    backgroundJobForRun(runId: string): BackgroundMonitorJob | undefined {
        return [...this.backgroundJobs()].reverse().find(job => job.runId === runId);
    }
    autonomousBatches(): readonly AutonomousBuildBatch[] { return [...(this.store.read().autonomousBatches ?? [])]; }
    saveAutonomousBatch(batch: AutonomousBuildBatch): void {
        this.store.update(state => ({ ...state, autonomousBatches: [...(state.autonomousBatches ?? [])
            .filter(item => item.batchId !== batch.batchId), batch] }));
    }
    batchTelemetry(batchId?: string): readonly BatchTelemetryEvent[] {
        return [...(this.store.read().batchTelemetry ?? [])].filter(item => !batchId || item.batchId === batchId);
    }
    appendBatchTelemetry(event: BatchTelemetryEvent): void {
        this.store.update(state => ({ ...state, batchTelemetry: [...(state.batchTelemetry ?? []), event] }));
    }

    productionRuns(): readonly ProductionRun[] { return [...(this.store.read().productionRuns ?? [])]; }
    productionRun(runId: string): ProductionRun | undefined { return this.productionRuns().find(run => run.runId === runId); }
    saveProductionRun(run: ProductionRun): void {
        this.store.update(state => {
            const runs = state.productionRuns ?? [];
            const existing = runs.find(item => item.runId === run.runId);
            const id = existing && boundMissionId(existing);
            const supplied = boundMissionId(run);
            if (id !== undefined && supplied !== undefined && id !== supplied) {
                throw new Error(`Production run ${run.runId} cannot change mission identity.`);
            }
            const updated = id !== undefined && run.selectedMissionId === undefined ? { ...run, selectedMissionId: id } : run;
            return { ...state, productionRuns: [...runs.filter(item => item.runId !== run.runId), updated] };
        });
    }
    productionStages(runId?: string): readonly ProductionStage[] {
        return [...(this.store.read().productionStages ?? [])].filter(stage => !runId || stage.runId === runId);
    }
    saveProductionStage(stage: ProductionStage): void {
        this.store.update(state => ({ ...state, productionStages: [...(state.productionStages ?? []).filter(item => item.stageId !== stage.stageId), stage] }));
    }
    productionEvents(runId?: string): readonly ProductionEvent[] {
        return [...(this.store.read().productionEvents ?? [])].filter(event => !runId || event.runId === runId)
            .sort((left, right) => left.sequence - right.sequence);
    }
    /**
     * Allocate an event sequence inside the durable store's cross-process lock.
     * Allocating before this transaction lets two writers observe the same last event.
     * Never rewrite existing history, including legacy duplicate sequences.
     */
    appendProductionEvent(event: Omit<ProductionEvent, "sequence">): void {
        this.store.update(state => {
            const events = state.productionEvents ?? [];
            const prior = events.filter(item => item.eventId === event.eventId);
            if (prior.length) {
                // Compare the wire representation, including optional fields omitted by JSON storage.
                const expected = JSON.parse(JSON.stringify(event));
                for (const { sequence: _sequence, ...stored } of prior) {
                    if (!isDeepStrictEqual(stored, expected)) throw new Error("Conflicting replay of production event.");
                }
                return state;
            }
            const lastSequence = events.reduce((maximum, item) => Math.max(maximum, item.sequence), 0);
            return { ...state, productionEvents: [...events, { ...event, sequence: lastSequence + 1 }] };
        });
    }
    recordClosedPullRequestReplacement(before: ProductionRun, historical: RemediationRun, updated: ProductionRun,
        replacement: RemediationRun, grantId: string, approval: GenesisAuditEvent, event: Omit<ProductionEvent, "sequence">): void {
        this.store.update(state => {
            const runs = state.productionRuns ?? [];
            const remediations = state.remediationRuns ?? [];
            const events = state.productionEvents ?? [];
            const grant = (state.grants as readonly AutonomousBuildGrant[]).find(item => item.grantId === grantId);
            const occurredAt = Date.parse(approval.occurredAt);
            if (JSON.stringify(runs.find(run => run.runId === before.runId)) !== JSON.stringify(before) ||
                JSON.stringify(remediations.find(run => run.runId === historical.runId)) !== JSON.stringify(historical) ||
                !grant || grant.revokedAt || !(Date.parse(String(grant.expiresAt)) > occurredAt) ||
                runs.some(run => run.repository === before.repository && !TERMINAL_PRODUCTION_STATUSES.includes(run.status)) ||
                (state.executionLeases ?? []).some(lease => lease.repository === before.repository && lease.status === "ACTIVE") ||
                remediations.some(run => run.pullRequest.repository === replacement.pullRequest.repository &&
                    run.pullRequest.number === replacement.pullRequest.number) ||
                state.audit.some(entry => entry.eventId === approval.eventId)) {
                throw new Error("Closed pull request replacement lineage or authority changed before registration.");
            }
            const sequence = events.reduce((maximum, item) => Math.max(maximum, item.sequence), 0) + 1;
            return { ...state,
                productionRuns: runs.map(run => run.runId === before.runId ? updated : run),
                remediationRuns: [...remediations, replacement], audit: [...state.audit, approval],
                productionEvents: [...events, { ...event, sequence }] };
        });
    }

    renewClosedPullRequestApproval(expected: RemediationRun, updated: RemediationRun, grantId: string,
        approval: GenesisAuditEvent, runId: string): void {
        this.store.update(state => {
            const runs = state.productionRuns ?? [];
            const remediations = state.remediationRuns ?? [];
            const run = runs.find(item => item.runId === runId);
            const grant = (state.grants as readonly AutonomousBuildGrant[]).find(item => item.grantId === grantId);
            const occurredAt = Date.parse(approval.occurredAt);
            if (!run || run.status !== "BLOCKED" || run.currentCommit !== expected.headSha ||
                run.evidenceIds.filter(id => id.startsWith("remediation-run:")).at(-1) !== `remediation-run:${expected.runId}` ||
                JSON.stringify(remediations.find(item => item.runId === expected.runId)) !== JSON.stringify(expected) ||
                !grant || grant.revokedAt || !(Date.parse(String(grant.expiresAt)) > occurredAt) ||
                runs.some(item => item.repository === run.repository && !TERMINAL_PRODUCTION_STATUSES.includes(item.status)) ||
                (state.executionLeases ?? []).some(item => item.repository === run.repository && item.status === "ACTIVE") ||
                state.audit.some(item => item.eventId === approval.eventId)) {
                throw new Error("Recovery lineage, lease, or authority changed before approval renewal.");
            }
            return { ...state, remediationRuns: remediations.map(item => item.runId === expected.runId ? updated : item),
                audit: [...state.audit, approval] };
        });
    }

    productionRecoveryEpochs(runId?: string): readonly ProductionRecoveryEpoch[] {
        return [...(this.store.read().productionRecoveryEpochs ?? [])]
            .filter(epoch => !runId || epoch.runId === runId)
            .sort((left, right) => left.epochNumber - right.epochNumber);
    }
    productionRecoveryEpoch(recoveryEpochId: string): ProductionRecoveryEpoch | undefined {
        return this.productionRecoveryEpochs().find(epoch => epoch.recoveryEpochId === recoveryEpochId);
    }
    saveProductionRecoveryEpoch(epoch: ProductionRecoveryEpoch): void {
        this.store.update(state => ({ ...state, productionRecoveryEpochs: [...(state.productionRecoveryEpochs ?? [])
            .filter(item => item.recoveryEpochId !== epoch.recoveryEpochId), epoch] }));
    }
    executionLeases(): readonly ExecutionLease[] { return [...(this.store.read().executionLeases ?? [])]; }
    saveExecutionLease(lease: ExecutionLease): void {
        this.store.update(state => ({ ...state, executionLeases: [...(state.executionLeases ?? []).filter(item => item.leaseId !== lease.leaseId), lease] }));
    }
    missionQueue(systemId?: string): readonly MissionQueueItem[] {
        return [...(this.store.read().missionQueue ?? [])].filter(item => !systemId || item.systemId === systemId);
    }
    saveMissionQueue(items: readonly MissionQueueItem[], systemId: string, expectedQueue?: readonly MissionQueueItem[]): void {
        for (const item of items) {
            assertMissionQueueEntry(item);
            if (item.systemId !== systemId) throw new Error("Queue replacement contains a different system identity.");
        }
        this.store.update(state => {
            const queue = state.missionQueue ?? [];
            if (expectedQueue !== undefined && !isDeepStrictEqual(queue.filter(item => item.systemId === systemId), expectedQueue)) {
                throw new Error(`Queue changed for ${systemId} before replacement. Reconcile current mission state.`);
            }
            const holds = new Map<string, string>();
            // A legacy hold can be the last record linking a run to its mission.
            // Bind it in the same store transaction that replaces the queue.
            for (const item of [...queue, ...items]) {
                if (item.systemId !== systemId || !item.blockedRunId) continue;
                const prior = holds.get(item.blockedRunId);
                if (prior !== undefined && prior !== item.missionId) {
                    throw new Error(`Conflicting mission holds for run ${item.blockedRunId}.`);
                }
                holds.set(item.blockedRunId, item.missionId);
            }
            const runs = state.productionRuns?.map(run => {
                const held = holds.get(run.runId);
                if (!held) return run;
                const id = boundMissionId(run);
                if (run.systemId !== systemId || (id !== undefined && id !== held)) {
                    throw new Error(`Queue hold differs from run ${run.runId} mission identity.`);
                }
                return id === undefined ? { ...run, selectedMissionId: held } : run;
            });
            return { ...state, productionRuns: runs, missionQueue: [...queue.filter(item => item.systemId !== systemId), ...items] };
        });
    }
    previewManifests(runId?: string): readonly PreviewManifest[] {
        return [...(this.store.read().previewManifests ?? [])].filter(item => !runId || item.runId === runId);
    }
    savePreviewManifest(manifest: PreviewManifest): void {
        this.store.update(state => ({ ...state, previewManifests: [...(state.previewManifests ?? []).filter(item => item.previewId !== manifest.previewId), manifest] }));
    }
}

function disposablePlacement(path: string): NonNullable<DurableGenesisState["disposablePlacement"]> {
    const parent = dirname(resolve(path));
    const stat = lstatSync(parent, { bigint: true });
    if (realpathSync(parent) !== parent || !stat.isDirectory() || (stat.mode & 0o077n) !== 0n) {
        throw new Error("Disposable authority directory is unavailable or no longer private.");
    }
    return [hostname(), resolve(path), stat.dev.toString(), stat.ino.toString()];
}

function hashEvidence(record: Omit<DisposableEvidenceRecord, "digest">): string {
    // Explicit field order also supports validation after a JSON round trip.
    return createHash("sha256").update(JSON.stringify([record.runId, record.attemptId, record.approvalDigest,
        record.sourceSha, record.stage, record.recordedAt, record.previousDigest, record.payload])).digest("hex");
}

/** Verify the ordered evidence chain. A valid prefix carries no certification authority. */
export function verifyDisposableEvidence(records: readonly DisposableEvidenceRecord[], requireComplete = false): boolean {
    if (requireComplete && records.length !== DISPOSABLE_EVIDENCE_STAGES.length) return false;
    return records.every((record, index) => {
        if (!record || typeof record !== "object") return false;
        const first = records[0];
        const previous = records[index - 1];
        return DISPOSABLE_EVIDENCE_STAGES[index] === record.stage &&
            record.runId === first.runId && record.attemptId === first.attemptId &&
            record.approvalDigest === first.approvalDigest && record.sourceSha === first.sourceSha &&
            /^[a-f0-9]{64}$/.test(record.approvalDigest) && /^[a-f0-9]{40}$/.test(record.sourceSha) &&
            Number.isFinite(Date.parse(record.recordedAt)) &&
            (!previous || Date.parse(previous.recordedAt) <= Date.parse(record.recordedAt)) &&
            validStagePayload(record, records) &&
            record.previousDigest === (previous?.digest ?? null) &&
            record.digest === hashEvidence(record);
    });
}

function validStagePayload(record: DisposableEvidenceRecord, records: readonly DisposableEvidenceRecord[]): boolean {
    const { payload, stage } = record;
    if (!payload || typeof payload !== "object") return false;
    const sha256 = (value: unknown) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
    const present = (value: unknown) => typeof value === "string" && value.trim().length > 0;
    const paths = (value: unknown) => Array.isArray(value) && value.length > 0 &&
        value.every(present) && new Set(value).size === value.length;
    switch (stage) {
        case "SELECT": return present(payload.missionId) && present(payload.workerId);
        case "PLAN": return sha256(payload.planHash) && paths(payload.allowedPaths);
        case "BUILD": {
            const allowed = records[1]?.payload.allowedPaths;
            return Array.isArray(allowed) && Array.isArray(payload.changedPaths) && paths(payload.changedPaths) &&
                payload.changedPaths.every(path => allowed.includes(path)) &&
                payload.workerId === records[0]?.payload.workerId && sha256(payload.diffDigest) && sha256(payload.outputDigest);
        }
        case "TEST": return payload.diffDigest === records[2]?.payload.diffDigest && sha256(payload.testResultsDigest);
        case "VERIFY": return payload.diffDigest === records[2]?.payload.diffDigest && sha256(payload.verificationDigest);
        case "DOCUMENT": return sha256(payload.documentationDigest);
        case "PROPOSE": return typeof payload.proposalSha === "string" && /^[a-f0-9]{40}$/.test(payload.proposalSha) &&
            payload.proposalSha !== record.sourceSha && payload.ciHeadSha === payload.proposalSha &&
            sha256(payload.ciReceiptDigest);
    }
}
