import { describe, expect, it, vi } from "vitest";
import { GcsRemoteDispatchJournal } from "../pbos/master-builder/remote-dispatch-journal";
import { forwardClaimReadbackUri, forwardParentReadbackUris } from "../pbos/production-runtime/mission-forward-claim";

const bucket = "pbos-genesis-staging-mb03-dispatch-journal";
const child = forwardClaimReadbackUri("1234567890123456789");
const protection = () => ({
    retentionPolicy: { isLocked: true, retentionPeriod: "31536000" },
    iamConfiguration: { publicAccessPrevention: "enforced", uniformBucketLevelAccess: { enabled: true } }
});

function fixture(response?: Response) {
    const token = vi.fn(async (_signal: AbortSignal) => "synthetic-read-token");
    const http = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(protection()));
    if (response) http.mockResolvedValueOnce(response);
    const journal = new GcsRemoteDispatchJournal(bucket, token, http);
    const signal = new AbortController().signal;
    return { token, http, journal, signal };
}

describe("authenticated immutable forward journal readback", () => {
    it.each([...forwardParentReadbackUris(), child])("reads only the exact allowlisted generation: %s", async uri => {
        const parsed = new URL(uri);
        const generation = parsed.hash.slice(1);
        const body = { fixture: "exact-generation-body" };
        const f = fixture(Response.json(body, { headers: { "x-goog-generation": generation } }));

        await expect(f.journal.readMission001ForwardReservation(uri, f.signal)).resolves.toEqual(body);
        expect(f.token).toHaveBeenCalledExactlyOnceWith(f.signal);
        expect(f.http).toHaveBeenCalledTimes(2);
        const [metadata, media] = f.http.mock.calls;
        const metadataUrl = new URL(String(metadata[0]));
        expect(metadataUrl.origin).toBe("https://storage.googleapis.com");
        expect(metadataUrl.pathname).toBe(`/storage/v1/b/${bucket}`);
        const mediaUrl = new URL(String(media[0]));
        expect(mediaUrl.origin).toBe("https://storage.googleapis.com");
        expect(mediaUrl.pathname).toBe(`/storage/v1/b/${bucket}/o/${encodeURIComponent(parsed.pathname.slice(1))}`);
        expect(Object.fromEntries(mediaUrl.searchParams)).toEqual({
            alt: "media", generation, ifGenerationMatch: generation
        });
        for (const [, options] of f.http.mock.calls) {
            expect(options).toEqual({ method: "GET", redirect: "error", signal: f.signal,
                headers: { authorization: "Bearer synthetic-read-token" } });
        }
    });

    it.each([
        child.replace("gs:", "https:"),
        child.replace(bucket, "unrelated-protected-bucket"),
        child.replace("/pbos-dispatch/", "/other-prefix/"),
        child.replace("#", "?alt=media#"),
        child.replace("gs://", "gs://credential@"),
        child.split("#")[0],
        child.replace(/#[0-9]+$/, "#0"),
        child.replace(/#[0-9]+$/, "#latest"),
        forwardParentReadbackUris()[0] + "0",
        "not a URI"
    ])("rejects invalid scope before acquiring credentials: %s", async uri => {
        const f = fixture();
        await expect(f.journal.readMission001ForwardReservation(uri, f.signal)).rejects.toThrow();
        expect(f.token).not.toHaveBeenCalled();
        expect(f.http).not.toHaveBeenCalled();
    });

    it.each([undefined, "999"])("rejects an unconfirmed response generation: %s", async generation => {
        const f = fixture(Response.json({}, { headers: generation ? { "x-goog-generation": generation } : {} }));
        await expect(f.journal.readMission001ForwardReservation(child, f.signal))
            .rejects.toThrow("FORWARD_READBACK_GENERATION_UNCONFIRMED");
        expect(f.http).toHaveBeenCalledTimes(2);
    });

    it.each([403, 404, 412, 500])("fails closed without retry on media HTTP %s", async status => {
        const f = fixture(new Response(null, { status, headers: { "x-goog-generation": "1234567890123456789" } }));
        await expect(f.journal.readMission001ForwardReservation(child, f.signal))
            .rejects.toThrow("FORWARD_READBACK_GENERATION_UNCONFIRMED");
        expect(f.http).toHaveBeenCalledTimes(2);
    });

    it("does not contact GCS when token acquisition is denied", async () => {
        const f = fixture();
        f.token.mockRejectedValueOnce(Error("synthetic credential denial"));
        await expect(f.journal.readMission001ForwardReservation(child, f.signal))
            .rejects.toThrow("synthetic credential denial");
        expect(f.token).toHaveBeenCalledOnce();
        expect(f.http).not.toHaveBeenCalled();
    });

    it.each(["", "token with whitespace"])("rejects unusable credentials without HTTP: %s", async token => {
        const f = fixture();
        f.token.mockResolvedValueOnce(token);
        await expect(f.journal.readMission001ForwardReservation(child, f.signal))
            .rejects.toThrow("Dispatch journal credential unavailable");
        expect(f.http).not.toHaveBeenCalled();
    });

    it.each(["unlocked", "short retention", "public access", "lifecycle", "denied metadata"])(
        "requires protection before reading any reservation: %s", async scenario => {
            const f = fixture();
            const metadata: ReturnType<typeof protection> & { lifecycle?: { rule: unknown[] } } = protection();
            if (scenario === "unlocked") metadata.retentionPolicy.isLocked = false;
            if (scenario === "short retention") metadata.retentionPolicy.retentionPeriod = "31535999";
            if (scenario === "public access") metadata.iamConfiguration.publicAccessPrevention = "inherited";
            if (scenario === "lifecycle") metadata.lifecycle = { rule: [{}] };
            f.http.mockReset().mockResolvedValueOnce(scenario === "denied metadata"
                ? new Response(null, { status: 403 }) : Response.json(metadata));
            await expect(f.journal.readMission001ForwardReservation(child, f.signal)).rejects.toThrow();
            expect(f.http).toHaveBeenCalledOnce();
        }
    );

    it.each(["network", "lost body"])("does not retry an interrupted read: %s", async failure => {
        const f = fixture();
        if (failure === "network") f.http.mockRejectedValueOnce(Error("synthetic network loss"));
        else {
            const response = Response.json({}, { headers: { "x-goog-generation": "1234567890123456789" } });
            vi.spyOn(response, "json").mockRejectedValueOnce(Error("synthetic body loss"));
            f.http.mockResolvedValueOnce(response);
        }
        await expect(f.journal.readMission001ForwardReservation(child, f.signal)).rejects.toThrow(/synthetic/);
        expect(f.token).toHaveBeenCalledOnce();
        expect(f.http).toHaveBeenCalledTimes(2);
        expect(f.http.mock.calls.every(([, options]) => options?.method === "GET")).toBe(true);
    });
});
