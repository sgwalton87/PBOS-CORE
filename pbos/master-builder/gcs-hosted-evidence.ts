import { claimEvidence, type StorageAdmission } from "./storage-handoff";
import { createHash } from "node:crypto";
import { prepareHostedEvidence, verifyPreparedEvidence } from "./prepared-evidence";
import { RemoteEvidenceArchive } from "./remote-evidence-archive";

const { storageRoutes }: { storageRoutes(): { bucket: string; evidencePrefix: string } } =
    require("../genesis-state/mb03-storage-routes.cjs");

// An existing object must match the candidate directly at the provider even if the FUSE cache is warm.
async function verifyExisting(response: Response, bytes: Buffer, expectedGeneration?: string): Promise<void> {
    const reader = response.body?.getReader();
    try {
        if (!reader || response.status !== 200 || !/^[1-9][0-9]*$/.test(response.headers.get("x-goog-generation") ?? "")) {
            throw Error("Existing evidence object unavailable.");
        }
        if (expectedGeneration !== undefined && response.headers.get("x-goog-generation") !== expectedGeneration) {
            throw Error("Existing evidence generation differs from signed delivery receipt.");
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
        private readonly http = fetch, private readonly admission?: StorageAdmission) {
        this.mounted = new RemoteEvidenceArchive(directory, 90);
    }

    private async authorization(signal: AbortSignal): Promise<string> {
        const bearer = await this.token(signal);
        if (!bearer || /\s/.test(bearer)) throw new Error("Evidence storage identity unavailable.");
        return "Bearer " + bearer;
    }

    private async verifyStoredBytes(bucket: string, name: string, authorization: string, bytes: Buffer, signal: AbortSignal, expectedGeneration?: string) {
        const url = new URL("https://storage.googleapis.com/storage/v1/b/" + bucket + "/o/" + encodeURIComponent(name));
        url.searchParams.set("alt", "media");
        // Match the current object. Selecting an old version could conceal a replacement.
        if (expectedGeneration !== undefined) url.searchParams.set("ifGenerationMatch", expectedGeneration);
        const existing = await this.http(url, { method: "GET", headers: { authorization }, signal,
            redirect: "error" }).catch(() => { throw Error("Existing evidence read-back unavailable."); });
        await verifyExisting(existing, bytes, expectedGeneration);
    }

    /** Verify the retained archive against the routed provider object before using its bytes. */
    async readBytes(digest: string, expectedGeneration?: string): Promise<Buffer> {
        if (expectedGeneration !== undefined && !/^[1-9][0-9]*$/.test(expectedGeneration)) {
            throw Error("Invalid signed evidence generation.");
        }
        const { bucket, evidencePrefix } = storageRoutes();
        const bytes = this.mounted.readBytes(digest);
        const signal = AbortSignal.timeout(10_000);
        const authorization = await this.authorization(signal);
        await this.verifyStoredBytes(bucket, evidencePrefix + "/" + digest, authorization, bytes, signal, expectedGeneration);
        return bytes;
    }

    async preserve(value: unknown): Promise<string> {
        // Rehearsal destinations require the previously reviewed artifact. Never mint
        // a fresh timestamp (and therefore a different name) on this path.
        storageRoutes();
        if (process.env.PBOS_REHEARSAL_STORAGE_ID !== undefined) {
            if (!this.admission) throw Error("Reviewed rehearsal artifact required.");
            const claim = await claimEvidence(value, this.admission);
            return this.#publish(claim.body, claim.digest, claim.beforePost);
        }
        const prepared = prepareHostedEvidence(value);
        return this.preservePrepared(prepared.body, prepared.digest);
    }

    /** Integrity check only. Admission and authorization belong to the caller. */
    async preservePrepared(body: string, expectedDigest: string): Promise<string> {
        if (this.admission) throw Error("Direct publication disabled on governed writer.");
        return this.#publish(body, expectedDigest);
    }

    async #publish(body: string, expectedDigest: string, beforePost?: () => Promise<void>): Promise<string> {
        const { bucket, name, digest } = verifyPreparedEvidence(body, expectedDigest);
        const bytes = Buffer.from(body);
        const endpoint = new URL("https://storage.googleapis.com/upload/storage/v1/b/" + bucket + "/o");
        endpoint.search = new URLSearchParams({ uploadType: "media", name, ifGenerationMatch: "0",
            fields: "bucket,name,generation,size,md5Hash" }).toString();
        const signal = AbortSignal.timeout(10_000);
        const authorization = await this.authorization(signal);
        const md5 = createHash("md5").update(bytes).digest("base64");
        if (beforePost) await beforePost();
        // Identity lookup may outlive the evidence or its routing context.
        verifyPreparedEvidence(body, expectedDigest);
        // A lost POST acknowledgment or unreadable 200 body leaves the result unknown.
        // Reconcile the same object without a second POST.
        const response = await this.http(endpoint, { method: "POST", signal, redirect: "error",
            headers: { authorization, "content-type": "application/json", "content-md5": md5 }, body }).catch(() => undefined);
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
            await this.verifyStoredBytes(bucket, name, authorization, bytes, AbortSignal.timeout(10_000));
        }
        this.mounted.read(digest);
        return digest;
    }
}
