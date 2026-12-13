/** Independent admission issuer. The launch and observe hosts have no INSERT privilege.
 * An ambiguous commit is spent. This program never sends a RunJob request. */
import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { evidenceJson, evidenceDigest, ed25519PublicPemFingerprint } from "../../../pbos/master-builder/remote-attestation";
import { rehearsalWorker } from "../../../pbos/master-builder/vercel-remote-provider";
import { rehearsalFixture, rehearsalBranch } from "../../../pbos/production-runtime/rehearsal-destination";
import type { NeonLeaseSql } from "../../../pbos/production-runtime/neon-fenced-lease-provider";
import { buildProtectedRehearsalFile, previewProtectedRehearsalApproval } from "../../../pbos/tools/mb03-mission-package";
import { boundedJson, timeLeft, googleWorkloadToken } from "./google-identity";
import { readRuntime, staticRuntimePins, verifyJob, type Runtime } from "./cloud-run-host";
import { privateDb } from "./host-db";
import { attempt, resource } from "./observer";
import { assertActivation } from "./activation-projection";
const credentialNames = ["mb03-rehearsal-writer-grant", "mb03-rehearsal-vercel-token"]
    .map(name => "projects/pbos-genesis-staging/secrets/" + name);

const repo = "sgwalton87/PBOS-CORE";
const owner = 294628948;
const reviewer = 359396399;
const mission = "MB03-MISSION-001";
const writer = 365019426;
const role = "mb03_a1_issuer";
// Historical fingerprint verified for this attempt under #139. A change requires reviewed trust rotation.
const custody = "9ad0e296e18fe99480f69fe289973a1923a4b92e9170cb37de2d1fdc5462741c";
const sha = (v: unknown): v is string => typeof v === "string" && /^(?!0{64})[a-f0-9]{64}$/.test(v);
const positive = (v: unknown): v is number => Number.isSafeInteger(v) && Number(v) > 0;
const operations = ["dispatch-once","worker-edit-one-file","journal-create-only","lock-create-only",
    "state-compare-and-swap","release-acquired-lock","evidence-create-only","publish-one-draft"];
const deployment = {repository:rehearsalFixture.repository, repositoryId:rehearsalFixture.repositoryId,
    baseRef:rehearsalFixture.baseRef, baseSha:rehearsalFixture.baseSha, branch:rehearsalBranch(attempt,true),
    path:"docs/pbos-missions/MB03-MISSION-001.md",writerBotId:writer,workerImage:rehearsalWorker.image,
    workerBinary:rehearsalWorker.binary,mode:"ack-drill",taskCount:1,parallelism:1,retries:0,merge:false};

function check(ok: unknown, reason: string): asserts ok {
    if (!ok) throw Error("A1_ISSUER_" + reason);
}
function fields(value: unknown, names: string[]) {
    check(value && typeof value === "object" && !Array.isArray(value) &&
        isDeepStrictEqual(Object.keys(value).sort(), [...names].sort()), "FIELDS");
}
function decode(bytes: Buffer, max: number) {
    check(bytes.length > 0 && bytes.length <= max, "SIZE");
    return new TextDecoder("utf-8", {fatal:true}).decode(bytes);
}

const runtimeFields = ["schema","job","jobUid","generation","etag","image","taskSha","jobTemplateSha",
    "executionCount","launcher","observer","launcherDbRole","observerDbRole"];
const mutationFields = ["seedGeneration","seedSha256","maxReplacements","sourceSha","serviceRevision"];

/** Reviewable using actual untimed provider observations. No operation ID, future version,
 * timestamp, or executive decision participates in the containment decision. */
