import { fixtureDispatchBucket } from "./fixture-dispatch-journal";
import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Sandbox } from "@vercel/sandbox";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CodexModelLeaseBroker } from "../codex-model-lease-broker";
import { createRemoteCanaryMission, CANARY_AFTER, CANARY_PATH } from "../remote-canary";
import { GcsRemoteDispatchJournal } from "../remote-dispatch-journal";
import { createRemotePlaybookMission } from "../playbook-remote-mission";
import { RemoteEvidenceArchive } from "../remote-evidence-archive";
import { HttpsModelLeaseIssuer } from "../remote-model-credential";
import { verifyProvision, verifyRemoteDisposal, verifyRemoteReturn } from "../trusted-remote-worker";
import type { RemoteWorkerBinding } from "../trusted-remote-worker";
import { probeVercelWorkerBoot, probeVercelCanary, VercelCanaryProvider } from "../vercel-remote-provider";
import storagePolicy from "../../genesis-state/mb03-storage-routes.json";

const sha = "a".repeat(40);
const modelOrigin = "https://model.example.test";
const adminOrigin = "https://control.example.test";
const adminCredential = "fixture-control-credential-only-" + "a".repeat(20);
const makeBinding = (): RemoteWorkerBinding => ({ authorityId: randomUUID(), fence: randomUUID(),
    approvalDigest: "b".repeat(64), deadline: new Date(Date.now() + 60_000).toISOString(),
    mission: createRemoteCanaryMission(sha, "fixture-worker", "fixture-state", "fixture-attempt") });

function setup(image = "fixture/canary@sha256:" + "a".repeat(64)) {
    const binding = makeBinding();
    const signer = generateKeyPairSync("ed25519");
    const timestamps = () => new Date(Date.now() + 30_000);
    const sessionId = "sandbox-fixture";
    const identity = { teamId: "team_Fixture", projectId: "prj_Fixture", token: "synthetic-controller-token" };
    const policy = { ...identity, providerId: "vercel-fixture", authorityId: binding.authorityId, sourceSha: sha, workerId: binding.mission.workerId,
        image, codexBinaryDigest: "a".repeat(64), model: "fixture-model",
        credentials: async () => identity, signer: signer.privateKey,
        dispatch: { reserve: vi.fn(async (_binding: RemoteWorkerBinding, _signal: AbortSignal) => undefined) },
        modelLeases: { modelOrigin, issue: vi.fn(async () => ({ id: binding.fence, token: "fixture-model-token", expiresAt: timestamps().toISOString() })),
            revoke: vi.fn(async () => undefined) } };
    const vm = {
        name: "",
        cwd: "/vercel/sandbox", status: "running", image: policy.image, persistent: false, expiresAt: new Date(Date.now() + 45_000),
        currentSession: () => ({ sessionId }),
        stop: vi.fn(async (): Promise<{ id: string; status: string; snapshot?: object }> => ({ id: sessionId, status: "stopped" })),
        updateNetworkPolicy: vi.fn(async (_policy: unknown) => "not-read"),
        runCommand: vi.fn(async (command: { cmd: string }) => ({ exitCode: command.cmd === "curl" ? 6 : 0,
            stdout: async () => Buffer.from(CANARY_AFTER).toString("base64") })),
    };
    const api = { create: vi.fn(async (params: { name: string }) => Object.assign(vm, { name: params.name })), get: vi.fn(async (params: { name: string }) => Object.assign(vm, { name: params.name })) };
    const provider = new VercelCanaryProvider(policy, api as unknown as Pick<typeof Sandbox, "create" | "get">);
    const signal = new AbortController().signal;
    const trust = { providerId: policy.providerId, publicKey: signer.publicKey, isolationProfile: provider.isolationProfile };
    return { provider, api, vm, signal, binding, trust, policy };
}

