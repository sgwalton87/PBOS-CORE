import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, realpathSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { GcsHostedEvidence } from "../gcs-hosted-evidence";
import { evidenceDigest } from "../remote-attestation";
import { verifyEvidenceMount } from "../../tools/mb03-protected-playbook-codex";

describe("hosted evidence publication", () => {
    let directory: string;
    beforeEach(() => { directory = realpathSync(mkdtempSync(join(tmpdir(), "mb03-evidence-"))); });
    afterEach(() => { rmSync(directory, { recursive: true }); });

    function archive(status: number, mounted: "exact" | "corrupt" | "absent") {
        let stored = "";
        const http = vi.fn<typeof fetch>(async (url, init) => {
            const endpoint = new URL(String(url));
            if (init?.method === "GET") {
                const expected = "synthetic/evidence/" + evidenceDigest(stored);
                expect(endpoint.pathname).toBe("/storage/v1/b/pbos-genesis-staging-mb03-execution-state/o/" + encodeURIComponent(expected));
                expect(endpoint.searchParams.get("alt")).toBe("media");
                expect(init.redirect).toBe("error");
                return new Response(stored, {headers: {"x-goog-generation":"7"}});
            }
            const bytes = String(init?.body);
            stored = bytes;
            const digest = evidenceDigest(bytes);
            expect(endpoint.origin + endpoint.pathname).toBe("https://storage.googleapis.com/upload/storage/v1/b/pbos-genesis-staging-mb03-execution-state/o");
            expect(endpoint.searchParams.get("ifGenerationMatch")).toBe("0");
            expect(endpoint.searchParams.get("name")).toBe("synthetic/evidence/" + digest);
            expect(init?.method).toBe("POST");
            expect(init?.redirect).toBe("error");
            if (mounted !== "absent") writeFileSync(join(directory, digest), mounted === "exact" ? bytes : "{}", { mode: 0o600 });
            if (status === 200) return Response.json({ bucket:"pbos-genesis-staging-mb03-execution-state",
                name:endpoint.searchParams.get("name"), generation:"7", size:String(Buffer.byteLength(bytes)),
                md5Hash:new Headers(init?.headers).get("content-md5") });
            return new Response(null, { status });
        });
        return { writer: new GcsHostedEvidence(directory, async () => "fixture", http), http };
    }
    it.each([200, 412])("requires exact mounted bytes after status %i", async status => {
        const { writer, http } = archive(status, "exact");
        expect(await writer.preserve({ fixture: true })).toMatch(/^[a-f0-9]{64}$/);
        expect(http).toHaveBeenCalledTimes(status === 412 ? 2 : 1);
    });
    it.each([200, 412])("rejects mismatched bytes after status %i", async status => {
        await expect(archive(status, "corrupt").writer.preserve({})).rejects.toThrow(/digest mismatch/);
    });
    it("rejects a wrong or unpopulated mount", async () => {
        await expect(archive(200, "absent").writer.preserve({})).rejects.toThrow(/ENOENT/);
    });
    it("rejects denied write even with a readable artifact", async () => {
        await expect(archive(403, "exact").writer.preserve({})).rejects.toThrow(/refused/);
    });
    it.each([200, 412])("rejects an unrelated provider result even when the mount has matching bytes (HTTP %i)", async status => {
        const http = vi.fn<typeof fetch>(async (_url, init) => {
            if (init?.method === "GET") return new Response("unrelated", {headers: {"x-goog-generation":"7"}});
            const bytes = String(init?.body);
            writeFileSync(join(directory, evidenceDigest(bytes)), bytes, { mode: 0o600 });
            return status === 200 ? Response.json({bucket:"unrelated", name:"wrong", generation:"7"}) : new Response(null, {status});
        });
        await expect(new GcsHostedEvidence(directory, async () => "fixture", http).preserve({fixture:true}))
            .rejects.toThrow(/receipt|existing evidence/i);
        expect(http.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
    });

    it.each(["committed", "absent", "corrupt"])("reconciles a lost upload acknowledgment against the exact object (%s)", async outcome => {
        let stored = "";
        let name = "";
        const methods: string[] = [];
        const http = vi.fn<typeof fetch>(async (input, init) => {
            const url = new URL(String(input));
            methods.push(String(init?.method));
            if (init?.method === "POST") {
                stored = String(init.body);
                name = "synthetic/evidence/" + evidenceDigest(stored);
                expect(url.searchParams.get("name")).toBe(name);
                // A warm mount can outlast a provider-side object.
                writeFileSync(join(directory, evidenceDigest(stored)), stored, { mode: 0o600 });
                throw new TypeError("Fixture lost connection after upload");
            }
            expect(url.pathname).toBe("/storage/v1/b/pbos-genesis-staging-mb03-execution-state/o/" + encodeURIComponent(name));
            if (outcome === "absent") return new Response(null, {status:404});
            return new Response(outcome === "committed" ? stored : stored + "x", {headers:{"x-goog-generation":"9"}});
        });
        const result = new GcsHostedEvidence(directory, async () => "fixture", http).preserve({fixture:true});
        if (outcome === "committed") expect(await result).toBe(evidenceDigest(stored));
        else await expect(result).rejects.toThrow(/Existing evidence/);
        expect(methods).toEqual(["POST", "GET"]);
    });

    it.each(["committed", "absent", "corrupt"])(
        "reconciles an interrupted 200 acknowledgment against the exact object (%s)", async outcome => {
            let stored = "";
            const http = vi.fn<typeof fetch>(async (input, init) => {
                if (init?.method === "POST") {
                    stored = String(init.body);
                    writeFileSync(join(directory, evidenceDigest(stored)), stored, { mode: 0o600 });
                    // The upload committed before the acknowledgment body was interrupted.
                    return new Response('{"bucket":', { status: 200 });
                }
                const endpoint = new URL(String(input));
                expect(endpoint.origin + endpoint.pathname).toBe("https://storage.googleapis.com/storage/v1/b/" +
                    "pbos-genesis-staging-mb03-execution-state/o/" + encodeURIComponent("synthetic/evidence/" + evidenceDigest(stored)));
                return outcome === "absent" ? new Response(null, { status: 404 }) :
                    new Response(outcome === "corrupt" ? stored + "x" : stored, { headers: { "x-goog-generation": "9" } });
            });
            const result = new GcsHostedEvidence(directory, async () => "fixture", http).preserve({ fixture: true });
            if (outcome === "committed") {
                const digest = await result;
                expect(digest).toBe(evidenceDigest(stored));
            } else {
                await expect(result).rejects.toThrow(/Existing evidence/);
            }
            expect(http.mock.calls.map(([, init]) => init?.method)).toEqual(["POST", "GET"]);
        });

    it("rejects oversized evidence before requesting a token", async () => {
        const token = vi.fn();
        await expect(new GcsHostedEvidence(directory, token).preserve("a".repeat(8 * 1024 * 1024))).rejects.toThrow(/size/);
        expect(token).not.toHaveBeenCalled();
    });
    it("refuses the probe with mission execution enabled", async () => {
        await expect(verifyEvidenceMount({ PBOS_MISSION_EXECUTION_APPROVED: "true" })).rejects.toThrow(/disabled/);
    });
});
