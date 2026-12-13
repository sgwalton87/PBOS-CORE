/** Standalone Cloud Run job, with its own identity, reviewed read-only mounts and DB login. */
import { createPrivateKey, createPublicKey, sign, type KeyObject } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as pause } from "node:timers/promises";
import { evidenceDigest, evidenceJson, ed25519PublicPemFingerprint } from "../../../pbos/master-builder/remote-attestation";
import { requireA1Trust } from "../../../pbos/master-builder/storage-handoff";
import type { NeonLeaseSql } from "../../../pbos/production-runtime/neon-fenced-lease-provider";
import { privateDb, verifyHostDbRole } from "./host-db";
import { googleWorkloadToken, timeLeft } from "./google-identity";
import { publicationScope, publishOne, verifyPublisherInputs, type Publisher } from "./publisher";
import { objectCredential, publisherPrincipal, writerPrincipal } from "./publisher-credential";

const publisherRole = (forward:boolean) => forward ? "mb03_a1_publisher" : "mb03_a1_rehearsal_publisher";
const functions = ["publisher_ready", "publisher_context", "claim_bytes",
    "begin_upload", "archive_response", "complete_bytes"];

function check(ok: unknown, reason: string): asserts ok {
    if (!ok) throw Error("A1_PUBLISHER_" + reason);
}

type Inputs = Pick<Publisher,"manifest"|"packageBytes"|"operatorPublicPem"|"trust"|"rule">;
interface Mounted {
    inputs: Inputs;
    key: KeyObject;
    deadline: number;
}

// Fixed mount names make the boundary inspectable in the job specification.
// No untrusted request, release packet or worker data selects a path or key.
const root = "/var/run/mb03-a1-publisher";
function mounted(name: string, maxSize: number) {
    const bytes = readFileSync(root + "/" + name);
    check(bytes.length > 0 && bytes.length <= maxSize, "MOUNT_SIZE");
    return bytes;
}

export function loadPublisherContext(read: (name: string, limit: number) => Buffer = mounted): Mounted {
    const {manifest, rule, policy} = JSON.parse(read("approval.json",16_384).toString("utf8"));
    const operatorPublicPem = read("operator-public.pem",2048).toString("utf8");
    const providerPem = read("provider-public.pem",2048).toString("utf8");
    const packageBytes=read("package.json",1_048_576);
    const {attempt, forward}=publicationScope(packageBytes);
    const expected = {schema:"mb03.a1.publisher-policy.v1",attempt,publisherPrincipal,writerPrincipal,
        databaseRole:publisherRole(forward),operatorKeySha256:ed25519PublicPemFingerprint(operatorPublicPem),
        providerKeySha256:ed25519PublicPemFingerprint(providerPem),authorityId:policy.authorityId,
        providerId:policy.providerId,isolationProfile:policy.isolationProfile};
    check(evidenceJson(policy) === evidenceJson(expected) && evidenceDigest(evidenceJson(expected)) === rule.policySha &&
        typeof policy.authorityId === "string" && /^[\w.:-]{1,128}$/.test(policy.authorityId) &&
        typeof policy.providerId === "string" && /^[\w.:-]{1,128}$/.test(policy.providerId) &&
        /^[a-f0-9]{64}$/.test(policy.isolationProfile), "POLICY");
    const inputs = {manifest,rule,operatorPublicPem,packageBytes,
        trust:{authorityId:policy.authorityId,providerId:policy.providerId,
            publicKey:createPublicKey(providerPem),isolationProfile:policy.isolationProfile}};
    const {fileExpiry} = verifyPublisherInputs(inputs);
    const key = createPrivateKey(read("validator.pem",4096));
    const reviewer = verifyValidatorKey(key).reviewer;
    const publicHex = (k: KeyObject) => Buffer.from(k.export({format:"jwk"}).x!, "base64url").toString("hex");
    check(new Set([publicHex(createPublicKey(key)), publicHex(createPublicKey(operatorPublicPem)),
        publicHex(inputs.trust.publicKey), reviewer.publicKey]).size === 4, "KEY_SEPARATION");
    return {inputs,key,deadline:Math.min(fileExpiry,rule.expires)};
}

export function verifyValidatorKey(key: KeyObject) {
    const keys = requireA1Trust();
    const publicX = createPublicKey(key).export({format:"jwk"}).x;
    check(key.asymmetricKeyType === "ed25519" && key.type === "private" && publicX &&
        Buffer.from(publicX,"base64url").toString("hex") === keys.validator.publicKey, "VALIDATOR_IDENTITY");
    return keys;
}

