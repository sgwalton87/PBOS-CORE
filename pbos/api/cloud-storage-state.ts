import { INTEGRATION_STATE_SCHEMA_VERSION, InMemoryIntegrationStateRepository, reviveIntegrationState } from "../integration";

// A single object generation is the transaction boundary for one signed request.
// Do not initialize an absent object implicitly: doing so could erase revocations.
export class CloudStorageState {
    private readonly object: string;
    private readonly bucket: string;

    constructor(uri: string, private readonly organization: string, private readonly http: typeof fetch = fetch) {
        const match = /^gs:\/\/([a-z0-9][a-z0-9.-]{1,61}[a-z0-9])\/([a-zA-Z0-9_-]+\.json)$/.exec(uri);
        if (!match) throw new Error("Expected a Cloud Storage bucket and one JSON object.");
        [, this.bucket, this.object] = match;
    }

    async open() {
        const options = { redirect: "error", cache: "no-store", signal: AbortSignal.timeout(8000) } as const;
        const token = await this.http("http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token",
            { ...options, headers: { "Metadata-Flavor": "Google" } });
        if (!token.ok || token.headers.get("metadata-flavor") !== "Google") throw new Error("Runtime identity unavailable.");
        const access = (await token.json() as {access_token?: unknown}).access_token;
        if (typeof access !== "string" || !access.trim()) throw new Error("Runtime identity unavailable.");
        const headers = { Authorization: "Bearer " + access };
        const resource = "storage/v1/b/" + this.bucket + "/o";
        const response = await this.http("https://storage.googleapis.com/" + resource + "/" + this.object + "?alt=media",
            { ...options, headers });
        const generation = response.headers.get("x-goog-generation");
        if (response.status !== 200 || !generation || !/^[1-9][0-9]*$/.test(generation)) throw new Error("State read failed.");
        const state = reviveIntegrationState(await response.text());
        if (state.schemaVersion !== INTEGRATION_STATE_SCHEMA_VERSION || !Number.isSafeInteger(state.revision) ||
            state.revision < 0 || !Array.isArray(state.tenants) || state.tenants.length !== 1 ||
            state.tenants[0].organizationId !== this.organization) throw new Error("Unexpected integration state.");
        const tenant = state.tenants[0];
        for (const collection of [tenant.connectors, tenant.domains, tenant.identities, tenant.events,
            tenant.revocations, tenant.idempotency, tenant.replayNonces]) {
            if (!Array.isArray(collection)) throw new Error("Incomplete integration state.");
        }
        const repository = new InMemoryIntegrationStateRepository(state);
        const revision = repository.revision();
        return { repository, commit: async () => {
            if (repository.revision() === revision) return;
            const url = "https://storage.googleapis.com/upload/" + resource + "?uploadType=media&name=" +
                this.object + "&ifGenerationMatch=" + generation;
            const result = await this.http(url, {
                ...options, signal: AbortSignal.timeout(8000), method: "POST",
                headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(repository.snapshot())
            });
            if (!result.ok) throw new Error("Conditional integration state write failed.");
        }};
    }
}
