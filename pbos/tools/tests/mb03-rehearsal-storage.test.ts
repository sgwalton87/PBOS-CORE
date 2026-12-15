import { GcsRemoteDispatchJournal } from "../../master-builder/remote-dispatch-journal";
import { createRemotePlaybookMission } from "../../master-builder/playbook-remote-mission";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { GcsHostedEvidence } from "../../master-builder/gcs-hosted-evidence";
import { prepareHostedEvidence } from "../../master-builder/prepared-evidence";
import { evidenceDigest } from "../../master-builder/remote-attestation";
import { verifyStateWriter } from "../mb03-protected-playbook-codex";
const { stateRequest } = require("../../genesis-state/gcs-state-request.cjs");

const id = "1e921730-252c-44fd-8d3d-c01c41248fcb";
const bucket = "pbos-genesis-staging-mb03-rehearsal";
const job = "pbos-mb03-playbook-rehearsal";
afterEach(() => vi.unstubAllEnvs());

it("routes a generation-fenced replacement, its lock and retained evidence to one disposable rehearsal", async () => {
    vi.stubEnv("CLOUD_RUN_JOB", job);
    vi.stubEnv("CLOUD_RUN_EXECUTION", job + "-fixture");
    vi.stubEnv("PBOS_REHEARSAL_STORAGE_ID", id);
    const object = "synthetic/genesis-state.json";
    const requests: string[] = [];
    const http = vi.fn(async (url: URL, init: RequestInit) => {
        const name = url.searchParams.get("name") ?? decodeURIComponent(url.pathname.split("/o/")[1]);
        expect(url.pathname).toContain("/b/" + bucket + "/");
        requests.push([init.method, name, url.searchParams.get("ifGenerationMatch")].join(" "));
        if (init.method === "DELETE") return new Response(null, {status: 204});
        expect(url.searchParams.getAll("uploadType")).toEqual(["media"]);
        expect(init.redirect).toBe("error");
        expect(init.body).toBe(name.endsWith(".lock") ? JSON.stringify({ expectedGeneration: "49" }) : "fixture");
        return Response.json({bucket, name, generation: "51", md5Hash: createHash("md5").update(String(init.body)).digest("base64")});
    });
    await stateRequest({object, op:"replace", generation:"49", bytes:"fixture", token:"fixture"}, http);
    const state = "rehearsals/" + id + "/state/genesis-state.json";
    expect(requests).toEqual(["POST " + state + ".lock 0", "POST " + state + " 49", "DELETE " + state + ".lock 51"]);
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "rehearsal-evidence-")));
    try {
        const archive = new GcsHostedEvidence(dir, async () => "fixture", async (input, init) => {
            const url = new URL(String(input));
            expect(init).toMatchObject({method:"POST", redirect:"error"});
            expect(url.searchParams.getAll("uploadType")).toEqual(["media"]);
            const bytes = String(init?.body);
            const hash = evidenceDigest(bytes);
            expect(url.pathname).toBe("/upload/storage/v1/b/" + bucket + "/o");
            expect(url.searchParams.get("name")).toBe("rehearsals/" + id + "/evidence/" + hash);
            expect(url.searchParams.get("ifGenerationMatch")).toBe("0");
            writeFileSync(join(dir, hash), bytes, {mode: 0o600});
            return Response.json({bucket, name:url.searchParams.get("name"), generation:"71", size:String(Buffer.byteLength(bytes))});
        });
        await expect(archive.preserve({fixture:true})).rejects.toThrow("Reviewed rehearsal artifact required");
        const prepared = prepareHostedEvidence({fixture:true});
        expect(await archive.preservePrepared(prepared.body, prepared.digest)).toBe(prepared.digest);
    } finally { rmSync(dir, {recursive:true, force:true}); }
});

it.each([[job, undefined], [job, "../synthetic"], ["pbos-mb03-playbook-codex", id],
    ["pbos-mb03-playbook-readiness", id], ["other-job", undefined]])(
    "refuses invalid routing before storage I/O (%s, %s)", async (host, storageId) => {
        vi.stubEnv("CLOUD_RUN_JOB", host);
        vi.stubEnv("PBOS_REHEARSAL_STORAGE_ID", storageId);
        const http = vi.fn();
        await expect(stateRequest({object:"synthetic/genesis-state.json", op:"read", token:"fixture"}, http))
            .rejects.toThrow(/STORAGE_BINDING/);
        expect(http).not.toHaveBeenCalled();
    });