type Context = {execution:string|null; startedMs:number|null; cutoff:number; sent:boolean; candidate:boolean; claimed:boolean};
async function readContext(db: NeonLeaseSql, inputs: Inputs, expectedPackage: string) {
    const result = await db.query("SELECT * FROM mb03_a1.publisher_context($1::text,$2::text,$3::text)",
        [inputs.manifest, expectedPackage, inputs.rule.policySha]);
    check(result.rows.length === 1, "ADMISSION");
    const {execution,started_ms,cutoff_ms,sent,candidate,claimed} = result.rows[0];
    const millis = (v: unknown): number => {
        check((typeof v === "number" || typeof v === "string" && /^[1-9]\d*$/.test(v)) &&
            Number.isSafeInteger(Number(v)), "CONTEXT");
        return Number(v);
    };
    const cutoff = millis(cutoff_ms), startedMs = started_ms === null ? null : millis(started_ms);
    check((execution === null || typeof execution === "string" && execution.length <= 63 &&
        (publicationScope(inputs.packageBytes).forward?/^pbos-mb03-playbook-codex-[a-z0-9]+$/:/^pbos-mb03-playbook-rehearsal-[a-z0-9]+$/).test(execution)) && typeof sent === "boolean" &&
        typeof candidate === "boolean" && typeof claimed === "boolean" && Date.now() < cutoff, "CONTEXT");
    return {execution,startedMs,cutoff,sent,candidate,claimed} satisfies Context;
}

export async function runPublisher(mount: Mounted, db: NeonLeaseSql, request?: typeof fetch) {
    const {inputs,key,deadline} = mount;
    const {fileExpiry} = verifyPublisherInputs(inputs);
    verifyValidatorKey(key);
    check(Number.isSafeInteger(deadline) && deadline <= fileExpiry && deadline <= inputs.rule.expires, "DEADLINE");
    await verifyHostDbRole(db,functions);
    await googleWorkloadToken(publisherPrincipal,deadline,request);
    const packageSha = evidenceDigest(inputs.packageBytes);
    const context = () => readContext(db, inputs, packageSha);
    let current: Context;
    for (;;) {
        timeLeft(deadline);
        current = await context();
        check(!current.claimed, "SPENT");
        if (current.candidate) break;
        if (!current.sent) {
            const heartbeat = await db.query("SELECT mb03_a1.publisher_ready($1::text) AS ok", [inputs.manifest]);
            // A zero result can be a legitimate concurrent send. Re-read the same
            // admission, never create or replace it.
            check(heartbeat.rows.length === 1 && (heartbeat.rows[0].ok === true || (await context()).sent),
                "NOT_READY");
        }
        await pause(timeLeft(Math.min(deadline,current.cutoff), 1000));
    }
    const {execution,startedMs,cutoff} = current;
    check(execution && startedMs && current.sent && Date.now() >= startedMs, "BOUND_EXECUTION");
    async function active() {
        const row = await context();
        return row.execution === execution && row.startedMs === startedMs && row.cutoff === cutoff &&
            row.sent && row.candidate && Date.now() < Math.min(deadline,cutoff);
    }
    const digest = await publishOne({...inputs,db,execution,upload:request,executionStartedAt:startedMs,
        authorize: async (manifest, pkg, run, policy) => manifest === inputs.manifest && pkg === packageSha &&
            run === execution && policy === inputs.rule.policySha && await active(),
        token: (value, end, signal) => objectCredential(value,Math.min(end,cutoff),signal,active,request,publicationScope(inputs.packageBytes).forward),
        retain: async (record,ticket,value) => {
            const saved = await db.query("SELECT mb03_a1.archive_response($1::uuid,$2::text,$3::text) AS ref",
                [ticket,value,record]);
            check(saved.rows.length === 1 && typeof saved.rows[0].ref === "string", "ARCHIVE");
            return saved.rows[0].ref;
        },
        sign: async bytes => {
            check(await active(), "WITHDRAWN");
            verifyValidatorKey(key);
            return sign(null,bytes,key).toString("hex");
        }});
    check(digest !== null, "SPENT");
    return digest;
}

if (require.main === module) {
    (async () => {
        const ctx = loadPublisherContext();
        const {forward}=publicationScope(ctx.inputs.packageBytes);
        const db = await privateDb(mounted("database-url",8192).toString("utf8").trim(),publisherRole(forward),ctx.deadline,forward);
        await runPublisher(ctx,db);
        console.log("A1_PUBLISHER_RECEIPT_STORED");
    })().catch(error => {
        const code = error instanceof Error ? error.message : "";
        console.error(/^(?:A1_[A-Z0-9_]+|STORAGE_HANDOFF_[A-Z_]+)$/.test(code) ? code : "A1_PUBLISHER_STOPPED");
        process.exitCode = 1;
    });
}
