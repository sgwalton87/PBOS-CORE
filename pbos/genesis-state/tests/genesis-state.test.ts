import { execFile, spawn } from "child_process";
import { existsSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "fs";
import { promisify } from "node:util";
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

    it("preserves the first revocation across retries, stale writes and separately issued grants", () => {
        const root = mkdtempSync(join(tmpdir(), "pbos-grant-retirement-"));
        onTestFinished(() => rmSync(root, { recursive: true, force: true }));
        const open = () => {
            const state = new GenesisStateRepository(join(root, "state.json"));
            const registry = new PersistentBuildGrantRegistry(state);
            return { registry, service: new BuildAuthorityService(registry, new PersistentAuthorityLedger(state)) };
        };
        const first = open();
        const policy = { systemId: "fixture", repository: "fixture/app", branchPattern: "test/*",
            mode: "READ_ONLY" as const, allowedActions: ["INSPECT_REPOSITORY" as const], maximumRisk: "LOW" as const,
            issuedBy: "fixture-operator", issuanceApprovalId: "original-approval", durationMinutes: 5 };
        const grant = first.service.issue(policy);
        const retired = open().service.revoke(grant.grantId, "End of original scope");
        expect(first.service.revoke(grant.grantId, "Duplicate delivery")).toEqual(retired);
        expect(() => first.registry.update(grant)).toThrow("Cannot reopen");
        const reopened = open();
        expect(reopened.registry.get(grant.grantId)).toEqual(retired);
        const renewed = reopened.service.issue({ ...policy, issuanceApprovalId: "separate-approval", repository: "fixture/next" });
        expect(renewed.grantId).not.toBe(grant.grantId);
        expect(open().registry.activeForSystem("fixture").map(record => record.grantId)).toEqual([renewed.grantId]);
        const action = { systemId: "fixture", branch: "test/check", action: "INSPECT_REPOSITORY" as const,
            risk: "LOW" as const, requestedAt: new Date(), repository: "fixture/next" };
        expect(open().service.authorize({ ...action, grantId: grant.grantId }).allowed).toBe(false);
        expect(open().service.authorize({ ...action, grantId: renewed.grantId }).allowed).toBe(true);
    });

    it("returns the same original revocation to competing independent processes", async () => {
        const root = mkdtempSync(join(tmpdir(), "pbos-revoke-race-"));
        onTestFinished(() => rmSync(root, { recursive: true, force: true }));
        const path = join(root, "state.json");
        const registry = new PersistentBuildGrantRegistry(new GenesisStateRepository(path));
        const grant = new BuildAuthorityService(registry).issue({ systemId: "fixture", repository: "fixture/repo",
            branchPattern: "test/*", mode: "READ_ONLY", allowedActions: ["INSPECT_REPOSITORY"], maximumRisk: "LOW",
            issuedBy: "fixture-operator", issuanceApprovalId: "fixture-approval", durationMinutes: 5 });
        const child = `
          const { GenesisStateRepository, PersistentBuildGrantRegistry } = require("./pbos/genesis-state");
          const { BuildAuthorityService } = require("./pbos/autonomous-authority");
          const [file, id, reason] = process.argv.slice(1);
          const service = new BuildAuthorityService(new PersistentBuildGrantRegistry(new GenesisStateRepository(file)));
          process.stdout.write(JSON.stringify(service.revoke(id, reason)));
        `;
        const decisions = await Promise.all(["fixture A", "fixture B"].map(async reason => {
            const { stdout } = await promisify(execFile)(process.execPath,
                ["--require", "tsx/cjs", "-e", child, path, grant.grantId, reason]);
            return JSON.parse(stdout);
        }));
        expect(decisions[0]).toEqual(decisions[1]);
        expect(["fixture A", "fixture B"]).toContain(decisions[0].revocationReason);
        expect(JSON.parse(JSON.stringify(registry.get(grant.grantId)))).toEqual(decisions[0]);
    }, 15_000);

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
