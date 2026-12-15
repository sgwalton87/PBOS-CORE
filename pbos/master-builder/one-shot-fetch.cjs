// Dedicated mutation transport. Each invocation opens one TLS connection and
// sends one HTTP request. An ambiguous result belongs to caller reconciliation.
"use strict";
const https = require("node:https");
const { Readable } = require("node:stream");

async function oneShotFetch(input, init) {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.protocol !== "https:" || url.username || url.password || url.hash ||
        !["POST", "PUT", "DELETE", "PATCH"].includes(request.method)) {
        throw new Error("ONE_SHOT_HTTPS_MUTATION_REQUIRED");
    }
    request.signal.throwIfAborted();
    const headers = Object.fromEntries(request.headers);
    headers["accept-encoding"] = "identity";
    const body = init?.body;
    let length;
    if (typeof body === "string" || body instanceof URLSearchParams) length = Buffer.byteLength(String(body));
    else if (ArrayBuffer.isView(body) || body instanceof ArrayBuffer) length = body.byteLength;
    else if (body instanceof Blob) length = body.size;
    else if (request.body === null) length = 0;
    if (length !== undefined) {
        if (headers["content-length"] !== undefined && headers["content-length"] !== String(length))
            throw new Error("ONE_SHOT_CONTENT_LENGTH_MISMATCH");
        headers["content-length"] = String(length);
    }
    return new Promise((resolve, reject) => {
        const outgoing = https.request(url, { method: request.method, headers, signal: request.signal,
            agent: false }, incoming => {
            const status = incoming.statusCode;
            // Never follow a redirect with authority or bytes. Preserve HTTP 4xx
            // including 421 as the provider's original response without recovery.
            if (status >= 300 && status < 400) {
                incoming.destroy();
                reject(new Error("ONE_SHOT_REDIRECT_REJECTED"));
                return;
            }
            if (incoming.headers["content-encoding"] && incoming.headers["content-encoding"] !== "identity") {
                incoming.destroy();
                reject(new Error("ONE_SHOT_RESPONSE_ENCODING"));
                return;
            }
            const responseHeaders = new Headers();
            for (let i = 0; i < incoming.rawHeaders.length; i += 2) {
                responseHeaders.append(incoming.rawHeaders[i], incoming.rawHeaders[i + 1]);
            }
            const bodyless = status === 204 || status === 205;
            if (bodyless) incoming.resume();
            resolve(new Response(bodyless ? null : Readable.toWeb(incoming), {
                status, headers: responseHeaders, statusText: incoming.statusMessage
            }));
        });
        outgoing.once("error", reject);
        if (!request.body) {
            outgoing.end();
            return;
        }
        const body = Readable.fromWeb(request.body);
        body.once("error", error => outgoing.destroy(error));
        outgoing.once("close", () => body.destroy());
        body.pipe(outgoing);
    });
}

// Allow ordinary metadata/lookup reads to retain the caller's fetch semantics.
function oneShotMutations(input, init) {
    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    return method === "GET" || method === "HEAD" ? fetch(input, init) : oneShotFetch(input, init);
}
module.exports = { oneShotFetch, oneShotMutations };