export function reviewBoundary(doc: Record<string,any>, registeredFingerprint: string) {
    fields(doc,["schema","attempt","missionId","runtime","mutationPolicy","policySha","custodian","budget",
        "release","target","operations","credentialNames","maxDurationMs","activationProjection"]);
    check(doc.schema === "pbos.mb03.a1.gate-boundary.v1" && doc.attempt === attempt && doc.missionId === mission &&
        doc.custodian === "viveca-walton" && sha(registeredFingerprint) && sha(doc.policySha) && doc.maxDurationMs === 900000 &&
        isDeepStrictEqual(doc.target,deployment) && isDeepStrictEqual(doc.operations,operations) &&
        isDeepStrictEqual(doc.credentialNames,credentialNames), "SCOPE");
    fields(doc.runtime,runtimeFields.filter(k=>k!=="etag"));
    fields(doc.mutationPolicy,mutationFields);
    staticRuntimePins(doc,false);
    assertActivation(doc.activationProjection,doc.runtime,false);
    fields(doc.release,["coreCommit","custodianKeySha256","containmentReceiptSha256","killSwitch","revocationReceiptSha256"]);
    check(typeof doc.release.coreCommit === "string" && /^(?!0{40})[a-f0-9]{40}$/.test(doc.release.coreCommit) &&
        doc.release.custodianKeySha256 === registeredFingerprint && sha(doc.release.containmentReceiptSha256) &&
        sha(doc.release.revocationReceiptSha256) && doc.release.killSwitch === "mb03_a1.revoke_attempt", "RELEASE");
    fields(doc.budget,["maxUsdMicros","enforcementSha256"]);
    check(Number.isSafeInteger(doc.budget.maxUsdMicros) && doc.budget.maxUsdMicros >= 0 &&
        sha(doc.budget.enforcementSha256), "FUNDING");
    const m=doc.mutationPolicy;
    check(typeof m.seedGeneration === "string" && /^[1-9][0-9]{0,19}$/.test(m.seedGeneration) &&
        sha(m.seedSha256) && positive(m.maxReplacements) && m.maxReplacements <= 2147483647 &&
        m.sourceSha === rehearsalWorker.source, "MUTATION_SCOPE");
    return evidenceDigest(evidenceJson(doc));
}

export function readManifest(bytes: Buffer, registeredFingerprint: string, observedAt=Date.now()) {
    const text = decode(bytes,262144), doc = JSON.parse(text);
    check(text === evidenceJson(doc), "CANONICAL");
    fields(doc,["schema","missionId","attempt","runtime","policySha","mutationPolicy","release","credentials",
        "gateAComment","custodian","target","operations","budget","activationProjection","credentialWindow"]);
    check(doc.schema === "pbos.mb03.a1.manifest.v1" && positive(doc.gateAComment), "SCOPE");
    const cfg = readRuntime(bytes, observedAt);
    fields(doc.runtime,[...runtimeFields,"validFrom","expires"]);
    fields(doc.mutationPolicy,[...mutationFields,"deadline"]);
    fields(doc.credentials,["writer","sandbox"]);
    const refs=[doc.credentials.writer,doc.credentials.sandbox];
    check(refs.every((ref,index) => typeof ref === "string" &&
        ref.startsWith(credentialNames[index]+"/versions/") &&
        /^[1-9][0-9]*$/.test(ref.slice(credentialNames[index].length+10))), "CREDENTIAL_REFERENCE");
    const w=doc.credentialWindow;
    fields(w,["deadlineUtc","githubExpiresAt","attempt","credentialVersion"]);
    check(w.attempt===attempt && positive(w.credentialVersion) &&
        refs.every(ref=>ref.endsWith("/versions/"+w.credentialVersion)) &&
        typeof w.deadlineUtc==="string" && typeof w.githubExpiresAt==="string" &&
        /(?:Z|[+]00:00)$/.test(w.deadlineUtc) && /(?:Z|[+]00:00)$/.test(w.githubExpiresAt) &&
        cfg.expires <= Date.parse(w.deadlineUtc) && Date.parse(w.deadlineUtc) <= Date.parse(w.githubExpiresAt)-120000,
        "CREDENTIAL_WINDOW");
    assertActivation(doc.activationProjection,doc.runtime,true);
    const {validFrom,expires,etag,...runtime} = doc.runtime;
    const {deadline,...mutationPolicy} = doc.mutationPolicy;
    check(deadline === cfg.expires,"MUTATION_SCOPE");
    const scope={schema:"pbos.mb03.a1.gate-boundary.v1",attempt:doc.attempt,missionId:doc.missionId,
        runtime,mutationPolicy,policySha:doc.policySha,custodian:doc.custodian,budget:doc.budget,
        release:doc.release,target:doc.target,operations:doc.operations,credentialNames,maxDurationMs:900000,
        activationProjection:doc.activationProjection};
    return {doc,cfg,boundary:reviewBoundary(scope,registeredFingerprint),scope};
}
export function readCustodyManifest(bytes: Buffer, publicPem: string) {
    check(ed25519PublicPemFingerprint(publicPem) === custody, "CUSTODIAN");
    return readManifest(bytes,custody);
}
export const gateText = (sha: string) => `I accept Gate A for MB03-MISSION-001 attempt ${attempt} under Amendment A1 at containment boundary SHA-256 ${sha}. This verifies containment only.`;
export const executiveText = (manifest: string, signature: string) =>
    `I authorize one staging dispatch of MB03-MISSION-001 attempt ${attempt} at signed manifest SHA-256 ${manifest}, custodian signature SHA-256 ${signature}. Zero retries.`;

