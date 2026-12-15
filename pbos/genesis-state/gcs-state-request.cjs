// The Genesis repository API is synchronous. Isolate one bounded HTTP operation
// per child invocation; bearer and object bytes travel only through private pipes.
const { createHash } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { setTimeout: sleep } = require("node:timers/promises");

const { storageRoutes } = require("./mb03-storage-routes.cjs");
const maxBytes = 32 * 1024 * 1024;
const scratch = /^synthetic\/state-writer-probes\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.json$/;
const validGeneration = value => typeof value === "string" && /^[1-9][0-9]*$/.test(value);

async function googleAccessToken(signal) {
    const response = await fetch(
        "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token",
        { headers: { "Metadata-Flavor": "Google" }, signal, redirect: "error" }
    );
    if (!response.ok || response.headers.get("metadata-flavor") !== "Google") throw Error("STATE_IDENTITY");
    const record = await response.json();
    if (typeof record.access_token !== "string" || !record.access_token || /\s/.test(record.access_token) ||
        !Number.isFinite(record.expires_in) || record.expires_in < 60) throw Error("STATE_IDENTITY");
    return record.access_token;
}

function rejectDirectA1Write(op) {
    if (require("./a1-mutation-client.cjs").isA1Attempt(process.env.PBOS_REHEARSAL_STORAGE_ID) && op !== "read")
        throw Error("STATE_A1_RELAY_REQUIRED");
}

