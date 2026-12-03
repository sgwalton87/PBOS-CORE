// Runs against a new PostgreSQL cluster on a private Unix socket, without a cloud connection.
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { NeonFencedLeaseProvider, type NeonLeaseSql } from "../pbos/production-runtime/neon-fenced-lease-provider";
import { NeonFencedMissionCheckpoint } from "../pbos/production-runtime/neon-fenced-mission-checkpoint";
import { NeonMissionApprovalNonceLedger } from "../pbos/production-runtime/neon-mission-approval-nonce-ledger";
import { NeonDisposableGenesisState } from "../pbos/production-runtime/neon-disposable-genesis-state";
import { verifyHostedNeonRehearsalReadiness } from "../pbos/production-runtime/hosted-neon-readiness";
import { rehearsalCheckpointMissionId } from "../pbos/production-runtime/hosted-approved-mission";
import { PLAYBOOK_REMOTE_REPOSITORY } from "../pbos/master-builder/playbook-remote-mission";

async function main() {
    const bin = process.env.MB03_TEST_PG_BIN || execFileSync("pg_config", ["--bindir"], { encoding: "utf8" }).trim();
    const root = mkdtempSync("/tmp/mb03-pg-");
    const data = join(root, "data");
    const env = { PATH: process.env.PATH, HOME: root, LC_ALL: "C" };
    const client = ["-X", "-qAt", "-v", "ON_ERROR_STOP=1", "-h", root, "-p", "5432"];
    function psql(sql: string, db = "postgres", variables: string[] = [], role = "fixture"): Promise<string> {
        return new Promise((resolveQuery, reject) => {
            const proc = execFile("psql", [...client, "-U", role, "-d", db, ...variables], { env, timeout: 15000 }, (error, stdout) =>
                error ? reject(error) : resolveQuery(stdout.trim()));
            proc.stdin!.end(sql);
        });
    }
    function connection(db = "postgres", role = "fixture", readOnly = false): NeonLeaseSql {
        return { async query<T extends Record<string, unknown>>(statement: string, params: readonly unknown[]) {
            const sql = statement.replace(/\$(\d+)/g, (_, index) => ":'p" + index + "'");
            const variables = params.flatMap((value, i) => ["-v", "p" + (i + 1) + "=" + String(value)]);
            const query = "SELECT row_to_json(r) FROM (" + sql + ") AS r;";
            const rows = await psql(readOnly ? "BEGIN READ ONLY;\n" + query + "\nCOMMIT;" : query, db, variables, role);
            return { rows: rows ? rows.split("\n").map(line => JSON.parse(line) as T) : [] };
        } };
    }
    const applyMigration = (name: string, db = "postgres") =>
        psql(readFileSync(resolve("infra/neon", name + ".sql"), "utf8"), db);
    async function installRunner(db = "postgres") {
        // These host-owned tables are prerequisites of the versioned runner migrations.
        await psql(`CREATE SCHEMA pbos_runner;
            CREATE TABLE pbos_runner.execution_lease(resource text PRIMARY KEY, owner_id uuid NOT NULL,
                fencing_token bigint NOT NULL, expires_at timestamptz NOT NULL, updated_at timestamptz NOT NULL);
            CREATE TABLE pbos_runner.mission_checkpoint(mission_id text PRIMARY KEY, repository text NOT NULL,
                lease_resource text NOT NULL, owner_id uuid NOT NULL, fencing_token bigint NOT NULL,
                state_version bigint NOT NULL, checkpoint_ciphertext bytea NOT NULL, updated_at timestamptz NOT NULL);`, db);
        for (const migration of ["mb03-fenced-execution-lease", "mb03-fenced-mission-checkpoint", "mb03-durable-mission-approval-nonce"]) {
            await applyMigration(migration, db);
        }
    }
    async function verifyRehearsalRole() {
        const database = "pbos_runner";
        const role = "pbos_mb03_rehearsal_executor";
        await psql("CREATE DATABASE pbos_runner;");
        await psql("CREATE ROLE pbos_mb03_staging_executor; CREATE ROLE pbos_mb03_rehearsal_executor LOGIN;");
        await installRunner(database);
        await applyMigration("mb03-disposable-genesis-state", database);
        await applyMigration("mb03-disposable-genesis-state-inspection-v2", database);
        const admin = (query: string) => psql(query, database);
        const asRehearsal = (query: string) => psql(query, database, [], role);
        const db = connection(database, role);
        const readOnlyDb = connection(database, role, true);
        const ready = () => verifyHostedNeonRehearsalReadiness(readOnlyDb, database, role);
        await applyMigration("mb03-rehearsal-executor-grants", database);
        assert.equal(await ready(), true);
        assert.equal(await verifyHostedNeonRehearsalReadiness(db, database, role), false);
        assert.equal(await verifyHostedNeonRehearsalReadiness(readOnlyDb, database, "pbos_mb03_staging_executor"), false);

        // Extra table or column grants must stop admission even if the reviewed grants still exist.
        for (const permission of ["SELECT ON pbos_runner.mission_approval_nonce",
            "SELECT (mission_id) ON pbos_runner.mission_approval_nonce",
            "REFERENCES (nonce) ON pbos_runner.mission_approval_nonce"]) {
            await admin(`GRANT ${permission} TO ${role};`);
            assert.equal(await ready(), false, permission);
            await admin(`REVOKE ${permission} FROM ${role};`);
            // PostgreSQL can revoke matching column ACLs together with a table grant.
            await admin(`GRANT SELECT (nonce) ON pbos_runner.mission_approval_nonce TO ${role};`);
            assert.equal(await ready(), true);
        }
        await admin(`GRANT UPDATE (state_version) ON pbos_runner.mission_checkpoint TO ${role} WITH GRANT OPTION;`);
        assert.equal(await ready(), false, "column grant option on checkpoint");
        await admin(`REVOKE GRANT OPTION FOR UPDATE (state_version) ON pbos_runner.mission_checkpoint FROM ${role};`);
        assert.equal(await ready(), true);

        const routeId = randomUUID();
        const namespace = "mb03-rehearsal-" + routeId;
        const statePin = "a".repeat(64);
        const authorityId = randomUUID();
        const state = new NeonDisposableGenesisState(db, namespace);
        await new NeonDisposableGenesisState(connection(database), namespace).initialize(statePin, authorityId);
        assert.equal(await state.matchesBinding(statePin, authorityId), true);
        assert.equal(await state.matchesBinding(statePin, randomUUID()), false);
        assert.equal(await new NeonDisposableGenesisState(db, "mb03-rehearsal-" + randomUUID()).matchesBinding(statePin, authorityId), false);
        await assert.rejects(state.initialize(statePin, authorityId), /permission denied/);
        await assert.rejects(asRehearsal("SELECT * FROM pbos_runner.mb03_disposable_namespace;"), /permission denied/);
        await assert.rejects(asRehearsal("DELETE FROM pbos_runner.mission_approval_nonce;"), /permission denied/);

        const leases = new NeonFencedLeaseProvider(db);
        const nonces = new NeonMissionApprovalNonceLedger(db);
        const checkpoints = new NeonFencedMissionCheckpoint(db);
        const expiresAt = new Date(Date.now() + 600_000).toISOString();
        const missionKey = rehearsalCheckpointMissionId(routeId);
        const resource = `pbos:mission:${PLAYBOOK_REMOTE_REPOSITORY}:${missionKey}`;
        const lease = await leases.acquire(resource, randomUUID());
        assert.ok(lease);
        assert.equal(await leases.assert(lease), true);
        assert.equal(await leases.renew(lease), true);
        assert.equal(await nonces.consume(routeId, "MB03-MISSION-001", PLAYBOOK_REMOTE_REPOSITORY, expiresAt), true);
        assert.equal(await nonces.consume(routeId, "MB03-MISSION-001", PLAYBOOK_REMOTE_REPOSITORY, expiresAt), false);
        assert.equal(await checkpoints.commit(lease, missionKey, PLAYBOOK_REMOTE_REPOSITORY, 0n, Buffer.from("fixture")), 1n);
        await leases.release(lease);
        assert.equal(await leases.assert(lease), false);

        await admin(`REVOKE EXECUTE ON FUNCTION pbos_runner.inspect_mb03_disposable_namespace(text) FROM ${role};`);
        assert.equal(await ready(), false);
        await applyMigration("mb03-rehearsal-executor-grants", database);
        await admin(`REVOKE UPDATE ON pbos_runner.mission_checkpoint FROM ${role};`);
        assert.equal(await ready(), false);
        await applyMigration("mb03-rehearsal-executor-grants", database);
        await admin(`REVOKE SELECT (nonce) ON pbos_runner.mission_approval_nonce FROM ${role};`);
        assert.equal(await ready(), false);
        await assert.rejects(nonces.consume(randomUUID(), "MB03-MISSION-001", PLAYBOOK_REMOTE_REPOSITORY, expiresAt),
            /permission denied/);
        await applyMigration("mb03-rehearsal-executor-grants", database);
        await admin(`GRANT DELETE ON pbos_runner.mission_approval_nonce TO ${role};`);
        assert.equal(await ready(), false);
        await admin(`REVOKE DELETE ON pbos_runner.mission_approval_nonce FROM ${role};
            CREATE TABLE pbos_runner.canonical_state (fixture text);`);
        await assert.rejects(applyMigration("mb03-rehearsal-executor-grants", database), /without canonical state/);
        await assert.rejects(asRehearsal("SELECT * FROM pbos_runner.canonical_state;"), /permission denied/);
        await admin(`GRANT SELECT (fixture) ON pbos_runner.canonical_state TO ${role};`);
        assert.equal(await ready(), false);
        await admin(`REVOKE SELECT (fixture) ON pbos_runner.canonical_state FROM ${role};
            GRANT pbos_mb03_staging_executor TO ${role};`);
        assert.equal(await ready(), false);
        await admin(`REVOKE pbos_mb03_staging_executor FROM ${role};`);
        assert.equal(await ready(), true);
    }
    let started = false;
    try {
        execFileSync(join(bin, "initdb"), ["-D", data, "-U", "fixture", "--auth-local=trust", "--auth-host=reject",
            "--no-locale", "--encoding=UTF8"], { env, timeout: 60000 });
        execFileSync(join(bin, "pg_ctl"), ["-D", data, "-l", join(root, "server.log"), "-o",
            "-c listen_addresses='' -c unix_socket_permissions=0700 -k " + root + " -p 5432", "-w", "start"], { env });
        started = true;
        assert.equal(await psql("SHOW listen_addresses;"), "");
        await installRunner();
        const db = connection();
        const leases = new NeonFencedLeaseProvider(db);
        const checkpoints = new NeonFencedMissionCheckpoint(db);
        const nonces = new NeonMissionApprovalNonceLedger(db);
        const mission = "FIXTURE-001";
        const repo = "fixture/disposable";
        const resource = "pbos:mission:" + repo + ":" + mission;
        const attempts = await Promise.all(Array.from({ length: 8 }, () => leases.acquire(resource, randomUUID())));
        const winners = attempts.filter(lease => lease !== null);
        assert.equal(winners.length, 1);
        const first = winners[0]!;
        const expiresAt = new Date(Date.now() + 600000).toISOString();
        const nonce = randomUUID();
        const accepted = await Promise.all(Array.from({ length: 8 }, () => nonces.consume(nonce, mission, repo, expiresAt)));
        assert.equal(accepted.filter(Boolean).length, 1);
        const bytes = Buffer.from("first disposable checkpoint");
        const commits = await Promise.allSettled([0, 1].map(() => checkpoints.commit(first, mission, repo, 0n, bytes)));
        assert.equal(commits.filter(result => result.status === "fulfilled" && result.value === 1n).length, 1);
        assert.equal(commits.filter(result => result.status === "rejected" && /checkpoint version conflict/.test(String(result.reason))).length, 1);
        await leases.release(first);
        const next = await leases.acquire(resource, randomUUID());
        assert.ok(next && next.fencingToken > first.fencingToken);
        assert.equal(await leases.renew(first), false);
        await leases.release(first);
        assert.equal(await leases.assert(next), true);
        await assert.rejects(checkpoints.commit(first, mission, repo, 1n, Buffer.from("stale")), /stale or missing fenced lease/);
        const finalBytes = Buffer.from("second disposable checkpoint");
        assert.equal(await checkpoints.commit(next, mission, repo, 1n, finalBytes), 2n);
        await leases.release(next);

        const dump = join(root, "runner.sql");
        execFileSync("pg_dump", ["-h", root, "-p", "5432", "-U", "fixture", "-d", "postgres",
            "--schema=pbos_runner", "--no-owner", "-f", dump], { env });
        await psql("CREATE DATABASE restored;");
        await psql(readFileSync(dump, "utf8"), "restored");
        const restored = connection("restored");
        assert.equal(await new NeonMissionApprovalNonceLedger(restored).consume(nonce, mission, repo, expiresAt), false);
        assert.equal(await new NeonFencedLeaseProvider(restored).assert(next), false);
        const checkpointQuery = "SELECT state_version || ':' || encode(checkpoint_ciphertext,'hex') FROM pbos_runner.mission_checkpoint;";
        assert.equal(await psql(checkpointQuery, "restored"), "2:" + finalBytes.toString("hex"));
        assert.equal(await psql(checkpointQuery), await psql(checkpointQuery, "restored"));

        const [missionKey, firstRehearsal, secondRehearsal] = [
            "MB03-MISSION-001", rehearsalCheckpointMissionId(randomUUID()), rehearsalCheckpointMissionId(randomUUID())
        ];
        for (const key of [missionKey, firstRehearsal, secondRehearsal]) {
            const lease = await leases.acquire(`pbos:mission:${PLAYBOOK_REMOTE_REPOSITORY}:${key}`, randomUUID());
            assert.ok(lease);
            const ciphertext = Buffer.from(key);
            assert.equal(await checkpoints.commit(lease, key, PLAYBOOK_REMOTE_REPOSITORY, 0n, ciphertext), 1n);
            await assert.rejects(checkpoints.commit(lease, key, PLAYBOOK_REMOTE_REPOSITORY, 0n, ciphertext), /checkpoint version conflict/);
            await leases.release(lease);
        }
        assert.equal(await psql(
            "SELECT state_version || ':' || convert_from(checkpoint_ciphertext,'UTF8') FROM pbos_runner.mission_checkpoint " +
            "WHERE mission_id = 'MB03-MISSION-001';"), "1:MB03-MISSION-001");
        await verifyRehearsalRole();
        console.log(JSON.stringify({postgres: await psql("SHOW server_version;"), leaseContenders: 8, leaseWinners: 1,
            nonceContenders: 8, nonceWinners: 1, checkpointContenders: 2, checkpointWinners: 1,
            staleWriteRejected: true, restoredVersion: 2, restoredNonceReplayRejected: true,
            independentRehearsalCheckpoints: 2, rehearsalCheckpointReplayRejected: true,
            restrictedRehearsalRoleVerified: true}));
    } finally {
        if (started) execFileSync(join(bin, "pg_ctl"), ["-D", data, "-m", "fast", "-w", "stop"], { env });
        rmSync(root, {recursive: true, force: true});
    }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
