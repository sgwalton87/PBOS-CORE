import { spawn } from "child_process";
import { existsSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { describe, expect, it, onTestFinished } from "vitest";
import { BuildAuthorityService } from "../../autonomous-authority";
import { GenesisStateRepository, JsonStateStore, OperatorIdentityService, PersistentAuthorityLedger, PersistentBuildGrantRegistry } from "../index";

describe("durable Genesis state and operator identity", () => {
    it("authenticates operators and detects approval tampering", () => {
        const path = join(mkdtempSync(join(tmpdir(), "pbos-identity-")), "operators.json");
        const service = new OperatorIdentityService(path);
        const enrolled = service.enroll("ORG-001", "Viveca", "a-secure-operator-credential");
        const operator = service.authenticate(enrolled.operator.operatorId, enrolled.credential);
        const approval = service.approve(operator, "ISSUE_BUILD_GRANT", "BULLETPROOF-SYSTEM-001");
        expect(service.verify(approval, "ISSUE_BUILD_GRANT", "BULLETPROOF-SYSTEM-001")).toBe(true);
        expect(service.verify({ ...approval, resource: "PLAYBOOK-SYSTEM-001" }, "ISSUE_BUILD_GRANT", "PLAYBOOK-SYSTEM-001")).toBe(false);
    });

    it("reopens the delegated grant, admits an in-scope decision and persists the hold on invalid policy", () => {
        const root = mkdtempSync(join(tmpdir(), "pbos-disposable-authority-"));
        onTestFinished(() => rmSync(root, { recursive: true, force: true }));
        const path = join(root, "state.json");
        const open = () => {
            const state = new GenesisStateRepository(path);
            const grants = new PersistentBuildGrantRegistry(state);
            return { state, grants, service: new BuildAuthorityService(grants, new PersistentAuthorityLedger(state)) };
        };
        const first = open();
        const grant = first.service.issue({ systemId: "fixture-system", repository: "fixture/repo", branchPattern: "fixture/*",
            mode: "DELEGATED_AUTONOMY", allowedActions: ["RUN_VALIDATION"], maximumRisk: "LOW",
            issuedBy: "fixture-owner", issuanceApprovalId: "fixture-approval", durationMinutes: 5 });
        const request = { grantId: grant.grantId, systemId: grant.systemId, repository: grant.repository, branch: "fixture/check",
            action: "RUN_VALIDATION" as const, risk: "LOW" as const, requestedAt: new Date() };
        const reopened = open();
        expect(reopened.grants.activeForSystem(grant.systemId, new Date(grant.issuedAt.getTime() - 1))).toEqual([]);
        expect(reopened.service.authorize(request)).toMatchObject({ allowed: true });
        reopened.state.saveGrant({ ...grant, mode: "UNKNOWN" as never });
        expect(open().service.authorize(request)).toMatchObject({ allowed: false, reason: expect.stringMatching(/invalid policy/) });
        expect(open().service.audit(grant.grantId).map(record => record.decision.allowed)).toEqual([true, false]);
    });

    it("observes grant revocation across authority-service processes", () => {
        const path = join(mkdtempSync(join(tmpdir(), "pbos-state-")), "state.json");
        const stateA = new GenesisStateRepository(path);
        const serviceA = new BuildAuthorityService(new PersistentBuildGrantRegistry(stateA), new PersistentAuthorityLedger(stateA));
        const grant = serviceA.issue({ systemId: "BULLETPROOF-SYSTEM-001", repository: "vycoywalton/bulletproof-beneficiary-registry",
            branchPattern: "agent/*", mode: "DELEGATED_AUTONOMY", allowedActions: ["INSPECT_REPOSITORY"], maximumRisk: "LOW",
            issuedBy: "operator", issuanceApprovalId: "signed-approval", durationMinutes: 60 });
        const serviceB = new BuildAuthorityService(new PersistentBuildGrantRegistry(new GenesisStateRepository(path)), new PersistentAuthorityLedger(new GenesisStateRepository(path)));
        serviceA.revoke(grant.grantId, "Operator revoked cross-process grant.");
        expect(serviceB.authorize({ grantId: grant.grantId, systemId: grant.systemId, repository: grant.repository,
            branch: "agent/audit", action: "INSPECT_REPOSITORY", risk: "LOW", requestedAt: new Date() }).allowed).toBe(false);
    });

    it("recovers a stale state lock before applying an atomic update", () => {
        const path = join(mkdtempSync(join(tmpdir(), "pbos-state-lock-")), "state.json");
        const lock = `${path}.lock`;
        writeFileSync(lock, "orphaned\n");
        const old = new Date(Date.now() - 31_000); utimesSync(lock, old, old);
        const store = new JsonStateStore(path, () => ({ count: 0 }));
        expect(store.update(current => ({ count: current.count + 1 }))).toEqual({ count: 1 });
        expect(existsSync(lock)).toBe(false);
    });

    it("accepts a mounted disposable snapshot only in explicit read-only remote mode", () => {
        const path = join(mkdtempSync(join(tmpdir(), "pbos-remote-state-")), "state.json");
        const authority = "01234567-89ab-4def-8abc-0123456789ab";
        writeFileSync(path, JSON.stringify({
            disposableNamespace: "mb03-remote-readiness",
            disposableAuthorityId: authority,
            disposablePlacement: ["operator-host", "/operator/state.json", "1", "2"],
            systems: [], blueprints: [], sessions: [], grants: [], audit: []
        }) + "\n", { mode: 0o644 });
        const mounted = new GenesisStateRepository(path, "mb03-remote-readiness", { readOnlyRemote: true });
        mounted.assertDisposableAuthority(authority);
        expect(() => new GenesisStateRepository(path, "mb03-remote-readiness")).toThrow();
    });

    it("waits for a live cross-process state writer instead of abandoning the mission", async () => {
        const path = join(mkdtempSync(join(tmpdir(), "pbos-state-contention-")), "state.json");
        const lock = `${path}.lock`;
        writeFileSync(lock, "active-writer\n", { mode: 0o600 });
        const releaser = spawn(process.execPath, ["-e",
            "setTimeout(() => require('fs').unlinkSync(process.argv[1]), 100)", lock], { stdio: "ignore" });
        const released = new Promise<void>((resolve, reject) => {
            releaser.once("error", reject);
            releaser.once("exit", code => code === 0 ? resolve() : reject(new Error(`lock releaser exited ${code}`)));
        });
        const store = new JsonStateStore(path, () => ({ count: 0 }));
        expect(store.update(current => ({ count: current.count + 1 }))).toEqual({ count: 1 });
        await released;
        expect(existsSync(lock)).toBe(false);
    });
});
