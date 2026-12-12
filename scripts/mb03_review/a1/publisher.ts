/** Independent service only. No controller credentials, deployment or executable entrypoint. */
import { createHash } from "node:crypto";
import type { NeonLeaseSql } from "../../../pbos/production-runtime/neon-fenced-lease-provider";
import type { A1Receipt } from "../../../pbos/production-runtime/mission001-evidence";
import { validateProtectedRehearsalFile, type ProtectedRehearsalFile } from "../../../pbos/tools/mb03-mission-package";
import { a1SigningBytes, verifyA1Signature } from "../../../pbos/master-builder/storage-handoff";
import { evidenceDigest, evidenceJson, remoteKeyFingerprint } from "../../../pbos/master-builder/remote-attestation";
import { verifyProvision, verifyRemoteReturn, verifyRemoteDisposal,
    type RemoteWorkerTrust } from "../../../pbos/master-builder/trusted-remote-worker";
import routes from "../../../pbos/genesis-state/mb03-storage-routes.json";

const attempt = "1de355a4-a25a-44bd-8086-ba546b5613b0";
const bucket = routes.rehearsalBucket;
const evidencePrefix = "rehearsals/" + attempt + "/evidence";
const sha = /^(?!0{64})[0-9a-f]{64}$/;

interface Publisher {
    db: NeonLeaseSql;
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
    token(signal: AbortSignal): Promise<string>;
    sign(bytes: Buffer): Promise<string>;
    // Persist original provider metadata privately and return the archive reference hash.
    retain(response: Response, digest: string): Promise<string>;
}

function check(ok: unknown): asserts ok {
    if (!ok) throw Error("A1_PUBLISHER_DENIED");
}

/** A null result means no eligible candidate. Once claimed, never post a second time. */
export async function publishOne(host: Publisher) {
    const {db, manifest, execution, trust, executionStartedAt} = host;
    const {policySha, issued, expires, signature} = host.rule;
    const packageSha = evidenceDigest(host.packageBytes);
    check(sha.test(manifest) && sha.test(policySha) && Number.isSafeInteger(executionStartedAt) &&
        execution.length <= 63 && /^pbos-mb03-playbook-rehearsal-[a-z0-9]+$/.test(execution));
    const file: ProtectedRehearsalFile = JSON.parse(host.packageBytes.toString("utf8"));
    const fileExpiry = Date.parse(file.approval.payload.expiresAt);
    const rule = {schema:"mb03.a1.rule.v1",attempt,policySha,issued,expires,bucket,evidencePrefix,
        job:routes.rehearsalJob,authority:trust.authorityId,provider:trust.providerId,
        providerKey:remoteKeyFingerprint(trust.publicKey),isolationProfile:trust.isolationProfile,
        operation:"objects.insert/media",ifGenerationMatch:"0",limit:1};
    function verifyRule() {
        check(Number.isSafeInteger(issued) && Number.isSafeInteger(expires) &&
            issued <= executionStartedAt && executionStartedAt <= Date.now() && Date.now() < expires &&
            Date.now() < fileExpiry && executionStartedAt >= Date.parse(file.approval.payload.issuedAt));
        verifyA1Signature("reviewer",rule,signature,issued);
    }
    verifyRule();
    validateProtectedRehearsalFile(file,{storageId:attempt,writerBotId:365019426,
        publicKeyPem:host.operatorPublicPem,ackDrill:true});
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
        body === evidenceJson({schema:"mb03.retained.v1",bucket,evidencePrefix,job:routes.rehearsalJob,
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
    const signal = AbortSignal.timeout(10_000);
    const bearer = await host.token(signal);
    check(bearer && !/\s/.test(bearer) && await host.authorize(manifest,packageSha,execution,policySha) === true);
    const live = await db.query("SELECT mb03_a1.begin_upload($1::uuid,$2::text) AS ok",[ticket,digest]);
    check(live.rows.length === 1 && live.rows[0].ok === true && Date.now() < deadline);
    verifyRule();
    const response = await fetch(url,{method:"POST",redirect:"error",signal,body,
        headers:{authorization:"Bearer "+bearer,"content-type":"application/json","content-md5":md5}});
    check(response.status === 200);
    const data = await response.clone().json() as Record<string,unknown>;
    const generation = data.generation;
    check(data.bucket === bucket && data.name === name && data.md5Hash === md5 &&
        data.size === String(Buffer.byteLength(body)) && typeof generation === "string" && /^[1-9][0-9]*$/.test(generation));
    const reference = await host.retain(response,digest);
    check(sha.test(reference));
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
