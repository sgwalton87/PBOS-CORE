import { setTimeout as pause } from "node:timers/promises";
import type { NeonLeaseSql } from "./neon-fenced-lease-provider";
import { evidenceDelivery } from "./mission001-evidence";
import type { HostedExecutionDependencies, HostedExecutionLease } from "./hosted-approved-mission";

import candidate from "../../infra/mb03/mission-001-forward-candidate.json";
import { isNewTerminalExecution } from "./terminal-successor-admission";
import { forwardFence } from "./mission001-forward-fence";
import { expectedForwardClaim } from "./mission-forward-claim";
const rehearsalAttempt = "1de355a4-a25a-44bd-8086-ba546b5613b0";
const digest = /^(?!0{64})[0-9a-f]{64}$/;
const args = "$1::uuid,$2::text,$3::text,$4::text";

/** The issuer pins the signed package bytes in the reviewed admission row.
 * Resolve its manifest digest only after the observer binds the actual task. */
export async function enterMission001(db: NeonLeaseSql, input: {
    forwardDecision?: string; attempt: string; manifest: string; packageSha: string; execution: string; expiresAt: string;
}) {
    const { attempt, packageSha, execution, expiresAt } = input;
    const forward = input.forwardDecision !== undefined;
    if (forward) {
        expectedForwardClaim(attempt,input.forwardDecision);
        if (attempt===rehearsalAttempt || process.env.CLOUD_RUN_JOB!=="pbos-mb03-playbook-codex" ||
            !isNewTerminalExecution(execution) || execution===candidate.latestExecution) throw Error("A1_FORWARD_SCOPE");
    }
    const expires = Date.parse(expiresAt);
    if ((!forward && attempt !== rehearsalAttempt) || !digest.test(input.manifest) || !digest.test(packageSha) ||
        execution !== process.env.CLOUD_RUN_EXECUTION || execution.length > 63 ||
        (!forward && !/^pbos-mb03-playbook-rehearsal-[a-z0-9]+$/.test(execution)) || !Number.isFinite(expires))
        throw Error("A1_INPUT");
    // Reject roles able to self-issue, impersonate the observer or reset an entry.
    const allowed = ["binding_status","enter_once","entry_current","runtime_credentials","worker_current","submit_bytes","delivery"];
    if (forward) allowed.push("forward_fence");
    const access = await db.query(`WITH reachable AS (
        SELECT oid FROM pg_roles WHERE pg_has_role(current_user,oid,'MEMBER')
    ) SELECT has_schema_privilege(current_user,'mb03_a1','USAGE')
        AND NOT EXISTS (SELECT FROM reachable WHERE has_schema_privilege(oid,'mb03_a1','CREATE'))
        AND NOT EXISTS (SELECT FROM pg_class c CROSS JOIN reachable r WHERE c.relnamespace='mb03_a1'::regnamespace
          AND (c.relowner=r.oid OR has_any_column_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')
             OR has_table_privilege(r.oid,c.oid,'DELETE,TRUNCATE,TRIGGER')))
        AND NOT EXISTS (SELECT FROM pg_proc p CROSS JOIN reachable r WHERE p.pronamespace='mb03_a1'::regnamespace
          AND (p.proowner=r.oid OR has_function_privilege(r.oid,p.oid,'EXECUTE WITH GRANT OPTION')
            OR (has_function_privilege(r.oid,p.oid,'EXECUTE') AND NOT p.proname::text=ANY($1::text[]))))
        AND (SELECT count(*) FROM pg_proc WHERE pronamespace='mb03_a1'::regnamespace
          AND proname::text=ANY($1::text[]))=$2
        AND (SELECT count(*) FROM pg_proc WHERE pronamespace='mb03_a1'::regnamespace
          AND proname::text=ANY($1::text[]) AND has_function_privilege(current_user,oid,'EXECUTE'))=$2 AS ok`, [allowed,allowed.length]);
    if (access.rows.length !== 1 || access.rows[0].ok !== true) throw Error("A1_PRIVILEGES");
    let manifest: string;
    const deadline = Math.min(Date.now() + 30_000, expires);
    for (;;) {
        if (Date.now() >= deadline) throw Error("A1_BINDING_DEADLINE");
        const { rows } = await db.query("SELECT mb03_a1.binding_status($1::uuid,$2::text,$3::text) AS status",
            [attempt, packageSha, execution]);
        const status = rows.length === 1 ? rows[0].status : null;
        if (status === input.manifest) { manifest = input.manifest; break; }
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
    let active: (()=>Promise<boolean>)|undefined;
    let workerLease: HostedExecutionLease | undefined;
    const deliver = evidenceDelivery(db, token, manifest, execution, current, () => workerLease);
    let verifiedDelivery: Awaited<ReturnType<typeof deliver>> | undefined;
    async function preserve(value: unknown): Promise<string> {
        if (forward && !await workerCurrent()) throw Error("A1_FORWARD_FENCE");
        verifiedDelivery = await deliver(value);
        return verifiedDelivery.digest;
    }
    function evidenceGeneration(digest: string): string {
        if (!verifiedDelivery || digest !== verifiedDelivery.digest) throw Error("A1_DELIVERY_UNVERIFIED");
        return verifiedDelivery.generation;
    }
    async function workerCurrent() {
        if (!workerLease || (forward && !await active?.()) || !await current()) return false;
        try {
            const result = await db.query("SELECT mb03_a1.worker_current("+args+",$5::uuid,$6::uuid,$7::bigint) AS ok",
                [...params,token,workerLease.ownerId,workerLease.fencingToken.toString()]);
            if (result.rows.length !== 1 || result.rows[0].ok !== true) stopped = true;
        } catch { stopped = true; }
        return current();
    }
    // This capability is sent only to the independent storage service over
    // authenticated private ingress. A lost response stops later effects.
    function mutationProof() {
        if (stopped || !workerLease || execution !== process.env.CLOUD_RUN_EXECUTION || Date.now() >= expires)
            throw Error("A1_MUTATION_INACTIVE");
        return {entry: token as string, manifest, execution, owner: workerLease.ownerId,
            fence: workerLease.fencingToken.toString(), expires};
    }
    async function credentialRefs() {
        if (!await current()) throw Error("A1_CREDENTIAL_ENTRY");
        const result = await db.query("SELECT writer_ref,sandbox_ref FROM mb03_a1.runtime_credentials($1::uuid,$2)",
            [token,manifest]);
        const row = result.rows[0];
        if (result.rows.length !== 1 || !row || typeof row.writer_ref !== "string" || typeof row.sandbox_ref !== "string")
            throw Error("A1_CREDENTIAL_REFS");
        return {writer:row.writer_ref,sandbox:row.sandbox_ref};
    }
    return Object.freeze({current, credentialRefs, workerCurrent, preserve, evidenceGeneration, mutationProof,
        stop() { stopped = true; }, guard(base: HostedExecutionDependencies): HostedExecutionDependencies {
        if (forward) {
            if (active) throw Error("A1_FORWARD_ALREADY_BOUND");
            const pair=forwardFence(base,db,token as string,attempt,expiresAt,current,
                ()=>{stopped=true;},lease=>{workerLease=lease;});
            active=pair.active;
            return pair.dependencies;
        }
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
                nonce === attempt && mission === "MB03-MISSION-001" && repo === "sgwalton87/playbook-platform" &&
                expiry === expiresAt && await current() &&
                await base.recordApprovalNonce(nonce, mission, repo, expiry)
        };
    }});
}