it("rejects a lost child routing environment before requesting a credential", () => {
    const result = spawnSync(process.execPath, [require.resolve("../../genesis-state/gcs-state-request.cjs")], {
        env: {}, encoding:"utf8", timeout:2000, input:JSON.stringify({
            expectedStateRoot:"gs://" + bucket + "/rehearsals/" + id + "/state",
            object:"synthetic/genesis-state.json", op:"read"
        })
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toBe("STATE_STORAGE_BINDING");
});

it("refuses a rehearsal evidence write without its storage ID before obtaining a token", async () => {
    vi.stubEnv("CLOUD_RUN_JOB", job);
    vi.stubEnv("PBOS_REHEARSAL_STORAGE_ID", undefined);
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "rehearsal-evidence-")));
    try {
        const token = vi.fn(), http = vi.fn();
        await expect(new GcsHostedEvidence(dir, token, http).preserve({fixture:true})).rejects.toThrow("STATE_STORAGE_BINDING");
        expect(token).not.toHaveBeenCalled();
        expect(http).not.toHaveBeenCalled();
    } finally { rmSync(dir, {recursive:true, force:true}); }
});

it("checks the rehearsal task and service account before issuing a scratch credential", async () => {
    vi.stubEnv("CLOUD_RUN_JOB", job);
    vi.stubEnv("PBOS_REHEARSAL_STORAGE_ID", id);
    const env = {CLOUD_RUN_JOB: job, PBOS_REHEARSAL_STORAGE_ID: id,
        PBOS_EXPECTED_RUNTIME_SERVICE_ACCOUNT: "pbos-mb03-playbook-codex@pbos-genesis-staging.iam.gserviceaccount.com",
        CLOUD_RUN_TASK_COUNT:"1", CLOUD_RUN_TASK_INDEX:"0", CLOUD_RUN_TASK_ATTEMPT:"0",
        PBOS_MISSION_EXECUTION_APPROVED:"false"};
    const http = vi.fn(async () => new Response("different-account", {headers:{"metadata-flavor":"Google"}}));
    vi.stubGlobal("fetch", http);
    try {
        for (const change of [{CLOUD_RUN_TASK_ATTEMPT:"1"}, {CLOUD_RUN_TASK_COUNT:"2"}, {PBOS_MISSION_EXECUTION_APPROVED:"true"}]) {
            await expect(verifyStateWriter({...env, ...change})).rejects.toThrow("MB03_PROBE_IDENTITY");
        }
        expect(http).not.toHaveBeenCalled();
        await expect(verifyStateWriter(env)).rejects.toThrow("MB03_PROBE_IDENTITY");
        expect(http).toHaveBeenCalledTimes(1);
        expect(http.mock.calls[0]).toContain("http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/email");
    } finally { vi.unstubAllGlobals(); }
});

it("holds a state update at the lock when the write receipt names another bucket", async () => {
    vi.stubEnv("CLOUD_RUN_JOB", job);
    vi.stubEnv("PBOS_REHEARSAL_STORAGE_ID", id);
    const http = vi.fn(async (url: URL, init: RequestInit) => Response.json({
        name:url.searchParams.get("name"), bucket:"unrelated", generation:"51",
        md5Hash:createHash("md5").update(String(init.body)).digest("base64")
    }));
    await expect(stateRequest({object:"synthetic/genesis-state.json", op:"replace", generation:"49", bytes:"fixture", token:"fixture"}, http))
        .rejects.toThrow("STATE_RECEIPT");
    expect(http).toHaveBeenCalledTimes(1);
});

