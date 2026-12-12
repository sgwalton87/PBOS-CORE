import { setTimeout as pause } from "node:timers/promises";
import { evidenceDigest, evidenceJson } from "../master-builder/remote-attestation";
import { prepareHostedEvidence, verifyPreparedEvidence } from "../master-builder/prepared-evidence";
import { verifyA1Signature } from "../master-builder/storage-handoff";
import type { NeonLeaseSql } from "./neon-fenced-lease-provider";
import type { HostedExecutionLease } from "./hosted-approved-mission";

export type A1Receipt = {
    schema: "mb03.a1.delivery.v1"; manifest: string; execution: string; digest: string;
    bucket: string; name: string; generation: string; recordedAt: number; reference: string;
};

export function evidenceDelivery(db: NeonLeaseSql, entry: string, manifest: string,
    execution: string, current: () => Promise<boolean>, activeLease: () => HostedExecutionLease | undefined) {
    let submitted = false;
    return async (value: unknown): Promise<string> => {
        const lease = activeLease();
        if (submitted || !lease || !await current()) throw Error("A1_DELIVERY_UNAVAILABLE");
        const prepared = prepareHostedEvidence(value);
        const artifact = JSON.parse(prepared.body);
        const worker = artifact.value;
        const deadline = Math.min(prepared.expiresAt, Date.parse(worker?.binding?.deadline));
        if (worker?.schema !== "pbos.mb03.hosted-remote-worker.v1" ||
            worker.binding?.fence !== lease.ownerId || artifact.execution !== execution ||
            !Number.isFinite(deadline) || Date.now() >= deadline) throw Error("A1_DELIVERY_SCOPE");
        submitted = true;
        const {rows} = await db.query(
            "SELECT mb03_a1.submit_bytes($1::uuid,$2::uuid,$3::bigint,$4::text) AS digest",
            [entry,lease.ownerId,lease.fencingToken.toString(),prepared.body]);
        if (rows.length !== 1 || rows[0].digest !== prepared.digest) throw Error("A1_SUBMISSION");
        while (Date.now() < deadline) {
            const result = await db.query("SELECT mb03_a1.delivery($1::uuid,$2::text) AS receipt",
                [entry, prepared.digest]);
            const raw = result.rows.length === 1 ? result.rows[0].receipt : null;
            if (raw === "pending") { await pause(250); continue; }
            if (typeof raw !== "string" || raw.length > 4096) throw Error("A1_DELIVERY_DENIED");
            const {signature, ...payload} = JSON.parse(raw);
            const {generation, recordedAt, reference} = payload;
            const expected: A1Receipt = {schema:"mb03.a1.delivery.v1",manifest,execution,digest:prepared.digest,
                bucket:prepared.bucket,name:prepared.name,generation,recordedAt,reference};
            if (typeof generation !== "string" || !/^[1-9][0-9]*$/.test(generation) ||
                typeof reference !== "string" || !/^[0-9a-f]{64}$/.test(reference) || /^0+$/.test(reference) ||
                !Number.isSafeInteger(recordedAt) || recordedAt < artifact.preparedAt ||
                raw !== evidenceJson({...expected,signature}) || !await current() || Date.now() >= deadline ||
                evidenceDigest(evidenceJson(value)) !== evidenceDigest(evidenceJson(worker))) throw Error("A1_RECEIPT");
            verifyA1Signature("validator",expected,signature,recordedAt);
            verifyPreparedEvidence(prepared.body,prepared.digest);
            return prepared.digest;
        }
        throw Error("A1_DELIVERY_EXPIRED");
    };
}
