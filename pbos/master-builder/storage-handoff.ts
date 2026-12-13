import type { NeonLeaseSql } from "../production-runtime/neon-fenced-lease-provider";
import { createPublicKey, verify } from "node:crypto";
import { evidenceDigest, evidenceJson, evidenceSha256 } from "./remote-attestation";
import { verifyPreparedEvidence } from "./prepared-evidence";
import trust from "./mb03-storage-trust.json";

// Reviewed digest of provider_evidence_review.SCOPE, including both jobs' generations,
// principal, project, region, job, current and neighboring attempt. Drift requires review.
const scopeDigest = "ddcbb09859d8367cac0851251cd1be21d14f50a0b58702a54dc3041a1cdcc09c";
const reviewerId = 359396399;
type Role = "validator" | "reviewer";
interface Key { owner: string; publicKey: string; validFrom: string; validUntil: string }
type RecordData = Record<string, unknown>;

function check(ok: unknown, code: string): asserts ok {
    if (!ok) throw Error("STORAGE_HANDOFF_" + code);
}
function record(value: unknown): RecordData {
    check(value && typeof value === "object" && !Array.isArray(value), "FORMAT");
    return value as RecordData;
}
function instant(value: unknown) {
    check(typeof value === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{3})?Z$/.test(value), "TIME");
    const ms = Date.parse(value);
    check(Number.isFinite(ms) && new Date(ms).toISOString() ===
        (value.includes(".") ? value : value.replace("Z", ".000Z")), "TIME");
    return ms;
}
const hash = (value: unknown) => evidenceDigest(evidenceJson(value));
type KeySet = "keys" | "a1Keys";
function root(set: KeySet, role: Role, signedAt: number, now: number) {
    const key = (trust[set] as Partial<Record<Role,Key>> | undefined)?.[role];
    check(trust.version === 1 && key && typeof key.owner === "string" && key.owner.trim() === key.owner &&
        /^[a-zA-Z0-9:@._-]{1,128}$/.test(key.owner) && evidenceSha256(key.publicKey) && !/^0+$/.test(key.publicKey) &&
        !(trust.revoked as string[]).includes(key.publicKey), "TRUST");
    check(instant(key.validFrom) <= signedAt && signedAt <= now && now < instant(key.validUntil), "KEY_WINDOW");
    return key;
}
function pair(set: KeySet) {
    const now = Date.now();
    const first = root(set, "validator", now, now), second = root(set, "reviewer", now, now);
    check(first.publicKey !== second.publicKey && first.owner !== second.owner &&
        second.owner === "github:" + reviewerId, "SEPARATION");
    return {validator:first, reviewer:second};
}

export function requireStorageTrust() {
    pair("keys");
}

// #139 designates A1 custodians only. Neither verifier inherits the other's keys.
export function requireA1Trust() {
    const keys = pair("a1Keys");
    check(keys.validator.owner === "github:368415379", "VALIDATOR_OWNER");
    return keys;
}

function authenticate(role: Role, receipt: RecordData, expected: RecordData, now: number) {
    const { signature, ...payload } = receipt;
    check(evidenceJson(payload) === evidenceJson(expected) && typeof signature === "string" &&
        /^[a-f0-9]{128}$/.test(signature), "RECEIPT");
    const key = root("keys", role, instant(receipt.time), now);
    const publicKey = createPublicKey({format:"jwk",key:{kty:"OKP",crv:"Ed25519",
        x:Buffer.from(key.publicKey,"hex").toString("base64url")}});
    check(verify(null, Buffer.from("mb03.storage.v2/" + role + "/" + hash(payload)), publicKey,
        Buffer.from(signature,"hex")), "SIGNATURE");
    return key;
}

/** Supplied by the trusted admission host only. Never deserialize this interface from a packet.
 * claim must atomically consume a pre-authorized slot and reject duplicates across processes.
 * current must independently check the live grant including withdrawal and supersession.
 */
export interface StorageAdmission {
    load(valueSha256: string): Promise<{ body: string; proof: string }>;
    claim(binding: StorageBinding): Promise<boolean>;
    current(binding: StorageBinding): Promise<boolean>;
}
export type StorageBinding = Readonly<{
    packet: string; review: string; evidence: string; context: string; policy: string;
    execution: string; attempt: string; bucket: string; name: string; expires: number; trust: string;
}>;