it.each([
    { lock: 412, state: 200, failure: "STATE_LOCK_HELD", operations: ["lock"] },
    { lock: 403, state: 200, failure: "STATE_HTTP_403", operations: ["lock"] },
    { lock: 200, state: 412, failure: "STATE_STALE_GENERATION", operations: ["lock", "replace", "release"] },
    { lock: 200, state: 403, failure: "STATE_HTTP_403", operations: ["lock", "replace"] },
    { lock: 200, state: 503, failure: "STATE_HTTP_503", operations: ["lock", "replace"] },
])("stops on simulated lock $lock and state $state responses without replay", async ({ lock, state, failure, operations }) => {
    vi.stubEnv("CLOUD_RUN_JOB", job);
    vi.stubEnv("PBOS_REHEARSAL_STORAGE_ID", id);
    const target = "rehearsals/" + id + "/state/genesis-state.json";
    const observed: string[] = [];
    const http = async (url: URL, init: RequestInit) => {
        expect(init.redirect).toBe("error");
        if (init.method === "DELETE") {
            observed.push("release");
            expect(decodeURIComponent(url.pathname)).toBe("/storage/v1/b/" + bucket + "/o/" + target + ".lock");
            expect(url.searchParams.getAll("ifGenerationMatch")).toEqual(["51"]);
            return new Response(null, {status:204});
        }
        const name = url.searchParams.get("name");
        const locking = name === target + ".lock";
        observed.push(locking ? "lock" : "replace");
        expect(init.method).toBe("POST");
        expect(name).toBe(locking ? target + ".lock" : target);
        expect(url.searchParams.getAll("uploadType")).toEqual(["media"]);
        expect(url.searchParams.getAll("ifGenerationMatch")).toEqual([locking ? "0" : "49"]);
        const status = locking ? lock : state;
        if (status !== 200) return new Response(null, {status});
        return Response.json({bucket, name, generation:"51", md5Hash:createHash("md5").update(String(init.body)).digest("base64")});
    };
    await expect(stateRequest({object:"synthetic/genesis-state.json", op:"replace", generation:"49",
        bytes:"fixture", token:"fixture"}, http)).rejects.toThrow(failure);
    expect(observed).toEqual(operations);
});

it.each([403, 412, 503])("does not repeat a journal media insert after HTTP %i", async status => {
    const journal = bucket + "-journal";
    const http = vi.fn<typeof fetch>()
        .mockResolvedValueOnce(Response.json({retentionPolicy:{isLocked:true, retentionPeriod:"31536000"},
            iamConfiguration:{publicAccessPrevention:"enforced", uniformBucketLevelAccess:{enabled:true}}}))
        .mockResolvedValueOnce(new Response(null, {status}));
    const writer = new GcsRemoteDispatchJournal(journal, async () => "fixture", http).forRehearsal();
    const mission = createRemotePlaybookMission("a".repeat(40), "fixture-worker", "mb03-rehearsal-" + id, id,
        {missionId:"MB03-MISSION-001", before:"reviewed input", after:"fixture output"});
    const pending = writer.reserve({mission, authorityId:"fixture", fence:"fixture", approvalDigest:"b".repeat(64),
        deadline:new Date(Date.now() + 60000).toISOString()}, new AbortController().signal);
    await expect(pending).rejects.toThrow(status === 412 ? /already reserved/ : /refused admission/);
    expect(http.mock.calls.map(([, init]) => init?.method)).toEqual(["GET", "POST"]);
    const [input, init] = http.mock.calls[1];
    const url = new URL(String(input));
    expect(url.origin + url.pathname).toBe("https://storage.googleapis.com/upload/storage/v1/b/" + journal + "/o");
    expect(url.searchParams.getAll("name")).toEqual(["pbos-dispatch/rehearsals/" + id]);
    expect(url.searchParams.getAll("uploadType")).toEqual(["media"]);
    expect(url.searchParams.getAll("ifGenerationMatch")).toEqual(["0"]);
    expect(init?.redirect).toBe("error");
});

it("binds the exact prepared UTF-8 body to the offline authorization matrix without conferring trust", () => {
    vi.stubEnv("CLOUD_RUN_JOB", job);
    vi.stubEnv("CLOUD_RUN_EXECUTION", job + "-fixture");
    vi.stubEnv("PBOS_REHEARSAL_STORAGE_ID", "1de355a4-a25a-44bd-8086-ba546b5613b0");
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-12T20:00:00Z"));
    try {
        const prepared = prepareHostedEvidence({ label: "résultat" });
        const result = spawnSync("python3", ["-B", "-c", `
import sys,json
from test_provider_evidence_review import fixture, SOURCE, NOW, v
body = sys.stdin.buffer.read()
packet = fixture(body)
review = v.review(packet, SOURCE, NOW, body)
print(json.dumps([packet["decisions"][7]["object"], review["status"], review["authorizedToExecute"]]))
`], {cwd: join(__dirname, "../../../scripts/mb03_review"), input:prepared.body, encoding:"utf8", timeout:10000});
        expect(result.status, result.stderr).toBe(0);
        expect(JSON.parse(result.stdout)).toEqual([prepared.name, "MISSING_VALIDATOR_RECEIPT", false]);
    } finally { clock.mockRestore(); }
}, 15000);
