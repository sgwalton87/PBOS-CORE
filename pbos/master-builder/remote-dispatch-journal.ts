import { a1Mode } from "../production-runtime/a1-rehearsals";
import { evidenceDigest, evidenceJson } from "./remote-attestation";
import type { RemoteWorkerBinding } from "./trusted-remote-worker";
import { isPlaybookRehearsalScope } from "./playbook-remote-mission";
import { expectedForwardClaim, assertForwardExecutionAuthorized, forwardParentReadbackUris, forwardClaimReadbackUri } from "../production-runtime/mission-forward-claim";
import storagePolicy from "../genesis-state/mb03-storage-routes.json";

type AccessToken = (signal: AbortSignal) => Promise<string>;

/** Requires bucket metadata read and create-only object access on the independent journal. */
export class GcsRemoteDispatchJournal {
    constructor(private readonly bucket: string, private readonly token: AccessToken, private readonly http = fetch,
        private readonly rehearsalCurrent?: () => Promise<boolean>,
        private readonly a1Journal?: (data: unknown) => Promise<string>) {
        if (!/^[a-z0-9][a-z0-9-]{8,61}[a-z0-9]$/.test(bucket)) throw new Error("A dedicated dispatch journal bucket is required.");
    }

    /** Read bucket policy with the same credential used at dispatch, without reserving a mission. */
    async verifyProtection(signal: AbortSignal): Promise<void> {
        await this.verifiedAccessToken(signal);
    }

    private async verifiedAccessToken(signal: AbortSignal): Promise<string> {
        const token = await this.token(signal);
        if (!token || /\s/.test(token)) throw new Error("Dispatch journal credential unavailable.");
        const properties = new URL(`https://storage.googleapis.com/storage/v1/b/${this.bucket}`);
        properties.search = new URLSearchParams({ fields: "retentionPolicy,lifecycle,iamConfiguration" }).toString();
        const metadata = await this.http(properties, { method: "GET", redirect: "error", signal,
            headers: { authorization: `Bearer ${token}` } });
        if (!metadata.ok) {
            await metadata.body?.cancel();
            throw new Error(`Independent dispatch journal protection could not be verified (HTTP ${metadata.status}).`);
        }
        const protection = await metadata.json() as {
            retentionPolicy?: { isLocked?: boolean; retentionPeriod?: string };
            lifecycle?: { rule?: unknown[] };
            iamConfiguration?: { publicAccessPrevention?: string; uniformBucketLevelAccess?: { enabled?: boolean } };
        };
        if (protection.retentionPolicy?.isLocked !== true || !(Number(protection.retentionPolicy.retentionPeriod) >= 31_536_000) ||
            protection.iamConfiguration?.publicAccessPrevention !== "enforced" ||
            protection.iamConfiguration.uniformBucketLevelAccess?.enabled !== true || protection.lifecycle?.rule?.length) {
            throw new Error("Independent dispatch journal bucket does not match the protected retention policy.");
        }
        return token;
    }

    private reservationName(repository: string, missionId: string): string {
        return "pbos-dispatch/" + evidenceDigest(evidenceJson([repository.toLowerCase(), missionId]));
    }

    /** Recovery requires an authenticated absence check on the same protected object used by reserve. */
    async assertUnreserved(repository: string, missionId: string, signal: AbortSignal): Promise<void> {
        const token = await this.verifiedAccessToken(signal);
        const name = this.reservationName(repository, missionId);
        await this.assertObjectAbsent(name, token, signal);
    }

    private readObjectGeneration(name: string, token: string, signal: AbortSignal) {
        const url = new URL(`https://storage.googleapis.com/storage/v1/b/${this.bucket}/o/${encodeURIComponent(name)}`);
        url.searchParams.set("fields", "generation");
        return this.http(url, { method: "GET", redirect: "error", signal,
            headers: { authorization: `Bearer ${token}` } });
    }

    private async assertObjectAbsent(name: string, token: string, signal: AbortSignal): Promise<void> {
        const response = await this.readObjectGeneration(name, token, signal);
        if (response.status === 404) {
            const body = await response.json().catch(() => null) as { error?: { code?: number; message?: string } } | null;
            if (body?.error?.code === 404 && body.error.message === `No such object: ${this.bucket}/${name}`) return;
            throw Error("RECOVERY_DISPATCH_ABSENCE_UNVERIFIED");
        }
        await response.body?.cancel();
        if (response.ok) throw Error("RECOVERY_DISPATCH_RESERVED");
        throw Error(`RECOVERY_DISPATCH_LOOKUP_HTTP_${response.status}`);
    }