type Decision = {id?:number;html_url?:string;issue_url?:string;user?:{id?:number;type?:string};body?:string;created_at?:string;updated_at?:string};
export async function readDecision(id: number, issue: number, actor: number, body: string, deadline: number,
    token: string, request: typeof fetch = fetch): Promise<number> {
    check(positive(id) && token && !/\s/.test(token), "DECISION_BINDING");
    const result = await request("https://api.github.com/repos/" + repo + "/issues/comments/" + id,{method:"GET",
        headers:{Authorization:"Bearer " + token,Accept:"application/vnd.github+json","X-GitHub-Api-Version":"2022-11-28"},
        redirect:"error",cache:"no-store",signal:AbortSignal.timeout(timeLeft(deadline))});
    if (result.status !== 200) { await result.body?.cancel(); throw Error("A1_ISSUER_DECISION_UNAVAILABLE"); }
    const record = await boundedJson(result,32768) as Decision;
    const created = Date.parse(record?.created_at ?? "");
    check(record?.id === id && record.html_url === `https://github.com/${repo}/issues/${issue}#issuecomment-${id}` &&
        record.issue_url === `https://api.github.com/repos/${repo}/issues/${issue}` &&
        record.user?.id === actor && record.user.type === "User" && record.body === body &&
        Number.isFinite(created) && created <= Date.now() && record.created_at === record.updated_at, "DECISION");
    return created;
}

const issuerPrincipal="pbos-mb03-a1-issuer@pbos-genesis-staging.iam.gserviceaccount.com";

/** Read-only provider observations on the issuer workload. No version payloads or write endpoints. */
export async function readIssuerProvider(cfg:Runtime,request:typeof fetch=fetch) {
    check(cfg.creator!==issuerPrincipal && cfg.observer!==issuerPrincipal,"IDENTITY_SEPARATION");
    const identity=await googleWorkloadToken(issuerPrincipal,cfg.expires,request);
    async function get(url:string){
        const result=await request(url,{method:"GET",redirect:"error",cache:"no-store",
            headers:{Authorization:"Bearer "+identity.value},
            signal:AbortSignal.timeout(timeLeft(Math.min(cfg.expires, identity.expires)))});
        if(result.status!==200){await result.body?.cancel();throw Error("A1_ISSUER_PROVIDER_READ");}
        return boundedJson(result,1048576);
    }
    const [job,...versions]=await Promise.all([
        get("https://run.googleapis.com/v2/"+resource),
        ...[cfg.writerRef,cfg.sandboxRef].map(ref=>get("https://secretmanager.googleapis.com/v1/"+ref))]);
    verifyJob(job as Parameters<typeof verifyJob>[0],cfg,"launch");
    for(const [index,version] of versions.entries()){
        const v=version as {state?:string;name?:string};
        const expected=[cfg.writerRef,cfg.sandboxRef][index];
        check(v?.state==="ENABLED" && (v.name===expected || v.name===expected.replace("pbos-genesis-staging","211508256780")),
            "CREDENTIAL_METADATA");
    }
    // Enabled metadata proves only availability. Provider scopes and retirements require separate evidence.
}

