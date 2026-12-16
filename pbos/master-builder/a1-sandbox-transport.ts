import { oneShotFetch } from "./one-shot-fetch.cjs";

// The SDK retries transport errors, 429s and 5xx responses. AbortError is its
// documented-in-source terminal path. Its automatic GET ?resume=true would
// start another session after the approved one stopped.
export function a1SandboxTransport(current: () => Promise<boolean>, mutate: typeof fetch = oneShotFetch,
    read: typeof fetch = fetch): typeof fetch {
    const stop = (reason: string) => new DOMException(reason, "AbortError");
    return async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : input);
        const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
        if (url.origin !== "https://api.vercel.com" || url.searchParams.getAll("resume").some(v => v !== "false"))
            throw stop("A1_SANDBOX_ROUTE_DENIED");
        if (method === "GET" || method === "HEAD") return read(input, {...init, redirect:"error"});
        const session = /^\/v2\/sandboxes\/sessions\/[a-zA-Z0-9_-]+\/(cmd|network-policy|stop)$/.exec(url.pathname);
        if (method !== "POST" || (!session && !/^\/v[234]\/sandboxes$/.test(url.pathname)))
            throw stop("A1_SANDBOX_OPERATION_DENIED");
        // Cleanup remains possible after withdrawal; the caller verifies session identity.
        if (session?.[1] !== "stop" && !await current().catch(() => false)) throw stop("A1_SANDBOX_WITHDRAWN");
        const response = await mutate(input, {...init, redirect:"error"})
            .catch(() => { throw stop("A1_SANDBOX_MUTATION_UNCERTAIN"); });
        if (response.status === 429 || response.status >= 500) {
            await response.body?.cancel().catch(() => undefined);
            throw stop("A1_SANDBOX_MUTATION_HTTP_" + response.status);
        }
        return response;
    };
}
