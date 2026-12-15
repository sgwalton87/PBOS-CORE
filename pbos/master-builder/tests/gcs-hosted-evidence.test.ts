import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chmodSync, mkdtempSync, realpathSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { GcsHostedEvidence } from "../gcs-hosted-evidence";
import { prepareHostedEvidence } from "../prepared-evidence";
import { evidenceDigest } from "../remote-attestation";
import { verifyEvidenceMount } from "../../tools/mb03-protected-playbook-codex";

describe("hosted evidence publication", () => {
    let directory: string;
    beforeEach(() => { directory = realpathSync(mkdtempSync(join(tmpdir(), "mb03-evidence-"))); });
    afterEach(() => {
        vi.unstubAllEnvs();
        vi.restoreAllMocks();
        rmSync(directory, { recursive: true });
    });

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
    it("publishes exactly the reviewed artifact after a delay and input mutation", async () => {
        const input = { label: "résultat" };
        const prepared = prepareHostedEvidence(input);
        expect(Object.isFrozen(prepared)).toBe(true);
        input.label = "changed";
        vi.spyOn(Date, "now").mockReturnValue(prepared.expiresAt - 1);
        const { writer, http } = archive(200, "exact");
        expect(await writer.preservePrepared(prepared.body, prepared.digest)).toBe(prepared.digest);
        expect(http.mock.calls[0][1]?.body).toBe(prepared.body);
        expect(JSON.parse(prepared.body).value.label).toBe("résultat");
        expect(new URL(String(http.mock.calls[0][0])).searchParams.get("name")).toBe(prepared.name);
        expect(Date.parse(JSON.parse(prepared.body).retainUntil) - Date.now()).toBeGreaterThanOrEqual(90 * 86400000);
    });

    it("refuses changed bytes, route, retention, execution and expired artifacts before credentials", async () => {
        const token = vi.fn(async () => "fixture");
        const writer = new GcsHostedEvidence(directory, token);
        const job = "pbos-mb03-playbook-rehearsal";
        vi.stubEnv("CLOUD_RUN_JOB", job);
        vi.stubEnv("PBOS_REHEARSAL_STORAGE_ID", "1de355a4-a25a-44bd-8086-ba546b5613b0");
        vi.stubEnv("CLOUD_RUN_EXECUTION", undefined);
        expect(() => prepareHostedEvidence({})).toThrow(/execution/);
        vi.stubEnv("CLOUD_RUN_EXECUTION", job + "-a");
        const { body, digest, expiresAt } = prepareHostedEvidence({});
        await expect(writer.preservePrepared(body + " ", digest)).rejects.toThrow(/digest/);
        const short = body.replace(JSON.parse(body).retainUntil, new Date().toISOString());
        await expect(writer.preservePrepared(short, evidenceDigest(short))).rejects.toThrow(/retention/);
        vi.stubEnv("CLOUD_RUN_EXECUTION", job + "-b");
        await expect(writer.preservePrepared(body, digest)).rejects.toThrow(/binding/);
        vi.stubEnv("CLOUD_RUN_EXECUTION", job + "-a");
        vi.stubEnv("PBOS_REHEARSAL_STORAGE_ID", "9397d8a8-a7d8-4274-a72b-7f7490fb2543");
        await expect(writer.preservePrepared(body, digest)).rejects.toThrow(/binding/);
        vi.spyOn(Date, "now").mockReturnValue(expiresAt);
        await expect(writer.preservePrepared(body, digest)).rejects.toThrow(/freshness/);
        expect(token).not.toHaveBeenCalled();
    });

    it("rechecks expiry after awaiting identity", async () => {
        const prepared = prepareHostedEvidence({});
        const http = vi.fn<typeof fetch>();
        const writer = new GcsHostedEvidence(directory, async () => {
            vi.spyOn(Date, "now").mockReturnValue(prepared.expiresAt);
            return "fixture";
        }, http);
        await expect(writer.preservePrepared(prepared.body, prepared.digest)).rejects.toThrow(/freshness/);
        expect(http).not.toHaveBeenCalled();
    });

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

    it("reads the exact retained envelope only from the routed rehearsal object", async () => {
        const id = "2e5462a1-ca62-4c54-a647-c210ec13bbc1";
        vi.stubEnv("CLOUD_RUN_JOB", "pbos-mb03-playbook-rehearsal");
        vi.stubEnv("PBOS_REHEARSAL_STORAGE_ID", id);
        const bytes = '{\n  "value": "résultat",\n  "retainUntil": "2027-12-01T00:00:00.000Z"\n}\n';
        const digest = evidenceDigest(bytes);
        writeFileSync(join(directory, digest), bytes, {mode: 0o600});
        const token = vi.fn(async () => "fixture");
        const http = vi.fn<typeof fetch>(async (input, init) => {
            const url = new URL(String(input));
            expect(url.origin + url.pathname).toBe("https://storage.googleapis.com/storage/v1/b/" +
                "pbos-genesis-staging-mb03-rehearsal/o/" + encodeURIComponent(`rehearsals/${id}/evidence/${digest}`));
            expect(url.searchParams.get("alt")).toBe("media");
            expect(init).toMatchObject({method: "GET", redirect: "error", headers: {authorization: "Bearer fixture"}});
            return new Response(bytes, {headers: {"x-goog-generation": "7"}});
        });
        await expect(new GcsHostedEvidence(directory, token, http).readBytes(digest)).resolves.toEqual(Buffer.from(bytes));
        expect(token).toHaveBeenCalledOnce();
        expect(http).toHaveBeenCalledOnce();
    });

    it.each(["7", "8"])("requires the publisher-signed current object generation before publication (%s)", async returned => {
        const bytes = Buffer.from("exact fixture bytes");
        const digest = evidenceDigest(bytes);
        writeFileSync(join(directory, digest), bytes, {mode: 0o600});
        const http = vi.fn<typeof fetch>(async (input, init) => {
            expect(init?.method).toBe("GET");
            const url = new URL(String(input));
            expect(url.searchParams.get("ifGenerationMatch")).toBe("7");
            expect(url.searchParams.has("generation")).toBe(false);
            return new Response(bytes, {headers: {"x-goog-generation": returned}});
        });
        const result = new GcsHostedEvidence(directory, async () => "fixture", http).readBytes(digest, "7");
        if (returned === "7") await expect(result).resolves.toEqual(bytes);
        else await expect(result).rejects.toThrow("generation");
        expect(http).toHaveBeenCalledOnce();
    });

    it.each(["invalid identity", "different digest", "public mode", "oversized", "symlink"])(
        "rejects %s before requesting provider data", async fault => {
            const bytes = "archive fixture";
            const digest = evidenceDigest(bytes);
            const file = join(directory, digest);
            if (fault === "symlink") {
                const target = join(directory, "unverified");
                writeFileSync(target, bytes, {mode: 0o600});
                symlinkSync(target, file);
            } else {
                writeFileSync(file, fault === "different digest" ? "changed" : bytes, {mode: 0o600});
                if (fault === "public mode") chmodSync(file, 0o644);
                if (fault === "oversized") truncateSync(file, 8 * 1024 * 1024 + 1);
            }
            const token = vi.fn();
            const http = vi.fn<typeof fetch>();
            const archive = new GcsHostedEvidence(directory, token, http);
            await expect(archive.readBytes(fault === "invalid identity" ? "../unverified" : digest)).rejects.toThrow();
            expect(token).not.toHaveBeenCalled();
            expect(http).not.toHaveBeenCalled();
        });

    it.each(["absent", "missing generation", "different bytes", "truncated", "overlong"] as const)(
        "rejects a mounted match when the provider is %s", async fault => {
            const bytes = "archive fixture";
            const digest = evidenceDigest(bytes);
            writeFileSync(join(directory, digest), bytes, {mode: 0o600});
            const responses = {"absent": new Response(null, {status: 404}), "missing generation": new Response(bytes),
                "different bytes": new Response("freshly changed", {headers: {"x-goog-generation": "7"}}),
                "truncated": new Response(bytes.slice(0, -1), {headers: {"x-goog-generation": "7"}}),
                "overlong": new Response(bytes + "!", {headers: {"x-goog-generation": "7"}})};
            const http = vi.fn<typeof fetch>(async () => responses[fault]);
            await expect(new GcsHostedEvidence(directory, async () => "fixture", http).readBytes(digest))
                .rejects.toThrow(/Existing evidence/);
            expect(http).toHaveBeenCalledExactlyOnceWith(expect.any(URL), expect.objectContaining({method: "GET"}));
        });

    it("refuses the probe with mission execution enabled", async () => {
        await expect(verifyEvidenceMount({ PBOS_MISSION_EXECUTION_APPROVED: "true" })).rejects.toThrow(/disabled/);
    });
});