/** Only original INSERT columns; reject inherited, direct-table or execution privileges. */
export async function verifyIssuerRole(db: NeonLeaseSql) {
    const args = ["attempt","manifest","package_sha","policy_sha","release_digest","job_generation","valid_from","expires","writer_ref","sandbox_ref"];
    const res = await db.query(`SELECT current_user::text=$1 AND session_user::text=$1
        AND NOT EXISTS (SELECT FROM pg_roles WHERE rolname<>current_user AND pg_has_role(current_user,oid,'MEMBER'))
        AND has_schema_privilege(current_user,'mb03_a1','USAGE') AND NOT has_schema_privilege(current_user,'mb03_a1','CREATE')
        AND NOT has_schema_privilege(current_user,'pbos_runner','CREATE')
        AND current_setting('session_replication_role')='origin'
        AND EXISTS (SELECT FROM pg_trigger t JOIN pg_proc p ON t.tgfoid=p.oid
            WHERE t.tgrelid='mb03_a1.admission'::regclass AND t.tgname='prevent_withdrawn_admission'
              AND NOT t.tgisinternal AND t.tgenabled IN ('O','A') AND t.tgtype=7
              AND p.oid='mb03_a1.prevent_withdrawn_admission()'::regprocedure AND p.prosecdef)
        AND has_function_privilege(current_user,'mb03_a1.issuer_available(uuid)','EXECUTE')
        AND NOT has_function_privilege(current_user,'mb03_a1.issuer_available(uuid)','EXECUTE WITH GRANT OPTION')
        AND NOT EXISTS (SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
            WHERE n.nspname IN ('pbos_runner','mb03_a1') AND has_schema_privilege(current_user,n.oid,'USAGE')
              AND has_function_privilege(current_user,p.oid,'EXECUTE') AND p.oid<>'mb03_a1.issuer_available(uuid)'::regprocedure)
        AND NOT EXISTS (SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
            WHERE n.nspname IN ('pbos_runner','mb03_a1') AND c.relkind IN ('r','p','v','m') AND (
              has_any_column_privilege(current_user,c.oid,'SELECT,UPDATE,REFERENCES,INSERT WITH GRANT OPTION')
              OR has_table_privilege(current_user,c.oid,'DELETE,TRUNCATE,TRIGGER,INSERT')
              OR (c.oid<>'mb03_a1.admission'::regclass AND has_any_column_privilege(current_user,c.oid,'INSERT'))))
        AND NOT EXISTS (SELECT FROM pg_attribute a WHERE attrelid='mb03_a1.admission'::regclass
            AND attnum>0 AND NOT attisdropped AND has_column_privilege(current_user,attrelid,attnum,'INSERT')<>(attname=ANY($2::text[])))
        AND (SELECT count(*) FROM pg_attribute WHERE attrelid='mb03_a1.admission'::regclass AND attnum>0 AND NOT attisdropped
            AND attname=ANY($2::text[]))=$3::int AS ok`,[role,args,args.length]);
    check(res.rows.length === 1 && res.rows[0].ok === true, "DB_PRIVILEGES");
}

async function requireAvailable(db:NeonLeaseSql) {
    await verifyIssuerRole(db);
    const availability=await db.query("SELECT mb03_a1.issuer_available($1::uuid) AS ok",[attempt]);
    check(availability.rows.length===1 && availability.rows[0].ok===true,"ALREADY_USED_WITHDRAWN_OR_LEASED");
}

function verifiedPackage(bytes: Buffer, packageBytes: Buffer, publicPem: string, registeredFingerprint: string, observedAt=Date.now()) {
    const {doc,cfg,boundary} = readManifest(bytes,registeredFingerprint,observedAt);
    const packageText = decode(packageBytes,1048576), file = JSON.parse(packageText);
    check(packageText === JSON.stringify(file) || packageText === evidenceJson(file),"PACKAGE_ENCODING");
    const payload = file.approval?.payload;
    check(ed25519PublicPemFingerprint(publicPem) === registeredFingerprint && payload?.operatorId === doc.custodian &&
        payload.a1ManifestSha256 === cfg.manifest && Date.parse(payload.issuedAt) === cfg.validFrom &&
        Date.parse(payload.expiresAt) >= cfg.expires, "CUSTODY_SCOPE");
    fields(file.approval,["payload","signatureBase64"]);
    fields(payload,["schema","missionId","repository","commit","operatorId","scopeDigest","issuedAt","expiresAt","nonce","a1ManifestSha256"]);
    const bindings = {storageId:attempt,writerBotId:writer,publicKeyPem:publicPem,ackDrill:true,a1ManifestSha256:cfg.manifest};
    const signature=file.approval.signatureBase64;
    check(typeof signature==="string" && /^[A-Za-z0-9+/]{86}==$/.test(signature),"SIGNATURE_ENCODING");
    const signatureBytes=Buffer.from(signature,"base64");
    check(signatureBytes.length===64 && signatureBytes.toString("base64")===signature,"SIGNATURE_ENCODING");
    const verified = buildProtectedRehearsalFile(file.approval,file.target?.before,bindings,new Date(observedAt));
    check(isDeepStrictEqual(file,verified), "PACKAGE");
    return {doc,cfg,boundary,ownerBody:executiveText(cfg.manifest,evidenceDigest(signatureBytes))};
}

// Historical validation uses the server-recorded entry time. It creates no current authority.
export function readArchivedPackage(bytes:Buffer, packageBytes:Buffer, pem:string, startedAt:number) {
    check(Number.isSafeInteger(startedAt) && startedAt<=Date.now(),"ARCHIVE_TIME");
    return verifiedPackage(bytes,packageBytes,pem,custody,startedAt);
}

/** No retry, including the indeterminate response to the INSERT. Both comments are
 * independently read from GitHub. The dedicated custodian signature covers this manifest. */
