import { mkdtempSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { describe, expect, it } from "vitest";
import { GenesisStateRepository } from "../../genesis-state";
import { ProductionRuntimeService, type MissionQueueItem } from "../../production-runtime";
import { PLAYBOOK_CANONICAL_ONBOARDING_PATHWAYS, PLAYBOOK_REQUIRED_CANONICAL_JOURNEY_IDS } from "../../application-readiness/playbook-full-canonical-roadmap";
import { createPlaybookBlueprint } from "../../reference-systems";
import { AutonomousBatchService } from "../index";

const session = {
    sessionId: "session", activatedAt: new Date(),
    system: { systemId: "PLAYBOOK-SYSTEM-001", operatingSystemId: "PLAYBOOK-OS-001", name: "The Playbook", domain: "Education",
        repository: "sgwalton87/playbook-platform", defaultBranch: "main", status: "READY" as const, capabilities: ["WORKFLOWS"] },
    grant: { grantId: "grant", systemId: "PLAYBOOK-SYSTEM-001", repository: "sgwalton87/playbook-platform", branchPattern: "agent/*",
        mode: "DELEGATED_AUTONOMY" as const, allowedActions: [], deniedActions: [], maximumRisk: "MEDIUM" as const,
        issuedBy: "operator", issuanceApprovalId: "approval", issuedAt: new Date(), expiresAt: new Date(Date.now() + 60_000) }
};

describe("CIP-051 autonomous build batches", () => {
    const playbook = "PLAYBOOK-SYSTEM-001";
    const observed = { schemaVersion: 1, repository: "sgwalton87/playbook-platform", revision: "1".repeat(40),
        sources: [], phases: [], requirements: [], routes: [], operatingSystems: [], onboardingPathways: [],
        productJourneyIds: [], blockers: ["CANON_SOURCE_MISSING:CODEX.md"], certificationReady: false } as const;
    const candidate: MissionQueueItem = { systemId: playbook, missionId: "048-canon-authority", title: "Canon",
        dependencies: [], rationale: "Recorded queue entry", status: "ELIGIBLE", approvalRequired: false, evidenceIds: [] };

    it.each(["ACTIVE", "BLOCKED"] as const)("keeps a persisted %s mission fenced across canon refresh", status => {
        const file = join(mkdtempSync(join(tmpdir(), "pbos-refresh-held-")), "state.json");
        const state = new GenesisStateRepository(file);
        const held = { ...candidate, status, ...(status === "BLOCKED" ?
            { executionBlocker: "Awaiting provider reconciliation", blockedRunId: "prior-run" } : {}) };
        state.saveMissionQueue([held], playbook);
        expect(new AutonomousBatchService(state).prepareReadinessQueue(playbook, observed.revision, observed)).toBeUndefined();
        expect(new GenesisStateRepository(file).missionQueue(playbook)).toEqual([held]);
    });

    it("reselects within Playbook after a recorded source is restored and coalesces repeat observations", () => {
        const file = join(mkdtempSync(join(tmpdir(), "pbos-refresh-replan-")), "state.json");
        const state = new GenesisStateRepository(file);
        const sibling = { ...candidate, systemId: "OTHER-SYSTEM", missionId: "other-eligible" };
        state.saveMissionQueue([sibling], sibling.systemId);
        const service = new AutonomousBatchService(state);
        expect(service.prepareReadinessQueue(playbook, observed.revision, observed)?.missionId).toBe("048-canon-authority");
        const restored = { ...observed, revision: "2".repeat(40), blockers: [],
            sources: [{ path: "CODEX.md", contentLength: 5, sha256: "c".repeat(64) }] };
        expect(service.prepareReadinessQueue(playbook, restored.revision, restored)?.missionId).toBe("048-canon-journeys");
        const expected = state.missionQueue(playbook);
        const reopened = new GenesisStateRepository(file);
        expect(new AutonomousBatchService(reopened).prepareReadinessQueue(playbook, restored.revision, restored)?.missionId)
            .toBe("048-canon-journeys");
        expect(reopened.missionQueue(playbook)).toEqual(expected);
        expect(reopened.missionQueue(sibling.systemId)).toEqual([sibling]);
    });

    it("promotes design repair when a previously mapped route regresses and reverses it on restoration", () => {
        const file = join(mkdtempSync(join(tmpdir(), "pbos-refresh-design-")), "state.json");
        const service = new AutonomousBatchService(new GenesisStateRepository(file));
        const mappedRoute = { route: "/dashboard", implementationPath: "app/dashboard/page.tsx",
            canonStatus: "MAPPED" as const, designCanonIds: ["PGSL-007"] };
        const mapped = { ...observed, blockers: [], sources: [{ path: "CODEX.md", contentLength: 5, sha256: "c".repeat(64) }],
            routes: [mappedRoute], productJourneyIds: PLAYBOOK_REQUIRED_CANONICAL_JOURNEY_IDS,
            onboardingPathways: PLAYBOOK_CANONICAL_ONBOARDING_PATHWAYS.map(path => ({ ...path, status: "MISSING" })) };
        const previousNext = service.prepareReadinessQueue(playbook, mapped.revision, mapped);
        expect(previousNext?.missionId).toBe("048-phase-01-item-canonical-phase-definition-is-missing");
        const regressed = { ...mapped, revision: "2".repeat(40), routes: [{ ...mappedRoute, designCanonIds: [] }] };
        expect(service.prepareReadinessQueue(playbook, regressed.revision, regressed)?.missionId).toBe("048-canon-design");
        const persisted = new GenesisStateRepository(file);
        const regressedQueue = persisted.missionQueue(playbook);
        expect(regressedQueue.find(item => item.missionId === previousNext?.missionId)?.status).toBe("BLOCKED");
        expect(new AutonomousBatchService(persisted).prepareReadinessQueue(playbook, regressed.revision, regressed)?.missionId)
            .toBe("048-canon-design");
        expect(persisted.missionQueue(playbook)).toEqual(regressedQueue);
        const restored = { ...mapped, revision: "3".repeat(40) };
        expect(service.prepareReadinessQueue(playbook, restored.revision, restored)?.missionId).toBe(previousNext?.missionId);
    });

    it("preserves a hold recorded by another repository client after the planner read its inputs", () => {
        const file = join(mkdtempSync(join(tmpdir(), "pbos-refresh-race-")), "state.json");
        const state = new GenesisStateRepository(file);
        const otherClient = new GenesisStateRepository(file);
        state.saveMissionQueue([candidate], playbook);
        const prior = state.missionQueue(playbook);
        const held = { ...candidate, status: "BLOCKED" as const, executionBlocker: "Await reconciliation", blockedRunId: "other-run" };
        otherClient.saveMissionQueue([held], playbook);
        expect(() => new ProductionRuntimeService(state).reconcileQueue(playbook, [candidate], prior)).toThrow("Queue changed");
        expect(otherClient.missionQueue(playbook)).toEqual([held]);
    });

    it("refuses to create a Playbook queue without the exact-revision full-canon graph", () => {
        const state = new GenesisStateRepository(join(mkdtempSync(join(tmpdir(), "pbos-isolation-policy-")), "state.json"));
        expect(() => new AutonomousBatchService(state).prepareReadinessQueue("PLAYBOOK-SYSTEM-001", "abcdef1"))
            .toThrow("legacy static journey queue is disabled");
        expect(state.missionQueue("PLAYBOOK-SYSTEM-001")).toEqual([]);
    });

    it("persists at most ten authorized work packages and follows validation state", () => {
        const statePath = join(mkdtempSync(join(tmpdir(), "pbos-batch-")), "state.json");
        const state = new GenesisStateRepository(statePath);
        const service = new AutonomousBatchService(state);
        const blueprint = createPlaybookBlueprint();
        const workPackages = Array.from({ length: 12 }, (_, index) => ({ id: `wp-${index + 1}`, missionId: `m-${index + 1}`,
            title: `Package ${index + 1}`, acceptanceCriteria: [], validationRules: [], certificationRequirements: [], evidence: [] }));
        const plan = { planId: "plan", blueprintId: blueprint.blueprintId, repositoryRevision: "sha", blueprint,
            inspection: { repository: { owner: "sgwalton87", name: "playbook-platform", defaultBranch: "main" }, revision: "sha", findings: [], inspectedAt: new Date() },
            gaps: [], missions: [], workPackages, implementationPlan: [], status: "READY_FOR_APPROVAL" as const, blockers: [], generatedAt: new Date() };
        const batchId = service.beginBatch(session.system.systemId, session.sessionId, workPackages.slice(0, 10));
        service.packageStarted(batchId, session.system.systemId, session.sessionId, workPackages[0].id, workPackages[0].title);
        service.packageCompleted(batchId, session.system.systemId, session.sessionId, workPackages[0].id, workPackages[0].title);
        const batch = service.start(session, plan, 10, { number: 50, branch: "agent/batch", repository: "sgwalton87/playbook-platform",
            url: "https://github.com/sgwalton87/playbook-platform/pull/50" }, "run", batchId);
        expect(batch.workPackages).toHaveLength(10);
        expect(new GenesisStateRepository(statePath).autonomousBatches()[0].batchId).toBe(batch.batchId);
        expect(service.updateForValidation("run", "WAITING_FOR_INFRASTRUCTURE")?.state).toBe("WAITING_FOR_INFRASTRUCTURE");
        expect(service.updateForValidation("run", "REMEDIATION_PUSHED")?.state).toBe("REMEDIATING");
        expect(service.updateForValidation("run", "READY_FOR_CERTIFICATION")?.state).toBe("READY_FOR_CERTIFICATION");
        expect(state.batchTelemetry(batch.batchId).map(event => event.type)).toEqual(expect.arrayContaining([
            "BATCH_STARTED", "WORK_PACKAGE_QUEUED", "WORK_PACKAGE_STARTED", "WORK_PACKAGE_COMPLETED",
            "SECTION_COMPLETED", "VALIDATION_STARTED", "INFRASTRUCTURE_WAIT", "REMEDIATION_STARTED", "BATCH_READY_FOR_APPROVAL"
        ]));
    });

    it("rejects authorization above the ten-package governance ceiling", () => {
        const state = new GenesisStateRepository(join(mkdtempSync(join(tmpdir(), "pbos-batch-")), "state.json"));
        const service = new AutonomousBatchService(state);
        expect(() => service.start(session, {} as never, 11, {} as never, "run")).toThrow("between 1 and 10");
    });

    it("uses canon-derived mission planning when a Playbook canon graph is available", () => {
        const state = new GenesisStateRepository(join(mkdtempSync(join(tmpdir(), "pbos-canon-")), "state.json"));
        const service = new AutonomousBatchService(state);
        const graph = { schemaVersion: 1, repository: "sgwalton87/playbook-platform", revision: "abcdef1",
            sources: [{ path: "CODEX.md", contentLength: 1, sha256: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef" }],
            phases: Array.from({ length: 15 }, (_, index) => ({ phaseId: `PHASE-${String(index + 1).padStart(2, "0")}`,
                title: `Phase ${index + 1}`, completion: 100, incompleteItems: [] })),
            requirements: [{ requirementId: "CMP-01", requirement: "Compass", status: "IMPLEMENTED", sourcePath: "docs/INTELLIGENCE/PLAYBOOK_TRACEABILITY_MATRIX.md" }],
            routes: [{ route: "/dashboard", implementationPath: "app/dashboard/page.tsx", canonStatus: "MAPPED", designCanonIds: ["PGSL-007"] }],
            operatingSystems: [], onboardingPathways: [], productJourneyIds: [],
            blockers: [],
            certificationReady: true };
        service.prepareReadinessQueue("PLAYBOOK-SYSTEM-001", "abcdef1", graph as any);
        const items = state.missionQueue("PLAYBOOK-SYSTEM-001");
        expect(items.find(item => item.missionId === "048-canon-authority")).toBeTruthy();
        expect(items.find(item => item.missionId === "048-product-journeys")?.status).not.toBe("COMPLETE");
        expect(items.find(item => item.missionId === "048-web-staging")?.dependencies).toEqual(["048-product-journeys"]);
    });

    it("does not accept a partial journey list as a fallback planning authority", () => {
        const state = new GenesisStateRepository(join(mkdtempSync(join(tmpdir(), "pbos-fallback-canon-")), "state.json"));
        const service = new AutonomousBatchService(state);
        expect(() => service.prepareReadinessQueue("PLAYBOOK-SYSTEM-001", "abcdef1"))
            .toThrow("complete exact-revision canonical product graph");
    });

    it("replaces stale static readiness queue state when canon graph planning is available", () => {
        const state = new GenesisStateRepository(join(mkdtempSync(join(tmpdir(), "pbos-stale-readiness-")), "state.json"));
        state.saveMissionQueue([{
            missionId: "048-application-journey",
            systemId: "PLAYBOOK-SYSTEM-001",
            title: "legacy application journey",
            dependencies: [],
            status: "COMPLETE",
            rationale: "legacy static queue",
            approvalRequired: true,
            evidenceIds: ["legacy:evidence"]
        }, {
            missionId: "048-product-journeys",
            systemId: "PLAYBOOK-SYSTEM-001",
            title: "legacy aggregate",
            dependencies: [],
            status: "COMPLETE",
            rationale: "legacy static queue",
            approvalRequired: true,
            evidenceIds: ["legacy:evidence"]
        }], "PLAYBOOK-SYSTEM-001");

        const service = new AutonomousBatchService(state);
        const graph = {
            schemaVersion: 1,
            repository: "sgwalton87/playbook-platform",
            revision: "abcdef1",
            sources: [{ path: "CODEX.md", contentLength: 1, sha256: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef" }],
            phases: Array.from({ length: 15 }, (_, index) => ({
                phaseId: `PHASE-${String(index + 1).padStart(2, "0")}`,
                title: `Phase ${index + 1}`,
                completion: index === 0 ? 41 : 100,
                incompleteItems: index === 0 ? ["unfinished"] : []
            })),
            requirements: [{ requirementId: "CMP-01", requirement: "Compass", status: "IMPLEMENTED", sourcePath: "docs/INTELLIGENCE/PLAYBOOK_TRACEABILITY_MATRIX.md" }],
            routes: [{ route: "/dashboard", implementationPath: "app/dashboard/page.tsx", canonStatus: "MAPPED", designCanonIds: ["PGSL-007"] }],
            operatingSystems: [], onboardingPathways: [], productJourneyIds: [],
            blockers: ["PRODUCT_PHASE_INCOMPLETE:PHASE-01:41"],
            certificationReady: false
        };

        service.prepareReadinessQueue("PLAYBOOK-SYSTEM-001", "abcdef1", graph as any);
        const items = state.missionQueue("PLAYBOOK-SYSTEM-001");
        expect(items.find(item => item.missionId === "048-application-journey")).toBeUndefined();
        expect(items.find(item => item.missionId === "048-product-journeys")?.status).not.toBe("COMPLETE");
    });

    it("demotes stale COMPLETE mission status when dependent 048-domain packages are unresolved", () => {
        const state = new GenesisStateRepository(join(mkdtempSync(join(tmpdir(), "pbos-dependent-complete-")), "state.json"));
        const service = new AutonomousBatchService(state);
        const graph = {
            schemaVersion: 1,
            repository: "sgwalton87/playbook-platform",
            revision: "abcdef1",
            sources: [{ path: "CODEX.md", contentLength: 1,
                sha256: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef" }],
            phases: Array.from({ length: 15 }, (_, index) => ({
                phaseId: `PHASE-${String(index + 1).padStart(2, "0")}`,
                title: `Phase ${index + 1}`,
                completion: 100,
                incompleteItems: []
            })),
            requirements: [{ requirementId: "STORE-01",
                requirement: "Google Play store release readiness is incomplete",
                status: "MISSING",
                sourcePath: "docs/INTELLIGENCE/PLAYBOOK_TRACEABILITY_MATRIX.md" }],
            routes: [{ route: "/dashboard", implementationPath: "app/dashboard/page.tsx",
                canonStatus: "MAPPED", designCanonIds: ["PGSL-007"] }],
            operatingSystems: [], onboardingPathways: [], productJourneyIds: [],
            blockers: [],
            certificationReady: true
        };

        service.prepareReadinessQueue("PLAYBOOK-SYSTEM-001", "abcdef1", graph as any);

        const items = state.missionQueue("PLAYBOOK-SYSTEM-001");
        expect(items.find(item => item.missionId === "048-domain-store")?.status).toBe("BLOCKED");
        expect(items.find(item => item.missionId === "048-product-journeys")?.status).not.toBe("COMPLETE");
        expect(() => new ProductionRuntimeService(state)
            .updateMissionStatus("PLAYBOOK-SYSTEM-001", "048-product-journeys", "COMPLETE"))
            .toThrow("cannot complete before dependencies");
    });
});
