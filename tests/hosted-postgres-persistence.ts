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
import { CLEAN_REHEARSAL_NEON_DATABASE, HOSTED_NEON_DATABASE,
    verifyHostedNeonRehearsalReadiness, type CleanRehearsalNeonIdentity } from "../pbos/production-runtime/hosted-neon-readiness";
import { rehearsalCheckpointMissionId } from "../pbos/production-runtime/hosted-approved-mission";
import { PLAYBOOK_REMOTE_REPOSITORY } from "../pbos/master-builder/playbook-remote-mission";
import { assertProtectedForwardDurableLineage } from "../pbos/tools/mb03-protected-playbook-codex";
import { interruptedPlan } from "../pbos/production-runtime/hosted-plan-ready-inspection";
import candidate from "../infra/mb03/mission-001-forward-candidate.json";
import terminalReview from "../infra/mb03/mission-001-continuation-review.json";

async function main() {
    const bin = process.env.MB03_TEST_PG_BIN || execFileSync("pg_config", ["--bindir"], { encoding: "utf8" }).trim();
    const root = mkdtempSync("/tmp/mb03-pg-");
    const data = join(root, "data");
    const env = { PATH: process.env.PATH, HOME: root, LC_ALL: "C" };
    const client = ["-X", "-qAt", "-v", "ON_ERROR_STOP=1", "-h", root, "-p", "5432"];
    const migrations = resolve("infra/neon");
    function psql(sql: string, db = "postgres", variables: string[] = [], role = "fixture"): Promise<string> {
        return new Promise((resolveQuery, reject) => {
            const proc = execFile(join(bin, "psql"), [...client, "-U", role, "-d", db, ...variables],
                { cwd: migrations, env, timeout: 30000 }, (error, stdout) =>
                error ? reject(error) : resolveQuery(stdout.trim()));
            proc.stdin!.end(sql);
        });
    }
    function connection(db = "postgres", role = "fixture", readOnly = false, neonIdentity?: CleanRehearsalNeonIdentity): NeonLeaseSql {
        return { async query<T extends Record<string, unknown>>(statement: string, params: readonly unknown[]) {
            const sql = statement.replace(/\$(\d+)/g, (_, index) => ":'p" + index + "'");
            const variables = params.flatMap((value, i) => ["-v", "p" + (i + 1) + "=" + String(value)]);
            const query = "SELECT row_to_json(r) FROM (" + sql + ") AS r;";
            const setup = neonIdentity ? "SET LOCAL neon.branch_id = :'neon_branch';\nSET LOCAL neon.endpoint_id = :'neon_endpoint';\n" : "";
            if (neonIdentity) variables.push("-v", "neon_branch=" + neonIdentity.branch, "-v", "neon_endpoint=" + neonIdentity.endpoint);
            const rows = await psql(readOnly ? "BEGIN READ ONLY;\n" + setup + query + "\nCOMMIT;" : query, db, variables, role);
            return { rows: rows ? rows.split("\n").map(line => JSON.parse(line) as T) : [] };
        } };
    }
    const applyMigration = (name: string, db = "postgres") =>
        psql(readFileSync(join(migrations, name + ".sql"), "utf8"), db);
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
    async function verifyForwardLineage() {
        const database = "forward_lineage";
        await psql("CREATE DATABASE forward_lineage;");
        await installRunner(database);
        const db = connection(database);
        const readOnlyDb = connection(database, "fixture", true);
        const nonces = new NeonMissionApprovalNonceLedger(db);
        const d = terminalReview.decision;
        const expiresAt = new Date(Date.now() + 600_000).toISOString();
        const historicalNonces = [interruptedPlan.nonce, d.predecessorNonce, candidate.spentNonce];
        await assert.rejects(assertProtectedForwardDurableLineage(readOnlyDb), /FORWARD_NEON_LINEAGE/);
        for (const nonce of historicalNonces) {
            await assert.rejects(assertProtectedForwardDurableLineage(readOnlyDb), /FORWARD_NEON_LINEAGE/);
            assert.equal(await nonces.consume(nonce, d.missionId, d.repository, expiresAt), true);
        }
        await assertProtectedForwardDurableLineage(readOnlyDb);

        // UUID identity alone cannot prove the scope of any consumed parent.
        for (const nonce of historicalNonces) {
            for (const [mission, repository] of [["UNRELATED-MISSION", d.repository], [d.missionId, "fixture/unrelated"]]) {
                await psql("UPDATE pbos_runner.mission_approval_nonce SET mission_id=:'mission', repository=:'repository' WHERE nonce=:'nonce'::uuid;",
                    database, ["-v", "mission=" + mission, "-v", "repository=" + repository, "-v", "nonce=" + nonce]);
                await assert.rejects(assertProtectedForwardDurableLineage(readOnlyDb), /FORWARD_NEON_LINEAGE/);
            }
            await psql("UPDATE pbos_runner.mission_approval_nonce SET mission_id=:'mission', repository=:'repository' WHERE nonce=:'nonce'::uuid;",
                database, ["-v", "mission=" + d.missionId, "-v", "repository=" + d.repository, "-v", "nonce=" + nonce]);
            await assertProtectedForwardDurableLineage(readOnlyDb);
        }
        assert.equal(await nonces.consume(randomUUID(), d.missionId, d.repository, expiresAt), true);
        await assertProtectedForwardDurableLineage(readOnlyDb);

        // The checkpoint key is mission-wide: another repository must not make an occupied slot look clear.
        const repository = "fixture/unrelated";
        const leases = new NeonFencedLeaseProvider(db);
        const lease = await leases.acquire(`pbos:mission:${repository}:${d.missionId}`, randomUUID());
        assert.ok(lease);
        assert.equal(await new NeonFencedMissionCheckpoint(db).commit(lease, d.missionId, repository, 0n,
            Buffer.from("occupied forward mission checkpoint")), 1n);
        await leases.release(lease);
        await assert.rejects(assertProtectedForwardDurableLineage(readOnlyDb), /FORWARD_NEON_LINEAGE/);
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
        assert.equal(await ready(), false, "canonical state exists even though the rehearsal role cannot read it");
        await admin(`DROP TABLE pbos_runner.canonical_state;
            GRANT pbos_mb03_staging_executor TO ${role};`);
        assert.equal(await ready(), false);
        await admin(`REVOKE pbos_mb03_staging_executor FROM ${role};`);
        assert.equal(await ready(), true);
    }
    async function verifyCleanRehearsalDatabase() {
        const database = CLEAN_REHEARSAL_NEON_DATABASE;
        const sibling = HOSTED_NEON_DATABASE;
        const role = "pbos_mb03_rehearsal_executor";
        const stagingRole = "pbos_mb03_staging_executor";
        const owner = "pbos_runner_owner";
        const existingLogins = ["neon_service", "pbos_canon_archive_reader", stagingRole, owner];
        const identity = { branch: "br-blue-thunder-arwow6zx", endpoint: "ep-crimson-hall-arwa9ba2" };
        await psql(`DROP OWNED BY ${role};`, sibling);
        await psql(`DROP ROLE ${role};
            ALTER ROLE ${stagingRole} LOGIN;
            CREATE ROLE neon_service LOGIN;
            CREATE ROLE neon_superuser;
            CREATE ROLE pbos_canon_archive_reader LOGIN;
            CREATE ROLE ${owner} LOGIN CREATEROLE IN ROLE neon_superuser;
            ALTER DATABASE ${sibling} OWNER TO ${owner};`);
        await psql(`GRANT CONNECT ON DATABASE ${sibling} TO neon_superuser;`, "postgres", [], owner);
        await psql(`CREATE DATABASE ${database} OWNER ${owner} TEMPLATE template0 ALLOW_CONNECTIONS false;`);
        await psql(`CREATE TABLE pbos_runner.canonical_state (fixture text);
            INSERT INTO pbos_runner.canonical_state VALUES ('existing original');`, sibling);
        const originalOid = await psql(`SELECT oid FROM pg_database WHERE datname = '${sibling}';`);
        const cleanOid = await psql(`SELECT oid FROM pg_database WHERE datname = '${database}';`);
        const script = (name: string) => readFileSync(join(migrations, name + ".sql"), "utf8")
            .replace(/(?:16394|24576)::oid/g, pin => (pin === "16394::oid" ? originalOid : cleanOid) + "::oid");
        const stage = (sql: string, db: string, reportedIdentity = identity) => psql(
            "SET neon.branch_id = :'branch';\nSET neon.endpoint_id = :'endpoint';\n" + sql,
            db, ["-v", "branch=" + reportedIdentity.branch, "-v", "endpoint=" + reportedIdentity.endpoint], owner);
        const open = script("mb03-rehearsal-clean-open");
        const bootstrap = script("mb03-rehearsal-clean-bootstrap");
        await assert.rejects(stage(open, "postgres", { ...identity, branch: "br-other" }), /maintenance identity/);
        await psql("CREATE ROLE unreviewed_login LOGIN;");
        await assert.rejects(stage(open, "postgres"), /connection privileges|authorized login set/);
        await psql("DROP ROLE unreviewed_login;");
        const active = execFile(join(bin, "psql"), [...client, "-U", owner, "-d", sibling], { env, timeout: 10000 });
        const closed = new Promise<void>(resolveExit => active.once("close", () => resolveExit()));
        try {
            const online = new Promise<void>((resolveConnected, reject) => {
                active.stdout!.once("data", () => resolveConnected());
                active.once("error", reject);
                active.once("exit", () => reject(new Error("The existing login disconnected early")));
            });
            active.stdin!.write("SELECT 1;\n");
            await online;
            await assert.rejects(stage(open, "postgres"), /databases are in use/);
            assert.equal(active.exitCode, null);
        } finally {
            active.stdin!.end();
            await closed;
        }
        await assert.rejects(stage(open.replace("COMMIT;", "SELECT 1 / 0;\nCOMMIT;"), "postgres"), /division by zero/);
        assert.equal(await psql(`SELECT EXISTS (SELECT FROM pg_database d, aclexplode(d.datacl) a
            WHERE d.datname = '${sibling}' AND a.grantee = 0 AND a.privilege_type = 'CONNECT');`), "t");
        await assert.rejects(psql("SELECT 1;", database, [], owner), /not currently accepting connections/);
        await stage(open, "postgres");
        await assert.rejects(stage(open, "postgres"), /Unexpected clean database/);
        for (const login of existingLogins) assert.equal(await psql("SELECT 1;", sibling, [], login), "1");
        assert.equal(await psql(`SELECT EXISTS (SELECT FROM pg_database d, aclexplode(d.datacl) a
            WHERE d.datname = '${sibling}' AND a.grantee = 0 AND a.privilege_type = 'TEMPORARY');`), "t");
        await assert.rejects(psql("SELECT 1;", database, [], stagingRole), /permission denied for database/);
        await assert.rejects(stage(bootstrap, database, { ...identity, endpoint: "ep-other" }), /identity|endpoint/);
        await psql("CREATE SCHEMA pbos_runner;", database);
        await assert.rejects(stage(bootstrap, database), /runner schema or executor role already exists/);
        await psql("DROP SCHEMA pbos_runner;", database);
        await assert.rejects(stage(bootstrap.replace("COMMIT;", "SELECT 1 / 0;\nCOMMIT;"), database), /division by zero/);
        assert.equal(await psql(`SELECT to_regnamespace('pbos_runner') IS NULL AND to_regrole('${role}') IS NULL;`, database), "t");
        await stage(bootstrap, database);
        await assert.rejects(stage(bootstrap, database), /pre-existing|already|rehearsal role/i);
        assert.equal(await psql(`SELECT rolcanlogin FROM pg_roles WHERE rolname = '${role}';`), "f");
        await assert.rejects(psql("SELECT 1;", database, [], role), /is not permitted to log in/);
        // A synthetic LOGIN on this private Unix socket exercises the runtime's actual permissions.
        await psql(`ALTER ROLE ${role} LOGIN;`);
        const grantRehearsalRole = () => applyMigration("mb03-rehearsal-executor-grants", database);
        const ready = (expected = identity) => verifyHostedNeonRehearsalReadiness(connection(database, role, true, identity), database, role, expected);
        assert.equal(await ready(), true);
        assert.equal(await ready({ ...identity, branch: "br-other" }), false);
        assert.equal(await ready({ ...identity, endpoint: "ep-other" }), false);
        assert.equal(await verifyHostedNeonRehearsalReadiness(connection(database, role, true), database, role, identity), false);
        assert.equal(await verifyHostedNeonRehearsalReadiness(connection(database, role, true), database, role), false);
        await assert.rejects(psql("SELECT 1;", sibling, [], role), /permission denied for database/);
        await assert.rejects(psql("SELECT 1;", database, [], stagingRole), /permission denied for database/);

        for (const [permission, target, grantee] of [["CONNECT", database, "PUBLIC"],
            ["CONNECT", sibling, "PUBLIC"], ["CONNECT", database, stagingRole], ["CONNECT", sibling, role], ["TEMP", database, role]]) {
            await psql(`GRANT ${permission} ON DATABASE ${target} TO ${grantee};`);
            assert.equal(await ready(), false, `${permission} on ${target} to ${grantee}`);
            await assert.rejects(grantRehearsalRole(), /clean rehearsal database isolation/);
            await psql(`REVOKE ${permission} ON DATABASE ${target} FROM ${grantee};`);
            assert.equal(await ready(), true);
        }

        const state = new NeonDisposableGenesisState(connection(database, role, true),
            "mb03-rehearsal-fe459ed7-a16f-408f-b870-64db012dd8f0");
        const authorityId = "e33dc788-dc62-4b86-a26a-21e54ac20d58";
        assert.equal(await state.matchesBinding("2f48068fc89fd278cf4f932ac4ea3cd9ec4e9e2990a330cf78d7551b33ccb47d", authorityId), true);
        assert.equal(await state.matchesBinding("4f5883b268e6408d9e9070427400b6f88faddd147b27ade2203b624b36d0ddf4", authorityId), false);
        assert.equal(await psql(`SELECT oid FROM pg_database WHERE datname = '${sibling}';`), originalOid);
        assert.equal(await psql("SELECT fixture FROM pbos_runner.canonical_state;", sibling), "existing original");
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
        await assert.rejects(leases.release(first), /Fenced lease release was not confirmed\./);
        assert.equal(await leases.assert(next), true);
        await assert.rejects(checkpoints.commit(first, mission, repo, 1n, Buffer.from("stale")), /stale or missing fenced lease/);
        const finalBytes = Buffer.from("second disposable checkpoint");
        assert.equal(await checkpoints.commit(next, mission, repo, 1n, finalBytes), 2n);
        await leases.release(next);

        const dump = join(root, "runner.sql");
        execFileSync(join(bin, "pg_dump"), ["-h", root, "-p", "5432", "-U", "fixture", "-d", "postgres",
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
        await verifyForwardLineage();
        await verifyRehearsalRole();
        await verifyCleanRehearsalDatabase();
        console.log(JSON.stringify({postgres: await psql("SHOW server_version;"), leaseContenders: 8, leaseWinners: 1,
            nonceContenders: 8, nonceWinners: 1, checkpointContenders: 2, checkpointWinners: 1,
            staleWriteRejected: true, restoredVersion: 2, restoredNonceReplayRejected: true,
            forwardLineageScopeVerified: true, forwardMissionCheckpointSlotEnforced: true,
            independentRehearsalCheckpoints: 2, rehearsalCheckpointReplayRejected: true,
            restrictedRehearsalRoleVerified: true, cleanRehearsalDatabaseIsolationVerified: true,
            cleanRehearsalBootstrapVerified: true, originalRehearsalLoginsPreserved: true}));
    } finally {
        if (started) execFileSync(join(bin, "pg_ctl"), ["-D", data, "-m", "fast", "-w", "stop"], { env });
        rmSync(root, {recursive: true, force: true});
    }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