export async function issue(db: NeonLeaseSql, bytes: Buffer, packageBytes: Buffer, publicPem: string,
    registeredFingerprint: string, ownerComment: number, token: string, request: typeof fetch = fetch,
    verifyProvider: (cfg: Runtime)=>Promise<void> = readIssuerProvider) {
    const {doc,cfg,boundary,ownerBody} = verifiedPackage(bytes,packageBytes,publicPem,registeredFingerprint);
    await Promise.all([requireAvailable(db),verifyProvider(cfg)]);
    const [gateAt,executiveAt] = await Promise.all([
        readDecision(doc.gateAComment,95,reviewer,gateText(boundary),cfg.expires,token,request),
        readDecision(ownerComment,324,owner,ownerBody,
            cfg.expires,token,request)
    ]);
    check(gateAt <= cfg.validFrom && executiveAt >= Math.floor(cfg.validFrom/1000)*1000 &&
        Date.now() >= cfg.validFrom && Date.now() < cfg.expires, "DECISION_WINDOW");
    // The global unused-nonce check belongs in atomic reserve and worker admission.
    const result = await db.query(`INSERT INTO mb03_a1.admission
        (attempt,manifest,package_sha,policy_sha,release_digest,job_generation,valid_from,expires,writer_ref,sandbox_ref)
        SELECT $1::uuid,$2,$3,$4,$5,$6::bigint,$7::timestamptz,$8::timestamptz,$9::text,$10::text
        WHERE clock_timestamp() >= $7::timestamptz AND clock_timestamp() < $8::timestamptz RETURNING 1 AS issued`,
        [attempt,cfg.manifest,evidenceDigest(packageBytes),doc.policySha,cfg.image.split("@")[1],cfg.generation,
            new Date(cfg.validFrom).toISOString(),new Date(cfg.expires).toISOString(),cfg.writerRef,cfg.sandboxRef]);
    check(result.rows.length === 1 && result.rows[0].issued === 1, "INSERT_UNCONFIRMED");
}

/** Only an independently provisioned host has a login with the narrow INSERT capability. */
async function main() {
    const [mode,manifestFile,publicFile,packageFile,comment,...extra] = process.argv.slice(2);
    check(["boundary","preview","owner-text","issue"].includes(mode) && manifestFile && extra.length === 0, "ARGUMENTS");
    const bytes = readFileSync(manifestFile);
    if (mode === "boundary") {
        check(!publicFile && !packageFile && !comment,"ARGUMENTS");
        const text=decode(bytes,262144), scope=JSON.parse(text);
        check(text===evidenceJson(scope),"CANONICAL");
        const digest=reviewBoundary(scope,custody);
        console.log(JSON.stringify({boundarySha256:digest,reviewText:gateText(digest)}));
        return;
    }
    check(publicFile,"ARGUMENTS");
    const pem = readFileSync(publicFile,"utf8");
    const {cfg,doc,boundary} = readCustodyManifest(bytes,pem);
    const token = process.env.PBOS_A1_GITHUB_READ_TOKEN ?? "";
    if (mode === "owner-text") {
        check(packageFile && !comment,"ARGUMENTS");
        const {ownerBody}=verifiedPackage(bytes,readFileSync(packageFile),pem,custody);
        console.log(ownerBody);
        return;
    }
    if (mode === "preview") {
        check(!packageFile && !comment, "ARGUMENTS");
        const db=await privateDb(process.env.PBOS_A1_HOST_DATABASE_URL ?? "",role,cfg.expires);
        await Promise.all([requireAvailable(db),readIssuerProvider(cfg)]);
        const gateAt = await readDecision(doc.gateAComment,95,reviewer,gateText(boundary),cfg.expires,token);
        check(gateAt <= cfg.validFrom, "GATE_WINDOW");
        console.log(JSON.stringify(previewProtectedRehearsalApproval(doc.custodian,{storageId:attempt,writerBotId:writer,
            publicKeyPem:pem,ackDrill:true,a1ManifestSha256:cfg.manifest},new Date(cfg.validFrom))));
        return;
    }
    check(packageFile && comment && /^[1-9]\d*$/.test(comment), "ARGUMENTS");
    const db = await privateDb(process.env.PBOS_A1_HOST_DATABASE_URL ?? "",role,cfg.expires);
    await issue(db,bytes,readFileSync(packageFile),pem,custody,Number(comment),token);
    console.log("Admission recorded for the independently approved manifest.");
}
if (require.main === module) main().catch(error => {
    console.error(error instanceof Error && /^A1_[A-Z0-9_]+$/.test(error.message) ? error.message : "A1_ISSUER_INCONCLUSIVE");
    process.exitCode=1;
});
