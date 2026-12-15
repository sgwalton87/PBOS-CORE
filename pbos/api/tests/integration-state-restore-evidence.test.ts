import { linkSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, onTestFinished } from "vitest";
import { verifyIntegrationStateRestore } from "../../tools/integration-state-restore-evidence";

const original = { ...process.env };
afterEach(() => { process.env = { ...original }; });

describe("CIP-047 integration state restore evidence", () => {
    it("requires byte-identical backup and semantic tenant evidence", () => {
        const root = mkdtempSync(join(tmpdir(), "pbos-restore-"));
        onTestFinished(() => rmSync(root, { recursive: true, force: true }));
        const source = join(root, "source.json");
        const restored = join(root, "restored.json");
        const value = { schemaVersion: 1, revision: 4, tenants: [{ organizationId: "PLAYBOOK-ORG-001",
            connectors: [{ connectorId: "c1" }], domains: [{ registrationId: "d1" }],
            identities: [{ mappingId: "i1" }], events: [{ eventId: "e1" }], revocations: [], idempotency: [] }] };
        writeFileSync(source, JSON.stringify(value));
        writeFileSync(restored, JSON.stringify(value));
        process.env.PBOS_BACKUP_SOURCE_PATH = source;
        process.env.PBOS_RESTORED_STATE_PATH = restored;
        process.env.PBOS_RESTORE_ORGANIZATION_ID = "PLAYBOOK-ORG-001";
        expect(verifyIntegrationStateRestore()).toMatchObject({ revision: 4,
            counts: { connectors: 1, domains: 1, identities: 1, events: 1 } });
        const alias = join(root, "alias.json");
        linkSync(source, alias);
        for (const sameFile of [source, alias]) {
            process.env.PBOS_RESTORED_STATE_PATH = sameFile;
            expect(() => verifyIntegrationStateRestore()).toThrow("distinct files");
        }
        process.env.PBOS_RESTORED_STATE_PATH = restored;
        writeFileSync(restored, `${JSON.stringify(value)}\n`);
        expect(() => verifyIntegrationStateRestore()).toThrow("digest does not match");
        for (const invalid of [
            { ...value, tenants: [...value.tenants, ...value.tenants] },
            { ...value, tenants: [{ ...value.tenants[0], connectors: "missing" }] },
            { ...value, tenants: [{ ...value.tenants[0], identities: [{}] }] },
            { ...value, tenants: [{ ...value.tenants[0], events: [{ eventId: "e1" }, { eventId: "e1" }] }] },
            { ...value, schemaVersion: 999 },
        ]) {
            writeFileSync(source, JSON.stringify(invalid));
            writeFileSync(restored, JSON.stringify(invalid));
            expect(() => verifyIntegrationStateRestore()).toThrow();
        }
        const legacy = { ...value, schemaVersion: 0 };
        for (const path of [source, restored]) writeFileSync(path, JSON.stringify(legacy));
        expect(verifyIntegrationStateRestore()).toMatchObject({ schemaVersion: 0, revision: 4 });
    });
});