function verifyBundle(body: string, proof: string, valueSha256: string): StorageBinding {
    // Canonical ASCII is the common Python/Node subset. No ambiguous duplicate keys or floats.
    check(typeof proof === "string" && proof.length <= 1100000 && /^[ -~]+$/.test(proof), "FORMAT");
    const bundle = record(JSON.parse(proof));
    const {packet, validator, reviewer} = bundle;
    check(proof === evidenceJson({packet,validator,reviewer}), "CANONICAL");
    const p = record(packet), v = record(validator), r = record(reviewer), scope = record(p.scope);
    const attempt = process.env.PBOS_REHEARSAL_STORAGE_ID;
    const execution = process.env.CLOUD_RUN_EXECUTION;
    check(hash(scope) === scopeDigest && attempt && scope.attempt === attempt && execution &&
        scope.job === process.env.CLOUD_RUN_JOB && scope.principal === process.env.PBOS_EXPECTED_RUNTIME_SERVICE_ACCOUNT,
        "SCOPE");
    check(evidenceSha256(p.evidence) && evidenceSha256(p.source) && evidenceSha256(p.context) &&
        evidenceSha256(p.policy) && Array.isArray(p.decisions) && p.decisions.length === 24 &&
        Array.isArray(p.media) && p.media.length === 5, "PACKET");
    const prepared = verifyPreparedEvidence(body, p.evidence);
    const artifact = JSON.parse(body);
    check(hash(artifact.value) === valueSha256, "VALUE");
    const target = record(p.decisions[7]);
    check(target.bucket === prepared.bucket && target.object === prepared.name &&
        target.permission === "storage.objects.create" && target.decision === "CAN_ACCESS" &&
        target.reason === "GRANTED", "DESTINATION");
    const now = Date.now(), expires = instant(p.expires), observed = instant(p.observed);
    const validation = instant(v.time), acceptance = instant(r.time);
    check(artifact.preparedAt <= observed && observed <= validation && validation <= acceptance &&
        acceptance <= now && now < expires && expires <= prepared.expiresAt, "WINDOW");
    const key = hash(packet);
    const first = authenticate("validator", v, {time:v.time,packet:key,verdict:"AUTHENTICATED_ALL_24_AND_5"}, now);
    check(Number.isSafeInteger(r.comment) && Number(r.comment) > 0, "COMMENT");
    const second = authenticate("reviewer", r, {time:r.time,packet:key,validator:hash(v),reviewer:reviewerId,
        issue:95,comment:r.comment,verdict:"ACCEPT_STORAGE_EVIDENCE"}, now);
    check(first.publicKey !== second.publicKey && first.owner !== second.owner &&
        second.owner === "github:" + reviewerId, "SEPARATION");
    return Object.freeze({packet:key,review:hash(r),evidence:p.evidence,context:p.context,policy:p.policy,
        execution,attempt,bucket:prepared.bucket,name:prepared.name,expires,trust:hash(trust)});
}

/** Signature verification is necessary but never sufficient. The host pins the complete
 * independently verified packet, original archive and exact live context before issuing a slot. */
export async function claimEvidence(value: unknown, host: StorageAdmission) {
    requireStorageTrust();
    const valueHash = hash(value);
    const { body, proof } = await host.load(valueHash);
    const binding = verifyBundle(body, proof, valueHash);
    const recheck = () => {
        check(hash(value) === valueHash && evidenceJson(verifyBundle(body, proof, valueHash)) ===
            evidenceJson(binding), "DRIFT");
    };
    check(await host.claim(binding) === true, "CLAIM");
    recheck();
    return Object.freeze({body, digest:binding.evidence, async beforePost() {
        check(await host.current(binding) === true, "WITHDRAWN");
        recheck();
    }});
}



/** Narrow database capability. No interface for provisioning, extending or rearming slots. */
export function storageAdmission(db: NeonLeaseSql, attempt: string, execution: string,
    entryCurrent?: () => Promise<boolean>): StorageAdmission {
    const slots = new Map<string,string>();
    async function checkSlot(binding: StorageBinding, consume: boolean) {
        const slot = slots.get(binding.evidence);
        if (!slot || binding.attempt !== attempt || binding.execution !== execution) return false;
        if (consume && entryCurrent && !await entryCurrent()) return false;
        const { rows } = await db.query(
            "SELECT mb03_storage.check_slot($1::uuid,$2::text,$3::boolean) AS ok",
            [slot, hash(binding), consume]);
        return rows.length === 1 && rows[0].ok === true && (!entryCurrent || await entryCurrent());
    }
    return {
        async load(value) {
            const {rows} = await db.query("SELECT * FROM mb03_storage.load_slot($1::uuid,$2::text,$3::text)",
                [attempt, execution, value]);
            const row = rows[0];
            check(rows.length === 1 && typeof row.slot === "string" && typeof row.body === "string" &&
                typeof row.proof === "string", "SLOT");
            slots.set(evidenceDigest(row.body), row.slot);
            return {body:row.body,proof:row.proof};
        },
        claim: binding => checkSlot(binding, true),
        current: binding => checkSlot(binding, false)
    };
}

/** A1 uses separate signing domains. An old media packet or review cannot
 * authorize an A1 operation. Trust roots still come only from the release. */
export function verifyA1Signature(role: Role, payload: RecordData, signature: unknown, at: number) {
    requireA1Trust();
    const now = Date.now();
    const key = root("a1Keys", role, at, now);
    const publicKey = createPublicKey({format:"jwk",key:{kty:"OKP",crv:"Ed25519",
        x:Buffer.from(key.publicKey,"hex").toString("base64url")}});
    check(typeof signature === "string" && /^[a-f0-9]{128}$/.test(signature) &&
        verify(null, a1SigningBytes(role,payload),publicKey,Buffer.from(signature,"hex")), "A1_SIGNATURE");
}
export function a1SigningBytes(role: Role, payload: RecordData) {
    return Buffer.from("mb03.storage.a1/" + role + "/" + hash(payload));
}
