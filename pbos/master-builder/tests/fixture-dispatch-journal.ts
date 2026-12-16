import { expect, vi } from "vitest";
import { GcsRemoteDispatchJournal } from "../remote-dispatch-journal";

// Preserve the fake bucket across new journal clients, as GCS does across controller restarts.
export function fixtureDispatchBucket(afterCreate?: () => void, bucketName = "fixture-pbos-only") {
    const objects = new Map<string, string>();
    const transport = vi.fn<typeof fetch>(async (input, init) => {
        const url = new URL(String(input));
        if (init?.method === "GET" && url.pathname.includes("/o/")) {
            const name = decodeURIComponent(url.pathname.split("/o/")[1]);
            if (objects.has(name)) return Response.json({ generation: "1" });
            return Response.json({ error: { code: 404, message: "No such object: " + bucketName + "/" + name } }, { status: 404 });
        }
        if (init?.method === "GET") return Response.json({ retentionPolicy: { isLocked: true, retentionPeriod: "31536000" },
            iamConfiguration: { publicAccessPrevention: "enforced", uniformBucketLevelAccess: { enabled: true } } });
        expect(url.origin).toBe("https://storage.googleapis.com");
        expect(url.searchParams.get("ifGenerationMatch")).toBe("0");
        expect(init?.method).toBe("POST");
        const key = url.searchParams.get("name")!;
        if (objects.has(key)) return new Response(null, { status: 412 });
        objects.set(key, String(init?.body));
        afterCreate?.();
        return Response.json({ kind: "storage#object", bucket: bucketName, name: key, generation: "1" });
    });
    return {
        objects,
        open: () => new GcsRemoteDispatchJournal(bucketName, async () => "fixture-journal-token", transport)
    };
}
