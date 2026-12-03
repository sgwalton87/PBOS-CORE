// Runs against a new PostgreSQL cluster on a private Unix socket, without a cloud connection.
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { NeonFencedLeaseProvider, type NeonLeaseSql } from "../pbos/production-runtime/neon-fenced-lease-provider";
import { NeonFencedMissionCheckpoint } from "../pbos/production-runtime/neon-fenced-mission-checkpoint";
import { NeonMissionApprovalNonceLedger } from "../pbos/production-runtime/neon-mission-approval-nonce-ledger";
import { rehearsalCheckpointMissionId } from "../pbos/production-runtime/hosted-approved-mission";
import { PLAYBOOK_REMOTE_REPOSITORY } from "../pbos/master-builder/playbook-remote-mission";

async function main() {
    const bin = process.env.MB03_TEST_PG_BIN || execFileSync("pg_config", ["--bindir"], { encoding: "utf8" }).trim();
    const root = mkdtempSync("/tmp/mb03-pg-");
    const data = join(root, "data");
    const env = { PATH: process.env.PATH, HOME: root, LC_ALL: "C" };
    const client = ["-X", "-qAt", "-v", "ON_ERROR_STOP=1", "-h", root, "-p", "5432", "-U", "fixture"];
    function psql(sql: string, db = "postgres", variables: string[] = []): Promise<string> {
        return new Promise((resolveQuery, reject) => {
            const proc = execFile("psql", [...client, "-d", db, ...variables], { env, timeout: 15000 }, (error, stdout) =>
                error ? reject(error) : resolveQuery(stdout.trim()));
            proc.stdin!.end(sql);
        });
    }
    function connection(db = "postgres"): NeonLeaseSql {
        return { async query<T extends Record<string, unknown>>(statement: string, params: readonly unknown[]) {
            const sql = statement.replace(/\$(\d+)/g, (_, index) => ":'p" + index + "'");
            const variables = params.flatMap((value, i) => ["-v", "p" + (i + 1) + "=" + String(value)]);
            const rows = await psql("SELECT row_to_json(r) FROM (" + sql + ") AS r;", db, variables);
            return { rows: rows ? rows.split("\n").map(line => JSON.parse(line) as T) : [] };
        } };
    }
    let started = false;
    try {
        execFileSync(join(bin, "initdb"), ["-D", data, "-U", "fixture", "--auth-local=trust", "--auth-host=reject",
            "--no-locale", "--encoding=UTF8"], { env, timeout: 60000 });
        execFileSync(join(bin, "pg_ctl"), ["-D", data, "-l", join(root, "server.log"), "-o",
            "-c listen_addresses='' -c unix_socket_permissions=0700 -k " + root + " -p 5432", "-w", "start"], { env });
        started = true;
        assert.equal(await psql("SHOW listen_addresses;"), "");
        // These two host-owned tables are prerequisites of the versioned runner migrations.
        await psql(`CREATE SCHEMA pbos_runner;
            CREATE TABLE pbos_runner.execution_lease(resource text PRIMARY KEY, owner_id uuid NOT NULL,
                fencing_token bigint NOT NULL, expires_at timestamptz NOT NULL, updated_at timestamptz NOT NULL);
            CREATE TABLE pbos_runner.mission_checkpoint(mission_id text PRIMARY KEY, repository text NOT NULL,
                lease_resource text NOT NULL, owner_id uuid NOT NULL, fencing_token bigint NOT NULL,
                state_version bigint NOT NULL, checkpoint_ciphertext bytea NOT NULL, updated_at timestamptz NOT NULL);`);
        for (const migration of ["mb03-fenced-execution-lease", "mb03-fenced-mission-checkpoint", "mb03-durable-mission-approval-nonce"]) {
            await psql(readFileSync(resolve("infra/neon", migration + ".sql"), "utf8"));
        }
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
        console.log(JSON.stringify({postgres: await psql("SHOW server_version;"), leaseContenders: 8, leaseWinners: 1,
            nonceContenders: 8, nonceWinners: 1, checkpointContenders: 2, checkpointWinners: 1,
            staleWriteRejected: true, restoredVersion: 2, restoredNonceReplayRejected: true,
            independentRehearsalCheckpoints: 2, rehearsalCheckpointReplayRejected: true}));
    } finally {
        if (started) execFileSync(join(bin, "pg_ctl"), ["-D", data, "-m", "fast", "-w", "stop"], { env });
        rmSync(root, {recursive: true, force: true});
    }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