describe("MB-03.2 concrete SDK provider with synthetic transport", () => {
    afterEach(() => vi.unstubAllGlobals());

    it.each([307, 403, 429, 503, "transport failure"] as const)("sends one image-only SDK create on %s", async outcome => {
        const f = setup();
        const transport = vi.fn<typeof fetch>(async () => {
            if (outcome === "transport failure") throw new TypeError("synthetic connection error");
            return new Response(null, { status: outcome });
        });
        vi.stubGlobal("fetch", transport);

        await expect(probeVercelCanary(f.policy, f.signal)).rejects.toThrow(
            outcome === "transport failure" ? /create transport failed/ : new RegExp(`create returned HTTP ${outcome}`),
        );
        expect(transport).toHaveBeenCalledOnce();
        const [url, request] = transport.mock.calls[0];
        expect(new URL(String(url)).pathname).toBe("/v3/sandboxes");
        expect(request).toMatchObject({ method: "POST", redirect: "error" });
        const payload = JSON.parse(String(request?.body));
        expect(payload).not.toHaveProperty("source");
        expect(payload).toMatchObject({ image: f.policy.image, persistent: false, ports: [], timeout: 60_000,
            resources: { vcpus: 1 }, networkPolicy: { mode: "deny-all" } });
    });

    it("checks only the image boot and stops that session", async () => {
        const f = setup();
        const receipt = await probeVercelWorkerBoot(f.policy, f.signal, f.api as unknown as Pick<typeof Sandbox, "create" | "get">);
        expect(f.api.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ name: receipt.sandboxName,
            image: f.policy.image, timeout: 60_000, networkPolicy: "deny-all", resources: { vcpus: 1 }, ports: [], persistent: false }));
        expect(f.api.create.mock.calls[0][0]).not.toHaveProperty("env");
        expect(f.vm.runCommand).toHaveBeenCalledExactlyOnceWith({ cmd: "/bin/true", args: [], timeoutMs: 5000, signal: f.signal });
        expect(receipt).toMatchObject({ image: f.policy.image, sessionId: "sandbox-fixture", exitCode: 0, teardown: "stopped" });
        expect(f.vm.stop).toHaveBeenCalledOnce();
        expect(f.api.get).not.toHaveBeenCalled();
        expect(f.policy.dispatch.reserve).not.toHaveBeenCalled();
    });

    const workerRepository = "pbos-genesis/the-playbook/pbos-mb03-playbook-worker";
    const workerDigest = "sha256:16f0f932bf78ae440ba00f5e1541bfa056740fe6b7013886e1bc1131f5572e95";
    const reportedWorker = `${workerRepository}@${workerDigest}`;
    const requestedWorker = `vcr.vercel.com/${reportedWorker}`;

    it("accepts VCR's registry-relative readback on boot and governed provision", async () => {
        const f = setup(requestedWorker);
        f.vm.image = reportedWorker;
        const api = f.api as unknown as Pick<typeof Sandbox, "create" | "get">;
        const receipt = await probeVercelWorkerBoot(f.policy, f.signal, api);
        expect(receipt.image).toBe(requestedWorker);
        expect(f.vm.runCommand).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ cmd: "/bin/true" }));
        const mission = setup(requestedWorker);
        mission.vm.image = reportedWorker;
        await mission.provider.provision(mission.binding, mission.signal);
        expect(mission.api.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ image: requestedWorker }));
    });

    it.each([
        `other.example/${reportedWorker}`,
        reportedWorker.replace("pbos-genesis/", "other-team/"),
        reportedWorker.replace("the-playbook/", "other-project/"),
        reportedWorker.replace("playbook-worker@", "another-worker@"),
        reportedWorker.replace(workerDigest, "sha256:" + "b".repeat(64)),
        `${workerRepository}:latest`,
        workerDigest,
    ])("rejects a different image identity %s before running commands", async reported => {
        const f = setup(requestedWorker);
        f.vm.image = reported;
        await expect(probeVercelWorkerBoot(f.policy, f.signal, f.api as unknown as Pick<typeof Sandbox, "create" | "get">))
            .rejects.toThrow(/unexpected image/);
        expect(f.vm.runCommand).not.toHaveBeenCalled();
        expect(f.vm.stop).toHaveBeenCalledOnce();
    });

    it.each(["wrong image", "command failed", "wrong stopped session", "stop unavailable", "unexpected snapshot"])(
        "attempts teardown once and refuses a boot receipt for %s", async problem => {
            const f = setup();
            if (problem === "wrong image") f.vm.image += "-other";
            if (problem === "command failed") f.vm.runCommand.mockRejectedValueOnce(Error("fixture-sensitive"));
            if (problem === "wrong stopped session") f.vm.stop.mockResolvedValueOnce({ id: "other", status: "stopped" });
            if (problem === "unexpected snapshot") f.vm.stop.mockResolvedValueOnce({ id: "sandbox-fixture", status: "stopped", snapshot: {} });
            if (problem === "stop unavailable") f.vm.stop.mockRejectedValueOnce(Error("fixture-sensitive"));
            await expect(probeVercelWorkerBoot(f.policy, f.signal, f.api as unknown as Pick<typeof Sandbox, "create" | "get">))
                .rejects.toThrow(/unexpected image|command failed|teardown was not confirmed/);
            expect(f.api.create).toHaveBeenCalledOnce();
            expect(f.vm.stop).toHaveBeenCalledOnce();
            if (problem !== "stop unavailable") expect(f.api.get).not.toHaveBeenCalled();
            if (problem === "wrong image") expect(f.vm.runCommand).not.toHaveBeenCalled();
        });

    function setupStopReadback() {
        const f = setup(requestedWorker);
        const session = {
            sessionId: "sandbox-fixture", status: "stopped", requestedStopAt: new Date(1000) as Date | undefined,
            stoppedAt: new Date(1200), snapshottedAt: undefined as Date | undefined,
        };
        const record = {
            get name() { return (f.api.create.mock.calls[0][0] as { name: string }).name; },
            image: reportedWorker, persistent: false, currentSnapshotId: undefined as string | undefined,
            currentSession: () => session,
        };
        const get = vi.fn(async () => record);
        const api = { create: f.api.create, get } as unknown as Pick<typeof Sandbox, "create" | "get">;
        f.vm.stop.mockRejectedValueOnce(new Error("private transport details"));
        const probe = () => probeVercelWorkerBoot(f.policy, f.signal, api);
        return { f, record, session, get, probe };
    }

    it("confirms a lost stop acknowledgement from the same stopped session without resuming it", async () => {
        const { f, get, probe } = setupStopReadback();
        const receipt = await probe();
        expect(receipt).toMatchObject({ sessionId: "sandbox-fixture", teardown: "stopped", exitCode: 0 });
        expect(get).toHaveBeenCalledExactlyOnceWith({
            name: receipt.sandboxName, projectId: f.policy.projectId, teamId: f.policy.teamId,
            token: f.policy.token, resume: false, signal: expect.any(AbortSignal),
        });
        expect(f.api.create).toHaveBeenCalledOnce();
        expect(f.vm.runCommand).toHaveBeenCalledOnce();
        expect(f.vm.stop).toHaveBeenCalledOnce();
    });

    it.each(["exact", "wrong session", "another page", "snapshot", "running", "inverted time"])(
        "checks session history when the stopped Sandbox has no current session: %s", async outcome => {
            const { record, session, probe } = setupStopReadback();
            const listSessions = vi.fn(async () => ({
                sessions: [{ id: outcome === "wrong session" ? "other-session" : session.sessionId,
                    status: outcome === "running" ? "running" : "stopped",
                    requestedStopAt: 1000, stoppedAt: outcome === "inverted time" ? 900 : 1200,
                    snapshottedAt: outcome === "snapshot" ? 1150 : undefined }],
                pagination: { next: outcome === "another page" ? "cursor" : null },
            }));
            Object.assign(record, { currentSession: () => { throw new Error("No active session"); }, listSessions });
            if (outcome === "exact") await expect(probe()).resolves.toMatchObject({sessionId: session.sessionId, teardown: "stopped"});
            else await expect(probe()).rejects.toThrow("readback-mismatch");
            expect(listSessions).toHaveBeenCalledOnce();
        });

    it("reads the final session when the stop acknowledgement is still stopping", async () => {
        const { f, probe, get } = setupStopReadback();
        f.vm.stop.mockReset().mockResolvedValueOnce({ id: "sandbox-fixture", status: "stopping" });
        await expect(probe()).resolves.toMatchObject({ teardown: "stopped" });
        expect(get).toHaveBeenCalledOnce();
        expect(f.vm.stop).toHaveBeenCalledOnce();
    });

    it.each(["other session", "other sandbox", "other image", "persistent", "snapshot", "session snapshot",
        "still stopping", "no requested stop", "inverted timestamps", "lookup failed"])(
        "rejects inconclusive stop read-back: %s", async problem => {
            const { f, record, session, get, probe } = setupStopReadback();
            if (problem === "other session") session.sessionId = "another-session";
            if (problem === "other sandbox") Object.defineProperty(record, "name", { value: "another-sandbox" });
            if (problem === "other image") record.image = reportedWorker + "-other";
            if (problem === "persistent") record.persistent = true;
            if (problem === "snapshot") record.currentSnapshotId = "snapshot-fixture";
            if (problem === "session snapshot") session.snapshottedAt = new Date();
            if (problem === "still stopping") session.status = "stopping";
            if (problem === "no requested stop") session.requestedStopAt = undefined;
            if (problem === "inverted timestamps") session.stoppedAt = new Date(500);
            if (problem === "lookup failed") get.mockRejectedValueOnce(new Error("private transport details"));
            await expect(probe()).rejects.toThrow(/teardown was not confirmed/);
            expect(get).toHaveBeenCalledOnce();
            expect(f.vm.stop).toHaveBeenCalledOnce();
        });

    it("preserves the command failure even after confirming teardown by read-back", async () => {
        const { f, probe } = setupStopReadback();
        f.vm.runCommand.mockResolvedValueOnce({ exitCode: 1, stdout: async () => "" });
        await expect(probe()).rejects.toThrow("Worker boot command returned nonzero.");
    });

    it("preserves the original create status, provider code and request ID without retry or raw error text", async () => {
        const f = setup();
        const transport = vi.fn(async () => Response.json({ error: { code: "image_access_denied", message: f.policy.token } },
            { status: 403, headers: { "x-vercel-id": "iad1::test-123", "x-request-id": "req-456" } }));
        vi.stubGlobal("fetch", transport);
        await expect(probeVercelWorkerBoot(f.policy, f.signal)).rejects.toThrow(
            /^Sandbox create returned HTTP 403\. code=image_access_denied requestId=req-456 vercelId=iad1::test-123 sandbox=pbos-readiness-[0-9a-f-]{36}$/);
        expect(transport).toHaveBeenCalledOnce();
    });

    it("runs a non-dispatch probe without reserving an attempt, issuing model credentials or starting Codex", async () => {
        const f = setup();
        await expect(f.provider.probe(f.signal)).resolves.toMatchObject({ status: "READY_WITHOUT_MODEL", sourceSha: sha });
        expect(f.api.create).toHaveBeenCalledWith(expect.objectContaining({ persistent: false, networkPolicy: "deny-all",
            ports: [], timeout: 60_000 }));
        expect(f.api.create.mock.calls[0][0]).not.toHaveProperty("source");
        expect(f.vm.runCommand.mock.calls[0][0]).toMatchObject({ cmd: "python3",
            args: expect.arrayContaining(["/opt/pbos-source", sha]) });
        expect(f.vm.runCommand.mock.calls.map(([command]) => command.cmd)).toEqual(["python3", "curl"]);
        expect(f.policy.dispatch.reserve).not.toHaveBeenCalled();
        expect(f.policy.modelLeases.issue).not.toHaveBeenCalled();
        expect(f.vm.stop).toHaveBeenCalledOnce();
    });

    it.each([
        ["persistent", true, "PERSISTENCE"],
        ["persistent", undefined, "PERSISTENCE"],
        ["image", "private-provider-value", "IMAGE"],
        ["status", "starting", "SESSION_STATUS"],
        ["expiresAt", undefined, "EXPIRY_UNAVAILABLE"],
        ["expiresAt", new Date(0), "EXPIRED"],
    ] as const)("identifies an unsafe %s before bootstrap", async (field, value, finding) => {
        const f = setup();
        Object.defineProperty(f.vm, field, { value });
        await expect(f.provider.provision(f.binding, f.signal))
            .rejects.toEqual(new Error("Sandbox provisioning rejected: " + finding));
        expect(f.vm.runCommand).not.toHaveBeenCalled();
        expect(f.policy.modelLeases.issue).not.toHaveBeenCalled();
        await f.provider.dispose(f.binding);
        expect(f.vm.stop).toHaveBeenCalledOnce();
    });

    it.each([0, 501, 5_000, 5_001])("bounds the returned Sandbox and model lease with %i ms of startup delay", async delay => {
        vi.useFakeTimers();
        try {
            const f = setup();
            const deadline = Date.parse(f.binding.deadline);
            f.api.create.mockImplementationOnce(async options => {
                f.vm.name = options.name;
                vi.setSystemTime(Date.now() + delay);
                f.vm.expiresAt = new Date(Date.now() + (options as { name: string; timeout: number }).timeout);
                return f.vm;
            });
            f.policy.modelLeases.issue.mockResolvedValueOnce({
                id: f.binding.fence, token: "fixture-model-token", expiresAt: new Date(deadline - 5_000).toISOString(),
            });
            const provision = f.provider.provision(f.binding, f.signal);
            if (delay <= 5_000) {
                const receipt = verifyProvision(f.binding, await provision, f.trust, Date.now());
                expect(Date.parse(receipt.expiresAt)).toBe(deadline - 5_000 + delay);
                expect(Date.parse(receipt.credentialExpiresAt)).toBeLessThanOrEqual(Date.parse(receipt.expiresAt));
            } else {
                await expect(provision).rejects.toEqual(new Error("Sandbox provisioning rejected: EXPIRY_AFTER_DEADLINE"));
                expect(f.vm.runCommand).not.toHaveBeenCalled();
                expect(f.policy.modelLeases.issue).not.toHaveBeenCalled();
            }
            expect(f.api.create).toHaveBeenCalledOnce();
            await f.provider.dispose(f.binding);
            expect(f.vm.stop).toHaveBeenCalledOnce();
        } finally {
            vi.useRealTimers();
        }
    });

    it("signs provision, return and teardown only after the corresponding provider operations", async () => {
        const f = setup();
        const found = await f.provider.provision(f.binding, f.signal);
        const provision = verifyProvision(f.binding, found, f.trust, Date.now());
        expect(f.api.create).toHaveBeenCalledWith(expect.not.objectContaining({ env: expect.anything() }));
        expect(f.vm.updateNetworkPolicy).toHaveBeenCalledWith(expect.objectContaining({ allow: {
            "model.example.test": [expect.objectContaining({ match: { path: { exact: "/v1/responses" }, method: ["POST"] } }),
                { response: { statusCode: 403 } }],
        } }), { signal: f.signal });
        const result = await f.provider.execute(f.binding, { title: "ignore", rationale: "ignore" }, f.signal);
        const receipt = verifyRemoteReturn(f.binding, provision, result.receipt, f.trust.publicKey, Date.now());
        expect(result.files.map(file => file.path)).toEqual([CANARY_PATH]);
        const invoked = f.vm.runCommand.mock.calls.find(([command]) => command.cmd === "runuser")?.[0];
        expect(JSON.stringify(invoked)).not.toContain("synthetic-controller-token");
        expect(JSON.stringify(invoked)).not.toContain("fixture-model-token");
        await expect(f.provider.execute(f.binding, { title: "", rationale: "" }, f.signal)).rejects.toThrow(/active/);
        const stopped = await f.provider.dispose(f.binding);
        expect(stopped).toBeDefined();
        expect(verifyRemoteDisposal(f.binding, provision, stopped!, f.trust.publicKey, Date.parse(receipt.completedAt), Date.now()).status)
            .toBe("STOPPED_AND_REVOKED");
        expect(f.policy.modelLeases.revoke).toHaveBeenCalledOnce();
        expect(f.vm.stop).toHaveBeenCalledOnce();
        await expect(f.provider.provision(f.binding, f.signal)).rejects.toThrow(/repeated/);
    });

    it("fails before VM creation if the journal is down or the signed scope differs", async () => {
        const f = setup();
        await expect(f.provider.provision({ ...f.binding, mission: { ...f.binding.mission, allowedPaths: ["other.txt"] } },
            f.signal)).rejects.toThrow(/binding/);
        f.policy.dispatch.reserve.mockRejectedValueOnce(new Error("fixture outage"));
        await expect(f.provider.provision(f.binding, f.signal)).rejects.toThrow(/outage/);
        expect(f.api.create).not.toHaveBeenCalled();
        expect(f.policy.modelLeases.issue).not.toHaveBeenCalled();
    });

    it("recovers an ambiguous creation by name without resuming and refuses unconfirmed teardown", async () => {
        const f = setup();
        f.api.create.mockRejectedValueOnce(new Error("fixture response lost"));
        await expect(f.provider.provision(f.binding, f.signal)).rejects.toThrow(/response lost/);
        f.vm.stop.mockResolvedValueOnce({ id: "another-sandbox", status: "stopped" });
        await expect(f.provider.dispose(f.binding)).rejects.toThrow(/did not confirm/);
        expect(f.api.get).toHaveBeenCalledWith(expect.objectContaining({ resume: false }));
        expect(f.policy.modelLeases.issue).not.toHaveBeenCalled();
    });
});

