import type { HostedExecutionDependencies, HostedExecutionLease } from "./hosted-approved-mission";
import type { NeonLeaseSql } from "./neon-fenced-lease-provider";

export const forwardResource = "pbos:mission:sgwalton87/playbook-platform:MB03-MISSION-001";

// The existing mission database remains authoritative. Only the new signed
// attempt is also fenced in the isolated admission ledger. Neither a failed
// second commit nor an ambiguous response permits replay of the first.
export function forwardFence(base:HostedExecutionDependencies, db:NeonLeaseSql,
    entry:string, nonce:string, expiresAt:string, current:()=>Promise<boolean>,
    stop:()=>void, bind:(lease:HostedExecutionLease)=>void) {
    let primary:HostedExecutionLease|undefined;
    let isolated:HostedExecutionLease|undefined;
    let acquiring=false, consuming=false, consumed=false, released=false;
    const matches=(lease:HostedExecutionLease)=>primary && !released &&
        lease.resource===forwardResource && lease.ownerId===primary.ownerId &&
        lease.fencingToken===primary.fencingToken;
    async function local(action:"acquire"|"check"|"renew"|"consume"|"release", owner:string) {
        const result=await db.query("SELECT mb03_a1.forward_fence($1::uuid,$2,$3::uuid,$4::bigint)::text AS token",
            [entry,action,owner,isolated?.fencingToken.toString()??null]);
        const token=result.rows[0]?.token;
        if (result.rows.length!==1 || typeof token!=="string" || !/^[1-9][0-9]*$/.test(token) ||
            (isolated && token!==isolated.fencingToken.toString())) throw Error("A1_FORWARD_FENCE_"+action.toUpperCase());
        return BigInt(token);
    }
    async function release(lease:HostedExecutionLease) {
        if (!matches(lease)) throw Error("A1_FORWARD_RELEASE_SCOPE");
        released=true;
        stop();
        try {
            if (isolated) await local("release",lease.ownerId);
        } finally {
            await base.releaseFencedLease(lease);
        }
    }
    async function check(lease:HostedExecutionLease,renew=false) {
        try {
            if (!matches(lease) || !isolated || !await current() ||
                !await (renew?base.renewFencedLease(lease):base.assertFencedLease(lease))) throw Error();
            await local(renew?"renew":"check",lease.ownerId);
            if (!matches(lease) || !await current()) throw Error();
            return true;
        } catch { stop(); return false; }
    }
    return {
        active:async()=>!!primary && consumed && await check(primary),
        dependencies:{
            ...base,
            async acquireFencedLease(resource,owner) {
                if (resource!==forwardResource || acquiring) return null;
                acquiring=true;
                if (!await current()) return null;
                const lease=await base.acquireFencedLease(resource,owner);
                if (!lease) return null;
                primary=lease;
                if (!matches(lease) || lease.ownerId!==owner || lease.fencingToken<1n) {
                    stop(); throw Error("A1_FORWARD_LEASE_SCOPE");
                }
                try {
                    if (!await current()) throw Error("A1_FORWARD_EXPIRED");
                    isolated={...lease,fencingToken:await local("acquire",owner)};
                    if (!await check(lease)) throw Error("A1_FORWARD_LEASE_LOST");
                    bind(isolated);
                    return lease;
                } catch (e) { await release(lease); throw e; }
            },
            assertFencedLease:lease=>check(lease),
            renewFencedLease:lease=>check(lease,true),
            releaseFencedLease:release,
            async recordApprovalNonce(id,mission,repo,end) {
                if (consuming || !primary || !isolated || id!==nonce || mission!=="MB03-MISSION-001" ||
                    repo!=="sgwalton87/playbook-platform" || end!==expiresAt) return false;
                consuming=true;
                try {
                    if (!await check(primary) || !await base.recordApprovalNonce(id,mission,repo,end) ||
                        !await check(primary)) throw Error("A1_FORWARD_NONCE");
                    await local("consume",primary.ownerId);
                    consumed=await check(primary);
                    return consumed;
                } catch (error) { stop(); throw error; }
            }
        } satisfies HostedExecutionDependencies
    };
}