    /** Read the reservation and a neighboring negative control with the same workload token. */
    async verifyReservationReadBoundary(repository: string, missionId: string, signal: AbortSignal): Promise<void> {
        const token = await this.token(signal);
        if (!token || /\s/.test(token)) throw Error("RECOVERY_JOURNAL_IDENTITY");
        const name = this.reservationName(repository, missionId);
        await this.assertObjectAbsent(name, token, signal);
        const sibling = await this.readObjectGeneration(name + "-other", token, signal);
        if (sibling.status === 403) {
            const body = await sibling.json().catch(() => null) as {
                error?: { code?: number; message?: string; errors?: { reason?: string }[] }
            } | null;
            const error = body?.error;
            if (error?.code === 403 && typeof error.message === "string" &&
                error.message.includes("storage.objects.get") && Array.isArray(error.errors) &&
                error.errors.some(entry => entry?.reason === "forbidden")) return;
        } else {
            await sibling.body?.cancel();
        }
        throw Error(`RECOVERY_JOURNAL_SIBLING_UNVERIFIED_HTTP_${sibling.status}`);
    }

    async reserve(binding: RemoteWorkerBinding, signal: AbortSignal): Promise<void> {
        if (this.bucket === storagePolicy.rehearsalJournalBucket) throw Error("REHEARSAL_JOURNAL_BINDING_REQUIRED");
        const { mission } = binding;
        await this.reserveObject(this.reservationName(mission.repository, mission.missionId), binding, signal);
    }

    private async reserveObject(name: string, binding: RemoteWorkerBinding, signal: AbortSignal): Promise<void> {
        const { mission } = binding;
        const data = {bindingDigest: evidenceDigest(evidenceJson(binding)), sourceSha: mission.sourceSha};
        if (name.startsWith("pbos-dispatch/rehearsals/") && a1Mode(name.slice("pbos-dispatch/rehearsals/".length))) {
            if (!this.a1Journal || !this.rehearsalCurrent || !await this.rehearsalCurrent())
                throw Error("A1_JOURNAL_AUTHORITY");
            signal.throwIfAborted();
            await this.a1Journal(data);
            return;
        }
        const response = await this.createOnly(name, data, signal);
        if (response.status === 200 && this.bucket === storagePolicy.rehearsalJournalBucket) {
            // An unreadable acknowledgment may still have consumed the slot. Stop without another write.
            const receipt: unknown = await response.json().catch(() => null);
            this.confirmedGeneration(receipt, name, "REHEARSAL_JOURNAL_RECEIPT_UNCONFIRMED");
            return;
        }
        await response.body?.cancel();
        if (response.status === 412) throw new Error("Remote mission is already reserved in the independent dispatch journal.");
        if (response.status !== 200) throw new Error("Independent dispatch journal is unavailable or refused admission.");
    }

    forRehearsal(): Pick<GcsRemoteDispatchJournal, "reserve"> {
        if (this.bucket !== storagePolicy.rehearsalJournalBucket) throw Error("REHEARSAL_JOURNAL_BUCKET");
        return { reserve: async (binding, signal) => {
            const { mission } = binding;
            if (mission.environment !== "DISPOSABLE" || !isPlaybookRehearsalScope(mission)) throw Error("REHEARSAL_JOURNAL_BINDING");
            const name = "pbos-dispatch/rehearsals/" + mission.attemptId;
            await this.reserveObject(name, binding, signal);
        } };
    }

    /** Separate, fixed staging slot. Its identity never depends on a nonce, image or decision revision. */
    async claimMission001Continuation(evidence: { decisionSha256: string; nonce: string; originalGeneration: string; parentGeneration: string },
        signal: AbortSignal): Promise<string> {
        if (this.bucket !== "pbos-genesis-staging-mb03-dispatch-journal") throw Error("SUCCESSOR_JOURNAL_BUCKET");
        const name = this.reservationName("sgwalton87/playbook-platform", "MB03-MISSION-001") + ".successor-2";
        const response = await this.createOnly(name, evidence, signal);
        if (response.status !== 200) {
            await response.body?.cancel();
            throw Error(response.status === 412 ? "SUCCESSOR_ALREADY_RESERVED" : "SUCCESSOR_CLAIM_UNCONFIRMED");
        }
        return this.confirmedGeneration(await response.json(), name, "SUCCESSOR_CLAIM_UNCONFIRMED");
    }

