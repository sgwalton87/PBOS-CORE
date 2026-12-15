import { evidenceDigest, evidenceJson, evidenceSha256 } from "./remote-attestation";

const { storageRoutes }: { storageRoutes(): { bucket: string; evidencePrefix: string } } =
    require("../genesis-state/mb03-storage-routes.cjs");

const windowMs = 900_000;
const retentionMs = 90 * 86_400_000;
const maxBytes = 8 * 1024 * 1024;

function binding() {
    const { bucket, evidencePrefix } = storageRoutes();
    const { CLOUD_RUN_JOB: job, CLOUD_RUN_EXECUTION: execution } = process.env;
    if (job && (!execution || !/^[a-z0-9-]{1,63}$/.test(execution) || !execution.startsWith(job + "-") || execution.length <= job.length + 1)) {
        throw Error("Evidence execution unavailable.");
    }
    return { bucket, evidencePrefix, job: job ?? null, execution: execution ?? null };
}

/** The UTF-8 body is the artifact. Keep its exact bytes, including the original retention deadline. */
export function prepareHostedEvidence(value: unknown) {
    const route = binding();
    const preparedAt = Date.now();
    const body = evidenceJson({
        schema: "mb03.retained.v1", ...route, preparedAt,
        retainUntil: new Date(preparedAt + windowMs + retentionMs).toISOString(), value
    });
    return verifyPreparedEvidence(body, evidenceDigest(body));
}

/** The expected digest must come from the reviewed destination, never from a re-encoding. */
export function verifyPreparedEvidence(body: string, expectedDigest: string) {
    if (typeof body !== "string" || Buffer.byteLength(body) > maxBytes) throw Error("Evidence exceeds archive size limit.");
    if (!evidenceSha256(expectedDigest) || evidenceDigest(body) !== expectedDigest) throw Error("Prepared evidence digest mismatch.");
    const route = binding();
    const envelope = JSON.parse(body);
    const { preparedAt, retainUntil, value } = envelope;
    const now = Date.now();
    if (!Number.isSafeInteger(preparedAt) || preparedAt > now || now >= preparedAt + windowMs ||
        retainUntil !== new Date(preparedAt + windowMs + retentionMs).toISOString()) {
        throw Error("Invalid evidence freshness or retention.");
    }
    if (value?.schema === "pbos.mb03.synthetic-evidence-probe.v1" && (!route.execution || value.execution !== route.execution)) {
        throw Error("Invalid probe execution.");
    }
    if (value === undefined || body !== evidenceJson({ schema: "mb03.retained.v1", ...route, preparedAt, retainUntil, value })) {
        throw Error("Invalid prepared evidence binding.");
    }
    return Object.freeze({ body, digest: expectedDigest, bucket: route.bucket,
        name: route.evidencePrefix + "/" + expectedDigest, expiresAt: preparedAt + windowMs });
}
