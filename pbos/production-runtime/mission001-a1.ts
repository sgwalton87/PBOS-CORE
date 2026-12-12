import { setTimeout as pause } from "node:timers/promises";
import type { NeonLeaseSql } from "./neon-fenced-lease-provider";
import { evidenceDelivery } from "./mission001-evidence";
import type { HostedExecutionDependencies, HostedExecutionLease } from "./hosted-approved-mission";

const attempt = "1de355a4-a25a-44bd-8086-ba546b5613b0";
const digest = /^(?!0{64})[0-9a-f]{64}$/;
const args = "$1::uuid,$2::text,$3::text,$4::text";

/** The issuer pins the signed package bytes in the reviewed admission row.
 * Resolve its manifest digest only after the observer binds the actual task. */
export async function enterMission001(db: NeonLeaseSql, input: {
    attempt: string; packageSha: string; execution: string; expiresAt: string;
}) {
    const { packageSha, execution, expiresAt } = input;
    const expires = Date.parse(expiresAt);
    if (input.attempt !== attempt || !digest.test(packageSha) ||
        execution !== process.env.CLOUD_RUN_EXECUTION || execution.length > 63 ||
        !/^pbos-mb03-playbook-rehearsal-[a-z0-9]+$/.test(execution) || !Number.isFinite(expires))
        throw Error("A1_INPUT");
    // Reject roles able to self-issue, impersonate the observer or reset an entry.
    const access = await db.query(`SELECT
        has_schema_privilege(current_user,'mb03_a1','USAGE')
        AND NOT has_schema_privilege(current_user,'mb03_a1','CREATE')
        AND NOT has_any_column_privilege(current_user,'mb03_a1.admission','SELECT,INSERT,UPDATE,REFERENCES')
        AND NOT has_table_privilege(current_user,'mb03_a1.admission','DELETE,TRUNCATE,TRIGGER')
        AND NOT has_any_column_privilege(current_user,'mb03_a1.evidence','SELECT,INSERT,UPDATE,REFERENCES')
        AND NOT has_table_privilege(current_user,'mb03_a1.evidence','DELETE,TRUNCATE,TRIGGER')
        AND has_function_privilege(current_user,'mb03_a1.submit_bytes(uuid,uuid,bigint,text)','EXECUTE')
        AND has_function_privilege(current_user,'mb03_a1.delivery(uuid,text)','EXECUTE')
        AND NOT pg_has_role(current_user,c.relowner,'MEMBER')
        AND has_function_privilege(current_user,'mb03_a1.binding_status(uuid,text,text)','EXECUTE')
        AND has_function_privilege(current_user,'mb03_a1.enter_once(uuid,text,text,text)','EXECUTE')
        AND has_function_privilege(current_user,'mb03_a1.entry_current(uuid,text,text,text,uuid)','EXECUTE')
        AND NOT EXISTS (
            SELECT FROM pg_proc p WHERE p.pronamespace=c.relnamespace AND (
              pg_has_role(current_user,p.proowner,'MEMBER')
              OR has_function_privilege(current_user,p.oid,'EXECUTE WITH GRANT OPTION')
              OR (has_function_privilege(current_user,p.oid,'EXECUTE') AND p.oid NOT IN (
                'mb03_a1.submit_bytes(uuid,uuid,bigint,text)'::regprocedure,
                'mb03_a1.delivery(uuid,text)'::regprocedure,
                'mb03_a1.binding_status(uuid,text,text)'::regprocedure,
                'mb03_a1.enter_once(uuid,text,text,text)'::regprocedure,
                'mb03_a1.entry_current(uuid,text,text,text,uuid)'::regprocedure))))
        AS ok FROM pg_class c WHERE c.oid='mb03_a1.admission'::regclass`, []);
    if (access.rows.length !== 1 || access.rows[0].ok !== true) throw Error("A1_PRIVILEGES");
    let manifest: string;
    const deadline = Math.min(Date.now() + 30_000, expires);
    for (;;) {
        if (Date.now() >= deadline) throw Error("A1_BINDING_DEADLINE");
        const { rows } = await db.query("SELECT mb03_a1.binding_status($1::uuid,$2::text,$3::text) AS status",
            [attempt, packageSha, execution]);
        const status = rows.length === 1 ? rows[0].status : null;
        if (typeof status === "string" && digest.test(status)) { manifest = status; break; }
        if (status !== "pending") throw Error("A1_BINDING_DENIED");
        await pause(500);
    }
    if (Date.now() >= deadline) throw Error("A1_BINDING_DEADLINE");
    const params = [attempt, manifest, packageSha, execution];
    const { rows } = await db.query("SELECT mb03_a1.enter_once(" + args + ") AS entry", params);
    const token = rows.length === 1 ? rows[0].entry : null;
    if (typeof token !== "string" || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(token))
        throw Error("A1_ENTRY_DENIED");
    let stopped = false;
    async function current() {
        if (stopped) return false;
        try {
            const result = await db.query("SELECT mb03_a1.entry_current(" + args + ",$5::uuid) AS ok",
                [...params, token]);
            if (result.rows.length !== 1 || result.rows[0].ok !== true || Date.now() >= expires ||
                execution !== process.env.CLOUD_RUN_EXECUTION) stopped = true;
        } catch { stopped = true; }
        return !stopped;
    }
    if (Date.now() >= deadline || !await current()) throw Error("A1_ENTRY_INACTIVE");
    let workerLease: HostedExecutionLease | undefined;
    const preserve = evidenceDelivery(db, token, manifest, execution, current, () => workerLease);
    async function workerCurrent() {
        if (!workerLease || !await current()) return false;
        try {
            const result = await db.query("SELECT EXISTS(SELECT FROM pbos_runner.execution_lease WHERE resource=$1 " +
                "AND owner_id=$2::uuid AND fencing_token=$3::bigint AND expires_at>clock_timestamp()) AS ok",
                [workerLease.resource,workerLease.ownerId,workerLease.fencingToken.toString()]);
            if (result.rows.length !== 1 || result.rows[0].ok !== true) stopped = true;
        } catch { stopped = true; }
        return current();
    }
    return Object.freeze({current, workerCurrent, preserve, guard(base: HostedExecutionDependencies): HostedExecutionDependencies {
        return {
            // Release remains available after revocation.
            ...base,
            acquireFencedLease: async (resource, owner) => {
                if (!await current()) return null;
                const lease = await base.acquireFencedLease(resource, owner);
                if (lease && resource === "pbos:mission:sgwalton87/playbook-platform:MB03-MISSION-001:rehearsal:" + attempt)
                    workerLease = lease;
                return lease;
            },
            assertFencedLease: async lease => await base.assertFencedLease(lease) && await current(),
            renewFencedLease: async lease => await current() && await base.renewFencedLease(lease),
            recordApprovalNonce: async (nonce, mission, repo, expiry) =>
                nonce === attempt && expiry === expiresAt && await current() &&
                await base.recordApprovalNonce(nonce, mission, repo, expiry)
        };
    }});
}
