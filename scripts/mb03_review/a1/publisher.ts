/** Called only by the independent publisher host. All provider effects are single-shot. */
import {attempt, ackDrill} from "./rehearsal-target";
import { oneShotFetch } from "../../../pbos/master-builder/one-shot-fetch.cjs";
import { createHash } from "node:crypto";
import type { NeonLeaseSql } from "../../../pbos/production-runtime/neon-fenced-lease-provider";
import type { A1Receipt } from "../../../pbos/production-runtime/mission001-evidence";
import { validateProtectedRehearsalFile, type ProtectedRehearsalFile } from "../../../pbos/tools/mb03-mission-package";
import { a1SigningBytes, verifyA1Signature } from "../../../pbos/master-builder/storage-handoff";
import { evidenceDigest, evidenceJson, remoteKeyFingerprint } from "../../../pbos/master-builder/remote-attestation";
import { verifyProvision, verifyRemoteReturn, verifyRemoteDisposal,
    type RemoteWorkerTrust } from "../../../pbos/master-builder/trusted-remote-worker";
import {forwardPackage} from "./forward-package";
import routes from "../../../pbos/genesis-state/mb03-storage-routes.json";

export {attempt};
export const bucket = routes.rehearsalBucket;
export const evidencePrefix = "rehearsals/" + attempt + "/evidence";
const sha = /^(?!0{64})[0-9a-f]{64}$/;

export interface Publisher {
    db: NeonLeaseSql;
    upload?: typeof fetch;
    // All context must come from the authenticated admission service, never the submitted row.
    manifest: string;
    execution: string;
    executionStartedAt: number;
    packageBytes: Buffer;
    operatorPublicPem: string;
    trust: Pick<RemoteWorkerTrust,"authorityId"|"providerId"|"publicKey"|"isolationProfile">;
    rule: { policySha: string; issued: number; expires: number; signature: string };
    // Recheck custodian and executive decisions, observed job, cost, revocation and exact credential.
    authorize(manifest: string, packageSha: string, execution: string, policySha: string): Promise<boolean>;
    token(digest: string, deadline: number, signal: AbortSignal): Promise<{value: string; expires: number}>;
    sign(bytes: Buffer): Promise<string>;
    // Persist original provider metadata privately and return the archive reference hash.
    retain(record: string, ticket: string, digest: string): Promise<string>;
}

function check(ok: unknown): asserts ok {
    if (!ok) throw Error("A1_PUBLISHER_DENIED");
}

/** Verify only values available before dispatch. An unassigned execution is never signed. */
export function publicationScope(bytes:Buffer) {
    const raw=JSON.parse(bytes.toString("utf8"));
    return raw.payload?.schema==="pbos.hosted-forward-continuation.v1" ?
        {forward:true,attempt:raw.payload.nonce,bucket:routes.missionBucket,evidencePrefix:"synthetic/evidence",job:"pbos-mb03-playbook-codex"} :
        {forward:false,attempt,bucket,evidencePrefix,job:routes.rehearsalJob};
}
export function verifyPublisherInputs(host: Pick<Publisher,"trust"|"rule"|"packageBytes"|"operatorPublicPem"|"manifest">) {
    const {trust, manifest, rule: {policySha, issued, expires, signature}} = host;
    check(sha.test(manifest) && sha.test(policySha) && Buffer.isBuffer(host.packageBytes) &&
        host.packageBytes.length > 0 && host.packageBytes.length <= 1_048_576);
    const scope=publicationScope(host.packageBytes);
    const file=scope.forward?forwardPackage(host.packageBytes,host.operatorPublicPem,manifest,Date.now()):
        JSON.parse(host.packageBytes.toString("utf8")) as ProtectedRehearsalFile;
    check(file.approval.payload.a1ManifestSha256 === manifest);
    const fileExpiry = Date.parse(file.approval.payload.expiresAt);
    const rule = {schema:"mb03.a1.rule.v1",attempt:scope.attempt,policySha,issued,expires,bucket:scope.bucket,evidencePrefix:scope.evidencePrefix,
        job:scope.job,authority:trust.authorityId,provider:trust.providerId,
        providerKey:remoteKeyFingerprint(trust.publicKey),isolationProfile:trust.isolationProfile,
        operation:"objects.insert/media",ifGenerationMatch:"0",limit:1};
    function verifyRule() {
        const now = Date.now();
        check(Number.isSafeInteger(issued) && Number.isSafeInteger(expires) &&
            issued <= now && now < expires && now < fileExpiry);
        verifyA1Signature("reviewer",rule,signature,issued);
    }
    verifyRule();
    if(!scope.forward) validateProtectedRehearsalFile(file as ProtectedRehearsalFile,{storageId:attempt,writerBotId:365019426,
        publicKeyPem:host.operatorPublicPem,ackDrill,a1ManifestSha256:manifest});
    return {file, fileExpiry, verifyRule,scope};
}