describe("independent replay anchor and narrow model leases", () => {
    it("checks journal protection without creating an object and rechecks before reservation", async () => {
        const transport = vi.fn<typeof fetch>()
            .mockResolvedValueOnce(Response.json({
                retentionPolicy: { isLocked: true, retentionPeriod: "31536000" },
                iamConfiguration: { publicAccessPrevention: "enforced", uniformBucketLevelAccess: { enabled: true } }
            }))
            .mockResolvedValueOnce(new Response(null, { status: 403 }));
        const journal = new GcsRemoteDispatchJournal("fixture-pbos-only", async () => "fixture-token", transport);
        const signal = new AbortController().signal;
        await journal.verifyProtection(signal);
        await expect(journal.reserve(makeBinding(), signal)).rejects.toThrow(/HTTP 403/);
        expect(transport.mock.calls.map(([, init]) => init?.method)).toEqual(["GET", "GET"]);
    });

    it.each([403, 404, 500])("rejects an ambiguous reservation lookup (%s)", async status => {
        const transport = vi.fn<typeof fetch>()
            .mockResolvedValueOnce(Response.json({ retentionPolicy: { isLocked: true, retentionPeriod: "31536000" },
                iamConfiguration: { publicAccessPrevention: "enforced", uniformBucketLevelAccess: { enabled: true } } }))
            .mockResolvedValueOnce(Response.json({ error: { code: status, message: "No such bucket" } }, { status }));
        const journal = new GcsRemoteDispatchJournal("fixture-pbos-only", async () => "fixture", transport);
        await expect(journal.assertUnreserved("owner/repo", "mission", new AbortController().signal))
            .rejects.toThrow(/RECOVERY_DISPATCH/);
        expect(transport.mock.calls.every(([, init]) => init?.method === "GET")).toBe(true);
    });

    it("uses an immutable cloud write precondition across controller restores and reassignments", async () => {
        const bucket = fixtureDispatchBucket();
        const first = bucket.open();
        const restored = bucket.open();
        const input = makeBinding();
        const signal = new AbortController().signal;
        const lookup = () => restored.assertUnreserved(input.mission.repository, input.mission.missionId, signal);
        await lookup();
        await first.reserve(input, signal);
        await expect(lookup()).rejects.toThrow("RECOVERY_DISPATCH_RESERVED");
        await expect(restored.reserve({ ...input, authorityId: randomUUID(), fence: randomUUID() }, signal)).rejects.toThrow(/already reserved/);
        expect(bucket.objects.size).toBe(1);
    });

    it("reserves each rehearsal nonce once across controllers", async () => {
        const bucket = fixtureDispatchBucket(undefined, storagePolicy.rehearsalJournalBucket);
        const original = makeBinding();
        const withAttempt = (attemptId: string): RemoteWorkerBinding => ({ ...original, fence: randomUUID(),
            mission: createRemotePlaybookMission(sha, "fixture-worker", "mb03-rehearsal-" + attemptId, attemptId,
                { missionId: "MB03-MISSION-001", before: "reviewed input", after: "fixture output" }) });
        const first = withAttempt(randomUUID());
        const second = withAttempt(randomUUID());
        const signal = new AbortController().signal;
        await expect(bucket.open().reserve(first, signal)).rejects.toThrow("REHEARSAL_JOURNAL_BINDING_REQUIRED");
        expect(() => fixtureDispatchBucket().open().forRehearsal()).toThrow("REHEARSAL_JOURNAL_BUCKET");
        await expect(bucket.open().forRehearsal().reserve(original, signal)).rejects.toThrow("REHEARSAL_JOURNAL_BINDING");
        await bucket.open().forRehearsal().reserve(first, signal);
        await expect(bucket.open().forRehearsal().reserve(withAttempt(first.mission.attemptId), signal)).rejects.toThrow(/already reserved/);
        await bucket.open().forRehearsal().reserve(second, signal);
        expect([...bucket.objects.keys()]).toEqual([first, second].map(input => "pbos-dispatch/rehearsals/" + input.mission.attemptId));
    });

    it.each([
        { description: "matching provider receipt", receipt: {}, accepted: true },
        { description: "empty acknowledgment", receipt: null, accepted: false },
        { description: "malformed JSON", receipt: "invalid JSON", accepted: false },
        { description: "wrong bucket", receipt: { bucket: "unrelated-journal" }, accepted: false },
        { description: "wrong object", receipt: { name: "pbos-dispatch/rehearsals/another-attempt" }, accepted: false },
        { description: "invalid generation", receipt: { generation: 0 }, accepted: false },
    ])("checks the rehearsal reservation receipt without retrying on $description", async ({ receipt, accepted }) => {
        const attemptId = randomUUID();
        const bucket = storagePolicy.rehearsalJournalBucket;
        const name = "pbos-dispatch/rehearsals/" + attemptId;
        const binding: RemoteWorkerBinding = { ...makeBinding(),
            mission: createRemotePlaybookMission(sha, "fixture-worker", "mb03-rehearsal-" + attemptId, attemptId,
                { missionId: "MB03-MISSION-001", before: "reviewed input", after: "fixture output" }) };
        const acknowledgment = receipt === null || typeof receipt === "string" ? new Response(receipt)
            : Response.json({ kind: "storage#object", bucket, name, generation: "1234567890123456", ...receipt });
        const http = vi.fn<typeof fetch>()
            .mockResolvedValueOnce(Response.json({ retentionPolicy: { isLocked: true, retentionPeriod: "31536000" },
                iamConfiguration: { publicAccessPrevention: "enforced", uniformBucketLevelAccess: { enabled: true } } }))
            .mockResolvedValueOnce(acknowledgment);
        const journal = new GcsRemoteDispatchJournal(bucket, async () => "fixture-token", http).forRehearsal();
        const result = journal.reserve(binding, new AbortController().signal);
        if (accepted) await expect(result).resolves.toBeUndefined();
        else await expect(result).rejects.toThrow("REHEARSAL_JOURNAL_RECEIPT_UNCONFIRMED");
        expect(http.mock.calls.map(([, init]) => init?.method)).toEqual(["GET", "POST"]);
        const upload = new URL(String(http.mock.calls[1][0]));
        expect(upload.pathname).toBe(`/upload/storage/v1/b/${bucket}/o`);
        expect(upload.searchParams.getAll("uploadType")).toEqual(["media"]);
        expect(http.mock.calls[1][1]?.redirect).toBe("error");
        expect(upload.searchParams.get("name")).toBe(name);
        expect(upload.searchParams.get("ifGenerationMatch")).toBe("0");
    });

    it("issues bounded fence credentials, rejects wrong routes and model and aborts a request on revocation", async () => {
        const upstream = vi.fn<typeof fetch>(async (input, init) => {
            expect(input).toBe("https://api.openai.com/v1/responses");
            expect(JSON.parse(String(init?.body))).toMatchObject({ store: false, model: "reviewed-model", background: false });
            return new Response("fixture response", { status: 200 });
        });
        const broker = new CodexModelLeaseBroker({ adminCredential, openAiCredential: "synthetic-upstream-credential",
            modelOrigin, model: "reviewed-model" }, upstream);
        const route: typeof fetch = async (input, init) => broker.administer(new Request(input, init));
        const issuer = new HttpsModelLeaseIssuer(adminOrigin, modelOrigin, async () => adminCredential, route);
        const binding = makeBinding();
        const signal = new AbortController().signal;
        const issued = await issuer.issue(binding, signal);
        expect(Date.parse(issued.expiresAt)).toBeLessThan(Date.parse(binding.deadline));
        const request = (model: string, path = "/v1/responses", token = issued.token) => new Request(modelOrigin + path, {
            method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ model, store: true }),
        });
        expect((await broker.respond(request("another-model"))).status).toBe(403);
        expect((await broker.respond(request("reviewed-model", "/v1/files"))).status).toBe(403);
        expect((await broker.respond(request("reviewed-model", "/v1/responses", "forged"))).status).toBe(403);
        expect((await broker.respond(request("reviewed-model"))).status).toBe(200);
        const forwardedSignal = upstream.mock.calls[0][1]?.signal;
        await issuer.revoke(binding, signal);
        expect(forwardedSignal?.aborted).toBe(true);
        expect((await broker.respond(request("reviewed-model"))).status).toBe(403);
        await expect(issuer.issue(binding, signal)).rejects.toThrow(/issuance failed/);
        const late = makeBinding();
        await issuer.revoke(late, signal);
        await expect(issuer.issue(late, signal)).rejects.toThrow(/issuance failed/);
    });

    it("grants the disposable target at most one upstream call even under concurrent worker requests", async () => {
        const upstream = vi.fn<typeof fetch>(async (_url, init) => {
            init?.signal?.throwIfAborted();
            return new Response("synthetic response");
        });
        const broker = new CodexModelLeaseBroker({ adminCredential, openAiCredential: "synthetic-upstream-credential",
            modelOrigin, model: "reviewed-model" }, upstream);
        const route: typeof fetch = async (url, init) => broker.administer(new Request(url, init));
        const issuer = new HttpsModelLeaseIssuer(adminOrigin, modelOrigin, async () => adminCredential, route);
        const original = makeBinding();
        const binding = { ...original, mission: { ...original.mission, repository: "sgwalton87/mb03-staging-rehearsal" } };
        const signal = new AbortController().signal;
        const grant = await issuer.issue(binding, signal);
        const respond = (workerSignal?: AbortSignal) => broker.respond(new Request(modelOrigin + "/v1/responses", { method: "POST",
            headers: { authorization: "Bearer " + grant.token }, body: JSON.stringify({model: "reviewed-model"}), signal: workerSignal }));
        const disconnectedWorker = new AbortController();
        const canceled = respond(disconnectedWorker.signal);
        disconnectedWorker.abort();
        expect((await canceled).status).toBe(403);
        expect(upstream).not.toHaveBeenCalled();
        const replies = await Promise.all([respond(), respond()]);
        expect(replies.map(r => r.status).sort()).toEqual([200, 403]);
        expect(upstream).toHaveBeenCalledOnce();
        await issuer.revoke(binding, signal);
        const older = new HttpsModelLeaseIssuer(adminOrigin, modelOrigin, async () => adminCredential, async (url, init) => {
            const reply = await route(url, init);
            const body = await reply.json() as Record<string, unknown>;
            delete body.maxResponses;
            return Response.json(body, { status: reply.status });
        });
        await expect(older.issue({ ...binding, fence: randomUUID() }, signal)).rejects.toThrow("does not match");
    });

    it("enforces the two-response limit for the explicit Playbook rehearsal", async () => {
        const upstream = vi.fn<typeof fetch>(async () => new Response("synthetic response"));
        const broker = new CodexModelLeaseBroker({ adminCredential, openAiCredential: "synthetic-upstream-credential",
            modelOrigin, model: "reviewed-model" }, upstream);
        const route = vi.fn<typeof fetch>(async (url, init) => broker.administer(new Request(url, init)));
        const issuer = new HttpsModelLeaseIssuer(adminOrigin, modelOrigin, async () => adminCredential, route).forRehearsal();
        const attemptId = randomUUID();
        const mission = createRemotePlaybookMission(sha, "fixture-worker", "mb03-rehearsal-" + attemptId,
            attemptId, { missionId: "MB03-MISSION-001", before: "initial", after: "edited" });
        const binding = { ...makeBinding(), mission };
        const signal = new AbortController().signal;
        for (const unapproved of [makeBinding().mission, { ...mission, environment: "STAGING" } as const,
            { ...mission, repository: "sgwalton87/mb03-staging-rehearsal" }, { ...mission, stateNamespace: "mission-state" }]) {
            await expect(issuer.issue({ ...binding, mission: unapproved }, signal)).rejects.toThrow("REHEARSAL_MODEL_BINDING");
        }
        expect(route).not.toHaveBeenCalled();
        const grant = await issuer.issue(binding, signal);
        expect(JSON.parse(String(route.mock.calls[0][1]?.body))).toHaveProperty("maxResponses", 2);
        const respond = () => broker.respond(new Request(modelOrigin + "/v1/responses", { method: "POST",
            headers: { authorization: "Bearer " + grant.token }, body: JSON.stringify({ model: "reviewed-model" }) }));
        const replies = await Promise.all([respond(), respond(), respond()]);
        expect(replies.map(reply => reply.status).sort()).toEqual([200, 200, 403]);
        expect(upstream).toHaveBeenCalledTimes(2);
        await issuer.revoke(binding, signal);

        // Stripping the worker policy must prevent a three-response lease.
        const legacy = new HttpsModelLeaseIssuer(adminOrigin, modelOrigin, async () => adminCredential, async (url, init) => {
            const body = JSON.parse(String(init?.body));
            delete body.toolChoicePolicy;
            return route(url, { ...init, body: JSON.stringify(body) });
        }).forRehearsal("full");
        const legacyBinding = { ...binding, fence: randomUUID() };
        await expect(legacy.issue(legacyBinding, signal)).rejects.toThrow("issuance failed");
        await legacy.revoke(legacyBinding, signal);

        for (const maxResponses of [undefined, 1, 3]) {
            const unconfirmed = new HttpsModelLeaseIssuer(adminOrigin, modelOrigin, async () => adminCredential, async (url, init) => {
                const reply = await route(url, init);
                const body = await reply.json() as Record<string, unknown>;
                return Response.json({ ...body, maxResponses }, { status: reply.status });
            }).forRehearsal();
            await expect(unconfirmed.issue({ ...binding, fence: randomUUID() }, signal)).rejects.toThrow("does not match");
        }
    });

    it("restores encrypted evidence identically and refuses tampered backups", () => {
        const root = realpathSync(mkdtempSync(join(tmpdir(), "mb032-backup-")));
        try {
            const output = join(root, "restore");
            mkdirSync(output, { mode: 0o700 });
            const from = new RemoteEvidenceArchive(root, 90);
            const to = new RemoteEvidenceArchive(output, 90);
            const record = { fixture: "redacted test record", source: sha };
            const digest = from.preserve(record);
            const key = randomBytes(32);
            const backup = from.sealBackup(digest, key);
            expect(backup.includes("redacted test record")).toBe(false);
            to.restoreBackup(digest, backup, key);
            to.restoreBackup(digest, backup, key);
            expect(to.read(digest)).toEqual(record);
            backup[backup.length - 1] ^= 1;
            expect(() => to.restoreBackup(digest, backup, key)).toThrow();
            expect(to.read(digest)).toEqual(record);
        } finally { rmSync(root, { recursive: true, force: true }); }
    });
});
