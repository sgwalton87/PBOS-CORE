import { oneShotFetch } from "../../../pbos/master-builder/one-shot-fetch.cjs";
import { boundedJson, googleWorkloadToken, timeLeft } from "./google-identity";
import routes from "../../../pbos/genesis-state/mb03-storage-routes.json";
import { bucket, evidencePrefix } from "./publisher";

// Deployment must assign separate identities and prevent the worker/controller
// from assuming either. Only the second principal has any object-create grant.
export const publisherPrincipal = "pbos-mb03-a1-publisher@pbos-genesis-staging.iam.gserviceaccount.com";
export const writerPrincipal = "pbos-mb03-a1-evidence@pbos-genesis-staging.iam.gserviceaccount.com";
const accessType = "urn:ietf:params:oauth:token-type:access_token";
const creatorRole = "inRole:projects/pbos-genesis-staging/roles/pbosMb03RehearsalObjectCreator";

function bearer(value: unknown): value is string {
    return typeof value === "string" && /^[A-Za-z0-9._~+/=-]{1,12288}$/.test(value);
}

export async function objectCredential(digest: string, deadline: number, signal: AbortSignal,
    active: () => Promise<boolean>, request?: typeof fetch,forward=false) {
    if (!/^(?!0{64})[a-f0-9]{64}$/.test(digest)) throw Error("A1_OBJECT_DIGEST");
    const identity = await googleWorkloadToken(publisherPrincipal, deadline, request);
    async function post(url: string, body: object, source?: string) {
        if (await active() !== true) throw Error("A1_CREDENTIAL_WITHDRAWN");
        signal.throwIfAborted();
        const response = await (request ?? oneShotFetch)(url, {
            method: "POST", redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(timeLeft(deadline))]),
            headers: {"content-type": body instanceof URLSearchParams ? "application/x-www-form-urlencoded" : "application/json",
                ...(source && {authorization: "Bearer " + source})},
            body: body instanceof URLSearchParams ? body : JSON.stringify(body)
        });
        if (response.status !== 200) {
            await response.body?.cancel();
            throw Error("A1_CREDENTIAL_HTTP_" + response.status);
        }
        return await boundedJson(response, 16_384) as Record<string, unknown>;
    }
    // STS inherits its input token's lifetime. A metadata token can live for an
    // hour, so obtain a writer token with a server-enforced shorter expiration.
    const ttl = Math.min(45, Math.floor((deadline - Date.now()) / 1000) - 2);
    if (ttl < 1 || identity.expires <= Date.now()) throw Error("A1_CREDENTIAL_WINDOW");
    const parent = await post("https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/" +
        writerPrincipal + ":generateAccessToken", {
        scope: ["https://www.googleapis.com/auth/devstorage.read_write"], lifetime: ttl + "s"
    }, identity.value);
    const expires = typeof parent.expireTime === "string" ? Date.parse(parent.expireTime) : NaN;
    if (!bearer(parent.accessToken) || !Number.isSafeInteger(expires) || expires > deadline || expires > Date.now() + ttl * 1000 ||
        expires <= Date.now()) throw Error("A1_WRITER_CREDENTIAL");
    const path = "projects/_/buckets/" + (forward?routes.missionBucket:bucket);
    const rule = {availableResource: "//storage.googleapis.com/" + path, availablePermissions: [creatorRole],
        availabilityCondition: {expression: "resource.name == '" + path + "/objects/" + (forward?"synthetic/evidence":evidencePrefix) + "/" + digest + "'"}};
    const before = Date.now();
    const child = await post("https://sts.googleapis.com/v1/token", new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:token-exchange", requested_token_type: accessType,
        subject_token_type: accessType, subject_token: parent.accessToken,
        options: JSON.stringify({accessBoundary: {accessBoundaryRules: [rule]}})
    }));
    if (child.token_type !== "Bearer" || child.issued_token_type !== accessType ||
        !bearer(child.access_token) || child.access_token === parent.accessToken ||
        typeof child.expires_in !== "number" || !Number.isInteger(child.expires_in) ||
        child.expires_in <= 0 || child.expires_in > ttl) throw Error("A1_DOWNSCOPED_CREDENTIAL");
    const end = Math.min(expires, before + child.expires_in * 1000);
    timeLeft(end);
    return {value: child.access_token, expires: end};
}