/** A null result means no eligible candidate. Once claimed, never post a second time. */
export async function publishOne(host: Publisher) {
    const {db, manifest, execution, trust, executionStartedAt} = host;
    const {policySha, issued, expires} = host.rule;
    const packageSha = evidenceDigest(host.packageBytes);
    const {file, fileExpiry, verifyRule,scope} = verifyPublisherInputs(host);
    const {bucket,evidencePrefix,job}=scope;
    check(Number.isSafeInteger(executionStartedAt) && issued <= executionStartedAt &&
        executionStartedAt <= Date.now() && executionStartedAt >= Date.parse(file.approval.payload.issuedAt) &&
        execution.length <= 63 && (scope.forward?/^pbos-mb03-playbook-codex-[a-z0-9]+$/:/^pbos-mb03-playbook-rehearsal-[a-z0-9]+$/).test(execution));
    check(await host.authorize(manifest,packageSha,execution,policySha) === true);
    const {rows} = await db.query("SELECT * FROM mb03_a1.claim_bytes($1::text,$2::text,$3::text)",
        [manifest,packageSha,execution]);
    if (!rows.length) return null;
    const {ticket,body,digest,owner_id} = rows[0];
    check(rows.length === 1 && typeof ticket === "string" && typeof owner_id === "string" && typeof body === "string" &&
        typeof digest === "string" && sha.test(digest) && evidenceDigest(body) === digest);
    const {preparedAt, value} = JSON.parse(body);
    const {binding,provision,receipt,disposal} = value;
    const deadline = Date.parse(binding.deadline);
    const expected = {authorityId:trust.authorityId,fence:owner_id,mission:file.mission,
        approvalDigest:evidenceDigest(file.approval.signatureBase64),deadline:binding.deadline};
    const outputs = [{path:file.scope.path,digest:file.scope.contentSha256}];
    const exact = {schema:"pbos.mb03.hosted-remote-worker.v1",binding:expected,provision,receipt,disposal,manifest:outputs};
    check(Number.isSafeInteger(preparedAt) && executionStartedAt <= preparedAt && preparedAt <= Date.now() &&
        deadline <= fileExpiry && Date.now() < deadline &&
        body === evidenceJson({schema:"mb03.retained.v1",bucket,evidencePrefix,job,
            execution,preparedAt,retainUntil:new Date(preparedAt+900_000+90*86_400_000).toISOString(),value:exact}));
    for (const envelope of [provision,receipt,disposal])
        check(Object.keys(envelope).sort().join(",") === "payload,signature");
    const start = Date.parse(provision.payload.issuedAt);
    const completed = Date.parse(receipt.payload.completedAt);
    check(executionStartedAt <= start && start <= completed && completed <= preparedAt);
    const provisioned = verifyProvision(expected,provision,trust,start);
    const returned = verifyRemoteReturn(expected,provisioned,receipt,trust.publicKey,completed);
    check(returned.outputsDigest === evidenceDigest(evidenceJson(outputs)));
    verifyRemoteDisposal(expected,provisioned,disposal,trust.publicKey,completed,preparedAt);
    const name = evidencePrefix + "/" + digest;
    const url = new URL("https://storage.googleapis.com/upload/storage/v1/b/" + bucket + "/o");
    url.search = new URLSearchParams({uploadType:"media",name,ifGenerationMatch:"0",
        fields:"bucket,name,generation,size,md5Hash"}).toString();
    const md5 = createHash("md5").update(body).digest("base64");
    const cutoff = Math.min(deadline, fileExpiry, expires);
    check(cutoff > Date.now());
    const signal = AbortSignal.timeout(Math.max(1, Math.min(10_000, cutoff - Date.now())));
    const credential = await host.token(digest, cutoff, signal);
    function verifyCredential() {
        check(typeof credential.value === "string" && /^[!-~]+$/.test(credential.value) &&
            Number.isSafeInteger(credential.expires) && Date.now() < credential.expires &&
            credential.expires <= cutoff && !signal.aborted);
    }
    verifyCredential();
    check(await host.authorize(manifest,packageSha,execution,policySha) === true);
    const live = await db.query("SELECT mb03_a1.begin_upload($1::uuid,$2::text) AS ok",[ticket,digest]);
    check(live.rows.length === 1 && live.rows[0].ok === true);
    verifyRule();
    verifyCredential();
    const remaining = Math.min(credential.expires, cutoff) - Date.now();
    check(remaining > 0);
    const response = await (host.upload ?? oneShotFetch)(url,{method:"POST",redirect:"error",
        signal:AbortSignal.any([signal, AbortSignal.timeout(remaining)]),body,
        headers:{authorization:"Bearer "+credential.value,"content-type":"application/json","content-md5":md5}})
        .catch(() => { throw Error("A1_GCS_SUBMISSION_OUTCOME_UNKNOWN"); });
    const receivedAt = Date.now();
    const original = await responseBytes(response, 32768).catch(() => undefined);
    const headers = Object.fromEntries(["date","x-guploader-uploadid","x-goog-request-id","content-type"]
        .flatMap(key => response.headers.has(key) ? [[key, response.headers.get(key)]] : []));
    // On rejection archive correlation and the digest privately. Error bodies may
    // contain sensitive data. Original success bytes stay exclusively in the private
    // archive after matching the object address, generation, digest and length.
    let data: Record<string, unknown> | undefined;
    if (response.status === 200 && original) {
        try { data = JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(original)); }
        catch { /* preserve the response fingerprint before stopping */ }
    }
    const generation = data?.generation;
    const matches = data && data.bucket === bucket && data.name === name && data.md5Hash === md5 &&
        data.size === String(Buffer.byteLength(body)) && typeof generation === "string" &&
        /^[1-9][0-9]*$/.test(generation);
    const record = evidenceJson({schema:"mb03.a1.storage-response.v1",manifest,execution,bucket,name,digest,
        method:"POST",ifGenerationMatch:"0",receivedAt,status:response.status,headers,
        ...(original ? {responseSha256:evidenceDigest(original)} : {responseBodyUnavailable:true}),
        ...(matches && original && {metadata:{bucket,name,generation,size:String(Buffer.byteLength(body)),md5Hash:md5},
            bodyBase64:original.toString("base64")})});
    const reference = await host.retain(record,ticket,digest);
    check(reference === evidenceDigest(record));
    if (response.status !== 200) throw Error("A1_GCS_UPLOAD_HTTP_" + response.status);
    if (!original) throw Error("A1_GCS_RESPONSE_BODY_UNAVAILABLE");
    if (!matches || typeof generation !== "string") throw Error("A1_GCS_RECEIPT_MISMATCH");
    const payload: A1Receipt = {schema:"mb03.a1.delivery.v1",manifest,execution,digest,bucket,name,
        generation,reference,recordedAt:Date.now()};
    const signed = await host.sign(a1SigningBytes("validator",payload));
    verifyA1Signature("validator",payload,signed,payload.recordedAt);
    verifyRule();
    check(Date.now() < deadline);
    const saved = await db.query("SELECT mb03_a1.complete_bytes($1::uuid,$2::text,$3::text) AS ok",
        [ticket,digest,evidenceJson({...payload,signature:signed})]);
    check(saved.rows.length === 1 && saved.rows[0].ok === true);
    return digest;
}

async function responseBytes(response: Response, limit: number): Promise<Buffer> {
    const reader = response.body?.getReader();
    check(reader);
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
        for (;;) {
            const {value, done} = await reader.read();
            if (done) break;
            size += value.byteLength;
            check(size <= limit);
            chunks.push(value);
        }
        return Buffer.concat(chunks);
    } finally {
        await reader.cancel();
        reader.releaseLock();
    }
}
