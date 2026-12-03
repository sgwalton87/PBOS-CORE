import { createHash } from "node:crypto";
import { evidenceDigest } from "./remote-attestation";
import { encodeRetainedEvidence, RemoteEvidenceArchive } from "./remote-evidence-archive";

const { storageRoutes }: { storageRoutes(): { bucket: string; evidencePrefix: string } } =
    require("../genesis-state/mb03-storage-routes.cjs");

// An existing object must match the candidate directly at the provider even if the FUSE cache is warm.
async function verifyExisting(response: Response, bytes: Buffer): Promise<void> {
    const reader = response.body?.getReader();
    try {
        if (!reader || response.status !== 200 || !/^[1-9][0-9]*$/.test(response.headers.get("x-goog-generation") ?? "")) {
            throw Error("Existing evidence object unavailable.");
        }
        let offset = 0;
        for (;;) {
            const part = await reader.read();
            if (part.done) break;
            const end = offset + part.value.byteLength;
            if (end > bytes.length || !bytes.subarray(offset, end).equals(part.value)) throw Error("Existing evidence bytes differ.");
            offset = end;
        }
        if (offset !== bytes.length) throw Error("Existing evidence is incomplete.");
    } finally {
        await reader?.cancel();
    }
}

/** Write through the GCS create-only API and verify through the actual evidence mount. */
export class GcsHostedEvidence {
    private readonly mounted: RemoteEvidenceArchive;

    constructor(directory: string, private readonly token: (signal: AbortSignal) => Promise<string>,
        private readonly http = fetch) {
        this.mounted = new RemoteEvidenceArchive(directory, 90);
    }

    async preserve(value: unknown): Promise<string> {
        const bytes = encodeRetainedEvidence(value, 90);
        const digest = evidenceDigest(bytes);
        const { bucket, evidencePrefix } = storageRoutes();
        const endpoint = new URL("https://storage.googleapis.com/upload/storage/v1/b/" + bucket + "/o");
        const name = evidencePrefix + "/" + digest;
        endpoint.search = new URLSearchParams({ uploadType: "media", name, ifGenerationMatch: "0",
            fields: "bucket,name,generation,size,md5Hash" }).toString();
        const signal = AbortSignal.timeout(10_000);
        const bearer = await this.token(signal);
        if (!bearer || /\s/.test(bearer)) throw new Error("Evidence storage identity unavailable.");
        const authorization = "Bearer " + bearer;
        const md5 = createHash("md5").update(bytes).digest("base64");
        // A lost POST acknowledgment or unreadable 200 body leaves the result unknown.
        // Reconcile the same object without a second POST.
        const response = await this.http(endpoint, { method: "POST", signal, redirect: "error",
            headers: { authorization, "content-type": "application/json", "content-md5": md5 }, body: bytes.toString("utf8") }).catch(() => undefined);
        const receipt = response?.status === 200
            ? await response.json().catch(() => undefined) as Record<string, unknown> | null | undefined
            : undefined;
        if (receipt !== undefined) {
            if (receipt?.bucket !== bucket || receipt.name !== name || typeof receipt.generation !== "string" ||
                !/^[1-9][0-9]*$/.test(receipt.generation) || receipt.size !== String(bytes.length) ||
                (receipt.md5Hash !== undefined && receipt.md5Hash !== md5)) throw Error("Invalid evidence storage receipt.");
        } else {
            if (response && !response.bodyUsed) await response.body?.cancel();
            if (response && ![200, 408, 412].includes(response.status) && response.status < 500)
                throw Error("Evidence object creation refused.");
            const url = new URL("https://storage.googleapis.com/storage/v1/b/" + bucket + "/o/" + encodeURIComponent(name));
            url.searchParams.set("alt", "media");
            const existing = await this.http(url, { method: "GET", headers: { authorization },
                signal: AbortSignal.timeout(10_000), redirect: "error" }).catch(() => { throw Error("Existing evidence read-back unavailable."); });
            await verifyExisting(existing, bytes);
        }
        this.mounted.read(digest);
        return digest;
    }
}