async function stateRequest({ object, op, generation, bytes, token, recovery }, http = fetch, wait = sleep, assertRecoveryWrite) {
    rejectDirectA1Write(op);
    if (object !== "synthetic/genesis-state.json" && !scratch.test(object)) throw Error("STATE_TARGET");
    if (typeof token !== "string" || !token || /\s/.test(token)) throw Error("STATE_IDENTITY");
    const { bucket, statePrefix } = storageRoutes();
    const physicalName = name => statePrefix + "/" + name.slice("synthetic/".length);
    const headers = { authorization: "Bearer " + token };
    const media = name => new URL("https://storage.googleapis.com/storage/v1/b/" + bucket + "/o/" + encodeURIComponent(physicalName(name)));
    async function request(url, method, body) {
        const signal = AbortSignal.timeout(5000);
        const deadline = Date.now() + 5000;
        const options = { method, headers: body === undefined ? headers : {
            ...headers, "content-type": "application/json", "content-md5": createHash("md5").update(body).digest("base64")
        }, body, redirect: "error", signal };
        // Repeat only an explicitly throttled storage operation, with exactly the
        // same generation fence. A transport error has an unknown outcome.
        for (let attempt = 0; ; attempt++) {
            if (op === "recover-reviewed" && method !== "GET") await assertRecoveryWrite();
            const response = await http(url, options);
            if (response.ok) return response;
            await response.body?.cancel();
            if (response.status !== 429 || attempt >= 2) throw Error("STATE_HTTP_" + response.status);
            const after = response.headers.get("retry-after");
            let delay = 1000 * (2 ** attempt);
            if (after !== null) {
                const suggested = /^\d+$/.test(after) ? Number(after) * 1000 : Date.parse(after) - Date.now();
                if (Number.isFinite(suggested)) delay = Math.max(delay, suggested);
            }
            if (Date.now() + delay >= deadline) throw Error("STATE_HTTP_429");
            await wait(delay, undefined, { signal });
        }
    }
    async function put(name, expected, body) {
        const url = new URL("https://storage.googleapis.com/upload/storage/v1/b/" + bucket + "/o");
        url.search = new URLSearchParams({ uploadType: "media", name: physicalName(name), ifGenerationMatch: expected,
            fields: "bucket,generation,name,md5Hash" }).toString();
        const receipt = await (await request(url, "POST", body)).json();
        if (receipt?.bucket !== bucket || !validGeneration(receipt.generation) || receipt.name !== physicalName(name) ||
            receipt.md5Hash !== createHash("md5").update(body).digest("base64")) throw Error("STATE_RECEIPT");
        return receipt.generation;
    }
    async function remove(name, expected) {
        const url = media(name);
        url.searchParams.set("ifGenerationMatch",expected);
        await (await request(url, "DELETE")).body?.cancel();
    }
    async function read(name) {
        const url = media(name);
        url.searchParams.set("alt", "media");
        const response = await request(url, "GET");
        const version = response.headers.get("x-goog-generation");
        const size = Number(response.headers.get("content-length"));
        if (!validGeneration(version) || !Number.isSafeInteger(size) || size < 1 || size > maxBytes) {
            await response.body?.cancel();
            throw Error("STATE_METADATA");
        }
        const content = Buffer.from(await response.arrayBuffer());
        if (content.length !== size) throw Error("STATE_SIZE");
        return { generation: version, bytes: content.toString("utf8") };
    }
    async function readPinnedPair() {
        if (typeof recovery?.stateSha256 !== "string") throw Error("STATE_RECOVERY_PIN");
        if (!validGeneration(generation) || !validGeneration(recovery?.lockGeneration) ||
            !/^[0-9a-f]{64}$/.test(recovery.stateSha256)) throw Error("STATE_RECOVERY_PIN");
        const previous = await read(object);
        if (previous.generation !== generation ||
            createHash("sha256").update(previous.bytes).digest("hex") !== recovery.stateSha256) throw Error("STATE_RECOVERY_PIN");
        const lock = object + ".lock";
        const previousLock = await read(lock);
        if (previousLock.generation !== recovery.lockGeneration ||
            previousLock.bytes !== JSON.stringify({ expectedGeneration: generation })) throw Error("STATE_RECOVERY_LOCK");
        return { previous, previousLock };
    }
    if (op === "inspect-recovery") {
        const { previous } = await readPinnedPair();
        return previous;
    }
    if (op === "read") return read(object);
    if (op === "remove-scratch" && scratch.test(object) && validGeneration(generation)) {
        await remove(object, generation);
        return {};
    }
    if (typeof bytes !== "string" || !bytes || Buffer.byteLength(bytes) > maxBytes) throw Error("STATE_SIZE");
    if (op === "create-scratch" && scratch.test(object)) return { generation: await put(object, "0", bytes) };
    // The real handoff requires an in-process fence/signature guard. JSON on stdin cannot supply it.
    if ((op === "recover-scratch" && scratch.test(object)) ||
        (op === "recover-reviewed" && object === "synthetic/genesis-state.json" && typeof assertRecoveryWrite === "function")) {
        const { previousLock } = await readPinnedPair();
        const lock = object + ".lock";
        // Never delete the prior lock to obtain ownership. Only one claimant can
        // rotate that exact version. Stale data writes remain generation-fenced.
        const claimed = await put(lock, previousLock.generation, JSON.stringify({
            expectedGeneration: generation, previousLockGeneration: previousLock.generation,
            candidateSha256: createHash("sha256").update(bytes).digest("hex")
        }));
        const updated = await put(object, generation, bytes);
        const observed = await read(object);
        if (observed.generation !== updated || observed.bytes !== bytes) throw Error("STATE_RECEIPT");
        await remove(lock, claimed);
        return { generation: updated };
    }
    if (op !== "replace" || !validGeneration(generation)) throw Error("STATE_OPERATION");
    // A crashed process leaves a lock for forensic reconciliation. Never steal
    // it on an age threshold. The data precondition also fences external writers.
    const lock = object + ".lock";
    let ownerGeneration;
    try {
        ownerGeneration = await put(lock, "0", JSON.stringify({ expectedGeneration: generation }));
    } catch (error) {
        if (error.message === "STATE_HTTP_412") throw Error("STATE_LOCK_HELD");
        throw error;
    }
    let updated;
    try {
        updated = await put(object, generation, bytes);
    } catch (error) {
        // A 412 is a definite rejection. A lost response has an unknown outcome.
        if (error.message === "STATE_HTTP_412") {
            await remove(lock, ownerGeneration);
            throw Error("STATE_STALE_GENERATION");
        }
        throw error;
    }
    await remove(lock, ownerGeneration);
    return { generation: updated };
}

module.exports = { googleAccessToken, stateRequest };
if (require.main === module) {
    (async () => {
        const input = JSON.parse(readFileSync(0, "utf8"));
        const { bucket, statePrefix } = storageRoutes();
        if (input.expectedStateRoot !== "gs://" + bucket + "/" + statePrefix) throw Error("STATE_STORAGE_BINDING");
        rejectDirectA1Write(input.op);
        if (input.token === undefined) input.token = await googleAccessToken(AbortSignal.timeout(4000));
        const result = await stateRequest(input);
        process.stdout.write(JSON.stringify(result));
    })().catch(error => {
        process.stderr.write(/^STATE_(HTTP_[0-9]{3}|TARGET|STORAGE_BINDING|A1_RELAY_REQUIRED|IDENTITY|RECEIPT|METADATA|SIZE|OPERATION|LOCK_HELD|STALE_GENERATION|RECOVERY_PIN|RECOVERY_LOCK)$/.test(error.message)
            ? error.message : "STATE_TRANSPORT");
        process.exitCode = 1;
    });
}
