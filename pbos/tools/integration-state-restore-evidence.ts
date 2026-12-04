import { createHash } from "node:crypto";
import { openSync, fstatSync, closeSync, readFileSync } from "node:fs";
import { defaultIntegrationMigrations, type DurableIntegrationState } from "../integration";

const required = (name: string): string => {
    const value = process.env[name]?.trim();
    if (!value) throw new Error(`Required restore-evidence configuration is missing: ${name}`);
    return value;
};

const load = (path: string) => {
    const descriptor = openSync(path, "r");
    let bytes: Buffer;
    let stat;
    try {
        stat = fstatSync(descriptor, { bigint: true });
        if (!stat.isFile()) throw new Error("Expected a regular backup or restore file.");
        bytes = readFileSync(descriptor);
    } finally {
        closeSync(descriptor);
    }
    const state = JSON.parse(bytes.toString("utf8")) as DurableIntegrationState;
    if (!Number.isInteger(state.schemaVersion) || !Number.isSafeInteger(state.revision) || state.revision < 0 || !Array.isArray(state.tenants)) {
        throw new Error(`Invalid durable integration state: ${path}`);
    }
    return { bytes, state, device: stat.dev, inode: stat.ino };
};

function hasDistinctRecords(records: unknown, id: string): boolean {
    if (!Array.isArray(records) || records.length === 0) return false;
    const ids = records.map(record => record?.[id]);
    return ids.every(value => typeof value === "string" && value.trim()) && new Set(ids).size === ids.length;
}

const digest = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

export function verifyIntegrationStateRestore(): unknown {
    const source = load(required("PBOS_BACKUP_SOURCE_PATH"));
    const restored = load(required("PBOS_RESTORED_STATE_PATH"));
    if (source.device === restored.device && source.inode === restored.inode) {
        throw new Error("Backup and restored state must be distinct files.");
    }
    const organizationId = required("PBOS_RESTORE_ORGANIZATION_ID");
    const sourceDigest = digest(source.bytes);
    const restoredDigest = digest(restored.bytes);
    if (sourceDigest !== restoredDigest) throw new Error("Restored state digest does not match its immutable backup source.");
    const readable = defaultIntegrationMigrations().migrate(restored.state);
    const matches = readable.tenants.filter(item => item.organizationId === organizationId);
    if (matches.length !== 1) throw new Error("Expected exactly one restored tenant for the requested organization.");
    const [tenant] = matches;
    if (!hasDistinctRecords(tenant.connectors, "connectorId") || !hasDistinctRecords(tenant.domains, "registrationId")
        || !hasDistinctRecords(tenant.identities, "mappingId") || !hasDistinctRecords(tenant.events, "eventId")
        || !Array.isArray(tenant.revocations)) {
        throw new Error("Restored tenant state lacks required connector, domain, identity, or audit evidence.");
    }
    return { evidenceId: `PBOS-RESTORE-${organizationId}-001`, organizationId, sha256: restoredDigest,
        schemaVersion: restored.state.schemaVersion, revision: restored.state.revision,
        counts: { connectors: tenant.connectors.length, domains: tenant.domains.length,
            identities: tenant.identities.length, events: tenant.events.length, revocations: tenant.revocations.length },
        verifiedAt: new Date().toISOString() };
}

if (require.main === module) {
    try { process.stdout.write(`${JSON.stringify(verifyIntegrationStateRestore(), null, 2)}\n`); }
    catch (error) {
        process.stderr.write(`Integration state restore evidence failed: ${error instanceof Error ? error.message : String(error)}\n`);
        process.exitCode = 1;
    }
}