    /** Read only the reviewed Mission 001 reservation lineage, at immutable
     * generations. No broad object listing, mutation, or retry is performed. */
    async readMission001ForwardReservation(uri: string, signal: AbortSignal): Promise<unknown> {
        if (this.bucket !== "pbos-genesis-staging-mb03-dispatch-journal") throw Error("SUCCESSOR_JOURNAL_BUCKET");
        const parsed = new URL(uri);
        const generation = parsed.hash.slice(1);
        if (parsed.protocol !== "gs:" || parsed.host !== this.bucket || parsed.search ||
            parsed.username || parsed.password || !/^[1-9][0-9]*$/.test(generation))
            throw Error("FORWARD_READBACK_SCOPE");
        if (!forwardParentReadbackUris().includes(uri) && uri !== forwardClaimReadbackUri(generation))
            throw Error("FORWARD_READBACK_SCOPE");
        const name = parsed.pathname.slice(1);
        const token = await this.verifiedAccessToken(signal);
        const endpoint = new URL(`https://storage.googleapis.com/storage/v1/b/${this.bucket}/o/${encodeURIComponent(name)}`);
        endpoint.search = new URLSearchParams({alt: "media", generation, ifGenerationMatch: generation}).toString();
        const response = await this.http(endpoint, {method: "GET", redirect: "error", signal,
            headers: {authorization: `Bearer ${token}`}});
        if (!response.ok || response.headers.get("x-goog-generation") !== generation) {
            await response.body?.cancel();
            throw Error("FORWARD_READBACK_GENERATION_UNCONFIRMED");
        }
        const body: unknown = await response.json();
        if (!body || typeof body !== "object" || Array.isArray(body)) throw Error("FORWARD_READBACK_FORMAT");
        return body;
    }

    /** Only the exact verified decision may claim this slot. */
    async claimMission001Forward(
        nonce: string,
        signal: AbortSignal,
        decisionSha256?: string
    ): Promise<string> {
        assertForwardExecutionAuthorized(nonce, decisionSha256);
        if (this.bucket !== "pbos-genesis-staging-mb03-dispatch-journal") throw Error("SUCCESSOR_JOURNAL_BUCKET");
        // The protected controller must send this claim through the private relay.
        // A lost response never falls back to a direct write.
        if (!this.a1Journal || !this.rehearsalCurrent || !await this.rehearsalCurrent())
            throw Error("A1_FORWARD_JOURNAL_AUTHORITY");
        signal.throwIfAborted();
        const generation = await this.a1Journal(expectedForwardClaim(nonce, decisionSha256));
        signal.throwIfAborted();
        if (!/^[1-9][0-9]{0,19}$/.test(generation) || !await this.rehearsalCurrent())
            throw Error("A1_FORWARD_JOURNAL_UNCONFIRMED");
        return generation;
    }

    private confirmedGeneration(value: unknown, name: string, diagnostic: string): string {
        const receipt = value as { bucket?: unknown; name?: unknown; generation?: unknown } | null;
        if (receipt?.bucket !== this.bucket || receipt.name !== name ||
            typeof receipt.generation !== "string" || !/^[1-9][0-9]*$/.test(receipt.generation)) {
            throw Error(diagnostic);
        }
        return receipt.generation;
    }

    private async createOnly(name: string, data: unknown, signal: AbortSignal): Promise<Response> {
        const endpoint = new URL(`https://storage.googleapis.com/upload/storage/v1/b/${this.bucket}/o`);
        endpoint.search = new URLSearchParams({ uploadType: "media", name, ifGenerationMatch: "0" }).toString();
        const token = await this.verifiedAccessToken(signal);
        if (this.bucket === storagePolicy.rehearsalJournalBucket && this.rehearsalCurrent &&
            !await this.rehearsalCurrent()) throw Error("REHEARSAL_JOURNAL_REVOKED");
        signal.throwIfAborted();
        return this.http(endpoint, { method: "POST", redirect: "error", signal,
            headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
            body: evidenceJson(data) });
    }
}
