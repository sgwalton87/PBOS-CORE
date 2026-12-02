import { execFileSync, spawnSync } from "node:child_process";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import type { Sandbox } from "@vercel/sandbox";
import { describe, expect, it, vi } from "vitest";
import {
    assertPlaybookRemoteTarget, createRemotePlaybookMission, playbookRemotePath
} from "../playbook-remote-mission";
import type { PlaybookMb03MissionId, PlaybookRemoteTarget } from "../playbook-remote-mission";
import { CodexModelLeaseBroker } from "../codex-model-lease-broker";
import { VercelPlaybookProvider } from "../vercel-remote-provider";
import { fixtureDispatchBucket } from "./fixture-dispatch-journal";
import { evidenceDigest, evidenceJson, requireRemoteSignature } from "../remote-attestation";
import { REMOTE_DISPOSAL_DOMAIN, verifyProvision, verifyRemoteReturn, verifyRemoteDisposal } from "../trusted-remote-worker";
import type { RemoteWorkerBinding } from "../trusted-remote-worker";

const sourceSha = "a".repeat(40);
const before = "# MB-03 placeholder — not completed\n";
const after = "# MB-03 output verified by Codex\n";

function setup(missionId: PlaybookMb03MissionId = "MB03-MISSION-001", imageTest?: {
    sourceSha: string; before: string; codexBinaryDigest: string; modelOrigin: string;
}) {
    const target: PlaybookRemoteTarget = { missionId, before: imageTest?.before ?? before, after };
    const mission = createRemotePlaybookMission(imageTest?.sourceSha ?? sourceSha, "playbook-worker", "staging-fixture", "attempt-fixture", target);
    const binding: RemoteWorkerBinding = {
        authorityId: randomUUID(), fence: randomUUID(), approvalDigest: "b".repeat(64),
        deadline: new Date(Date.now() + 60_000).toISOString(), mission
    };
    const keys = generateKeyPairSync("ed25519");
    const identity = { teamId: "team_Fixture", projectId: "prj_Fixture", token: "synthetic-credential" };
    const policy = {
        ...identity, providerId: "playbook-provider-fixture", authorityId: binding.authorityId,
        sourceSha: mission.sourceSha, workerId: mission.workerId, playbook: target,
        image: "vcr.vercel.com/pbos-genesis/the-playbook/pbos-mb03-playbook-worker@sha256:" + "a".repeat(64),
        codexBinaryDigest: imageTest?.codexBinaryDigest ?? "a".repeat(64), model: imageTest ? "gpt-4.1-mini" : "reviewed-model",
        credentials: async () => identity, signer: keys.privateKey,
        dispatch: { reserve: vi.fn(async () => undefined) },
        modelLeases: {
            modelOrigin: imageTest?.modelOrigin ?? "https://broker.example.invalid",
            issue: vi.fn(async () => ({
                id: binding.fence, token: "fixture-lease", expiresAt: new Date(Date.now() + 30_000).toISOString()
            })),
            revoke: vi.fn(async () => undefined)
        }
    };
    const vm = {
        status: "running", image: policy.image, persistent: false,
        expiresAt: new Date(Date.now() + 45_000),
        currentSession: () => ({ sessionId: "playbook-sandbox-fixture" }),
        stop: vi.fn(async () => ({ id: "playbook-sandbox-fixture", status: "stopped" })),
        updateNetworkPolicy: vi.fn(async () => undefined),
        runCommand: vi.fn(async (command: { cmd: string; args?: string[]; sudo?: boolean; cwd?: string }) => ({
            exitCode: command.cmd === "curl" ? 6 : 0,
            stdout: async () => Buffer.from(after).toString("base64")
        }))
    };
    const api = { create: vi.fn(async (_params: object) => vm), get: vi.fn(async (_params?: object) => vm) };
    const provider = new VercelPlaybookProvider(policy, api as unknown as Pick<typeof Sandbox, "create" | "get">);
    const trust = { providerId: policy.providerId, publicKey: keys.publicKey, isolationProfile: provider.isolationProfile };
    const signal = new AbortController().signal;
    return { target, binding, keys, policy, vm, api, provider, trust, signal };
}

describe("MB-03 Playbook Vercel Codex provider (synthetic transport only)", () => {
    it.each(["MB03-MISSION-001", "MB03-MISSION-002"] as const)(
        "runs one exact-source, one-file %s worker and emits signed return/disposal",
        async missionId => {
            const f = setup(missionId);
            const signedProvision = await f.provider.provision(f.binding, f.signal);
            const provision = verifyProvision(f.binding, signedProvision, f.trust, Date.now());
            expect(f.api.create).toHaveBeenCalledWith(expect.objectContaining({
                image: f.policy.image, networkPolicy: "deny-all", ports: [], persistent: false,
                resources: { vcpus: 1 }
            }));
            expect(f.api.create.mock.calls[0][0]).not.toHaveProperty("source");
            const bootstrap = f.vm.runCommand.mock.calls[0][0] as {
                cmd: string; args: string[];
            };
            expect(bootstrap).toMatchObject({ cmd: "python3" });
            expect(bootstrap.args).toContain("https://github.com/sgwalton87/playbook-platform");
            expect(bootstrap.args).toContain(playbookRemotePath(missionId));
            expect(bootstrap.args).toContain(before);
            expect(bootstrap.args).toContain(sourceSha);
            const output = await f.provider.execute(f.binding, { title: "review", rationale: "one file" }, f.signal);
            const returned = verifyRemoteReturn(f.binding, provision, output.receipt, f.trust.publicKey, Date.now());
            expect(output.files).toEqual([{
                path: playbookRemotePath(missionId), contentBase64: Buffer.from(after).toString("base64")
            }]);
            const invocation = f.vm.runCommand.mock.calls.find(([command]) => command.cmd === "runuser")?.[0];
            expect(invocation).toBeDefined();
            expect(JSON.stringify(invocation)).not.toContain("fixture-lease");
            expect(JSON.stringify(invocation)).not.toContain("synthetic-credential");
            const stopped = await f.provider.dispose(f.binding);
            expect(stopped).toBeDefined();
            expect(verifyRemoteDisposal(f.binding, provision, stopped!, f.trust.publicKey,
                Date.parse(returned.completedAt), Date.now()).status).toBe("STOPPED_AND_REVOKED");
            expect(f.policy.modelLeases.revoke).toHaveBeenCalledOnce();
            expect(f.vm.stop).toHaveBeenCalledOnce();
            await expect(f.provider.provision(f.binding, f.signal)).rejects.toThrow("repeated");
        }
    );

    it.each(["lost stop response", "stopping response", "wrong session", "snapshot", "lookup denied", "revocation denied"])(
        "verifies mission cleanup before signing a disposal receipt: %s", async outcome => {
            const f = setup();
            const name = `pbos-playbook-${f.binding.fence}`;
            const sessionId = f.vm.currentSession().sessionId;
            const observed = {
                name, image: f.policy.image, persistent: false,
                currentSnapshotId: outcome === "snapshot" ? "synthetic-snapshot" : undefined,
                currentSession: () => ({
                    sessionId: outcome === "wrong session" ? "other-session" : sessionId,
                    status: "stopped", requestedStopAt: new Date(1000), stoppedAt: new Date(1200)
                })
            };
            const get = vi.fn(async () => observed);
            if (outcome === "lookup denied") get.mockRejectedValueOnce(new Error("synthetic lookup denied"));
            const provider = new VercelPlaybookProvider(f.policy, { create: f.api.create, get } as unknown as Pick<typeof Sandbox, "create" | "get">);
            const provision = verifyProvision(f.binding, await provider.provision(f.binding, f.signal), f.trust, Date.now());
            if (outcome === "stopping response") f.vm.stop.mockResolvedValueOnce({ id: sessionId, status: "stopping" });
            else f.vm.stop.mockRejectedValueOnce(new Error("synthetic lost stop response"));
            if (outcome === "revocation denied") f.policy.modelLeases.revoke.mockRejectedValueOnce(new Error("synthetic revocation denied"));

            const started = Date.now();
            const disposal = provider.dispose(f.binding);
            if (outcome === "lost stop response" || outcome === "stopping response") {
                const receipt = await disposal;
                expect(verifyRemoteDisposal(f.binding, provision, receipt!, f.keys.publicKey, started, Date.now()).sandboxId).toBe(sessionId);
                expect(await provider.dispose(f.binding)).toEqual(receipt);
            } else {
                const error = outcome === "revocation denied" ? "synthetic revocation denied" : "synthetic lost stop response";
                await expect(disposal).rejects.toThrow(error);
                await expect(provider.dispose(f.binding)).rejects.toThrow(error);
            }
            expect(get).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
                name, projectId: f.policy.projectId, teamId: f.policy.teamId, resume: false
            }));
            expect(f.api.create).toHaveBeenCalledOnce();
            expect(f.vm.stop).toHaveBeenCalledOnce();
            expect(f.policy.modelLeases.revoke).toHaveBeenCalledOnce();
        }
    );

    it.each(["created and found", "create rejected", "outcome unknown"] as const)(
        "preserves the Playbook reservation after an interrupted provision: %s",
        async outcome => {
            const f = setup();
            const bucket = fixtureDispatchBucket();
            const api = f.api as unknown as Pick<typeof Sandbox, "create" | "get">;
            const openController = () => new VercelPlaybookProvider({ ...f.policy, dispatch: bucket.open() }, api);
            const original = openController();
            const sandboxName = `pbos-playbook-${f.binding.fence}`;
            const digest = evidenceDigest(evidenceJson(f.binding));
            const originalRecord = evidenceJson({ bindingDigest: digest, sourceSha });

            const transport = vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
                expect([...bucket.objects.values()]).toEqual([originalRecord]);
                if (outcome === "create rejected") return new Response(null, { status: 403 });
                throw new Error("synthetic connection lost");
            });
            try {
                f.api.create.mockImplementationOnce(async params => {
                    const send = (params as { fetch: typeof fetch }).fetch;
                    const post = () => send("https://sandbox.example.invalid/v3/sandboxes", { method: "POST" });
                    try {
                        await post();
                    } catch (firstError) {
                        await expect(post()).rejects.toThrow("second Sandbox create request was blocked");
                        throw firstError;
                    }
                    throw new Error("Synthetic transport unexpectedly accepted creation");
                });
                await expect(original.provision(f.binding, f.signal)).rejects.toThrow(
                    outcome === "create rejected" ? "Sandbox create returned HTTP 403" : "Sandbox create transport failed"
                );
                expect(f.api.create).toHaveBeenCalledWith(expect.objectContaining({ name: sandboxName }));

                if (outcome === "created and found") {
                    const receipt = await original.dispose(f.binding);
                    expect(requireRemoteSignature(REMOTE_DISPOSAL_DOMAIN, receipt!, f.keys.publicKey)).toMatchObject({
                        bindingDigest: digest, sandboxId: f.vm.currentSession().sessionId,
                        providerId: f.policy.providerId, status: "STOPPED_AND_REVOKED"
                    });
                    expect(f.vm.stop).toHaveBeenCalledOnce();
                } else {
                    f.api.get.mockRejectedValueOnce(new Error("synthetic cleanup lookup HTTP 404"));
                    await expect(original.dispose(f.binding)).rejects.toThrow("cleanup lookup HTTP 404");
                    expect(f.vm.stop).not.toHaveBeenCalled();
                }
                expect(f.api.get).toHaveBeenCalledOnce();
                expect(f.api.get).toHaveBeenCalledWith(expect.objectContaining({
                    name: sandboxName, projectId: f.policy.projectId, teamId: f.policy.teamId, resume: false
                }));

                const restored = openController();
                const { mission } = f.binding;
                await expect(bucket.open().assertUnreserved(mission.repository, mission.missionId, f.signal))
                    .rejects.toThrow("RECOVERY_DISPATCH_RESERVED");
                await expect(restored.provision({ ...f.binding, fence: randomUUID() }, f.signal))
                    .rejects.toThrow("already reserved");
                expect([...bucket.objects.values()]).toEqual([originalRecord]);
                expect(f.api.create).toHaveBeenCalledOnce();
                expect(transport).toHaveBeenCalledOnce();
                expect(f.vm.runCommand).not.toHaveBeenCalled();
                expect(f.policy.modelLeases.issue).not.toHaveBeenCalled();
            } finally {
                transport.mockRestore();
            }
        }
    );

    it("holds the reservation across controller replacement if the journal committed but its reply was lost", async () => {
        const f = setup();
        const bucket = fixtureDispatchBucket(() => { throw new Error("synthetic journal reply lost"); });
        const api = f.api as unknown as Pick<typeof Sandbox, "create" | "get">;
        const openController = () => new VercelPlaybookProvider({ ...f.policy, dispatch: bucket.open() }, api);

        await expect(openController().provision(f.binding, f.signal)).rejects.toThrow("journal reply lost");
        const { mission } = f.binding;
        await expect(bucket.open().assertUnreserved(mission.repository, mission.missionId, f.signal))
            .rejects.toThrow("RECOVERY_DISPATCH_RESERVED");
        await expect(openController().provision({ ...f.binding, fence: randomUUID() }, f.signal))
            .rejects.toThrow("already reserved");
        expect([...bucket.objects.values()]).toEqual([evidenceJson({
            bindingDigest: evidenceDigest(evidenceJson(f.binding)), sourceSha
        })]);
        expect(f.api.create).not.toHaveBeenCalled();
        expect(f.policy.modelLeases.issue).not.toHaveBeenCalled();
    });

    it("rejects a missing tracked-source target or a forbidden third mission before any sandbox", async () => {
        expect(() => playbookRemotePath("MB03-MISSION-003")).toThrow("Only two");
        expect(() => assertPlaybookRemoteTarget({ missionId: "MB03-MISSION-001", before, after: before }))
            .toThrow("distinct");
        const f = setup();
        await expect(f.provider.provision({
            ...f.binding, mission: { ...f.binding.mission, missionId: "MB03-MISSION-003" }
        }, f.signal)).rejects.toThrow("binding");
        expect(f.api.create).not.toHaveBeenCalled();
    });

    it("rejects wrong repository, file path, source revision and worker identity before spending a model lease", async () => {
        for (const mutate of [
            (binding: RemoteWorkerBinding) => ({ ...binding, mission: { ...binding.mission, repository: "wrong/repo" } }),
            (binding: RemoteWorkerBinding) => ({ ...binding, mission: { ...binding.mission, allowedPaths: ["outside.txt"] } }),
            (binding: RemoteWorkerBinding) => ({ ...binding, mission: { ...binding.mission, sourceSha: "c".repeat(40) } }),
            (binding: RemoteWorkerBinding) => ({ ...binding, mission: { ...binding.mission, workerId: "wrong" } })
        ]) {
            const f = setup();
            await expect(f.provider.provision(mutate(f.binding), f.signal)).rejects.toThrow("binding");
            expect(f.api.create).not.toHaveBeenCalled();
            expect(f.policy.modelLeases.issue).not.toHaveBeenCalled();
        }
    });

    it("rejects reused Core canary image namespace for Playbook missions", () => {
        const f = setup();
        expect(() => new VercelPlaybookProvider({
            ...f.policy, image: "vcr.vercel.com/pbos-genesis/pbos-mb03-canary/worker@sha256:" + "a".repeat(64)
        })).toThrow("own immutable sandbox image namespace");
    });

    it("binds separate signed mission IDs and expected outputs to distinct isolation profiles", () => {
        const first = setup("MB03-MISSION-001");
        const second = setup("MB03-MISSION-002");
        expect(first.provider.isolationProfile).not.toBe(second.provider.isolationProfile);
        const altered = new VercelPlaybookProvider({
            ...first.policy, playbook: { ...first.target, after: "# altered\n" }
        });
        expect(altered.isolationProfile).not.toBe(first.provider.isolationProfile);
    });

    it("performs a non-dispatch sandbox probe without model credentials or a reservation", async () => {
        const f = setup();
        await expect(f.provider.probe(f.signal)).resolves.toMatchObject({
            status: "READY_WITHOUT_MODEL", sourceSha
        });
        expect(f.policy.dispatch.reserve).not.toHaveBeenCalled();
        expect(f.policy.modelLeases.issue).not.toHaveBeenCalled();
        expect(f.vm.stop).toHaveBeenCalledOnce();
        expect(f.vm.runCommand.mock.calls.map(([command]) => command.cmd)).toEqual(["python3", "curl"]);
    });
});

// The image workflow sets this only on a disposable Linux runner. Real container
// processes run with no external network, host mounts, tokens, or model service.
it.skipIf(process.env.MB03_OFFLINE_IMAGE_TEST !== "1")("rehearses the provider commands inside the built Playbook image", async () => {
    const sha = process.env.PLAYBOOK_SOURCE_SHA!;
    expect([ "b2c2259d67f30ca068f32cd1889542991f294e42", "1c313d5f1ce98569a2db940ee7a64e311459c1bf" ]).toContain(sha);
    const id = execFileSync("docker", ["run", "-d", "--network", "none", "pbos-mb03-playbook:ci", "sleep", "180"], {encoding: "utf8"}).trim();
    const path = playbookRemotePath("MB03-MISSION-001");
    const run = (...args: string[]) => execFileSync("docker", ["exec", id, ...args], {encoding: "utf8"});
    try {
        const blob = run("git", "-C", "/opt/pbos-source", "rev-parse", sha + ":" + path).trim();
        expect(blob).toBe("7e046b0a3b1526a8a683eef2e3a9991c40325094");
        const f = setup("MB03-MISSION-001", {
            sourceSha: sha, before: run("git", "-C", "/opt/pbos-source", "cat-file", "blob", blob),
            codexBinaryDigest: "b76a027d6b210f9a8da7aaf321dd235c700f0ef7a794d4a5314b9af6c134f0f0",
            modelOrigin: "http://127.0.0.1:18883"
        });
        // Drive the actual Codex CLI up to its first model request. This loopback
        // server captures the actual request bytes and returns a terminal 400.
        execFileSync("docker", ["exec", "-d", id, "python3", "-I", "-c", [
            "from http.server import BaseHTTPRequestHandler, HTTPServer",
            "from pathlib import Path",
            "class Stub(BaseHTTPRequestHandler):",
            " def do_POST(self):",
            "  size = int(self.headers.get('Content-Length', 0))",
            "  if not 0 < size <= 1048576: return self.send_error(413)",
            "  Path('/tmp/mb03-request-body').write_bytes(self.rfile.read(size))",
            "  Path('/tmp/mb03-request-path').write_text(self.path)",
            "  self.send_error(400, 'offline end of transport test')",
            "HTTPServer(('127.0.0.1', 18883), Stub).serve_forever()"
        ].join("\n")]);
        f.vm.runCommand.mockImplementation(async command => {
            const prefix = ["exec", ...(command.cwd ? ["--workdir", command.cwd] : []), id,
                ...(command.sudo ? ["sudo", "-n", "--"] : [])];
            const args = command.args ?? [];
            const result = spawnSync("docker", [...prefix, command.cmd, ...args], {encoding: "utf8", timeout: 25_000});
            if (result.error) throw result.error;
            if (command.cmd !== "runuser") {
                if (result.status !== 0) throw Error("Offline container command failed: " + result.stderr);
                return {exitCode: 0, stdout: async () => result.stdout};
            }
            expect(result.status).not.toBe(0);
            expect(result.stderr + result.stdout).toContain("400");
            expect(run("cat", "/tmp/mb03-request-path")).toBe("/v1/responses");
            // Vercel injects the lease header outside the VM. Exercise that boundary
            // using an in-memory broker and the unmodified body from the actual CLI.
            const origin = "https://broker.example.invalid";
            const admin = "synthetic-admin-credential".repeat(2);
            const upstream = vi.fn<typeof fetch>(async () => new Response(null, {status: 200}));
            const broker = new CodexModelLeaseBroker({adminCredential: admin, openAiCredential: "synthetic-upstream-only",
                modelOrigin: origin, model: f.policy.model}, upstream);
            const grant = await broker.administer(new Request("https://admin.example.invalid/v1/codex/leases", {
                method: "POST", headers: {authorization: `Bearer ${admin}`},
                body: JSON.stringify({fence: f.binding.fence, bindingDigest: evidenceDigest(evidenceJson(f.binding)),
                    deadline: f.binding.deadline, audience: origin, permission: "responses:create"})
            }));
            expect(grant.status).toBe(201);
            const issued: unknown = await grant.json();
            if (!issued || typeof issued !== "object" || !("token" in issued) || typeof issued.token !== "string") {
                throw new Error("Offline broker did not issue a lease token");
            }
            const body = run("cat", "/tmp/mb03-request-body");
            const admitted = await broker.respond(new Request(origin + "/v1/responses", {
                method: "POST", headers: {authorization: `Bearer ${issued.token}`}, body
            }));
            expect(admitted.status, "tool types supplied by CLI: " +
                JSON.stringify(JSON.parse(body).tools?.map((tool: {type: string}) => tool.type))).toBe(200);
            expect(upstream).toHaveBeenCalledOnce();
            const forwarded = JSON.parse(String(upstream.mock.calls[0][1]?.body));
            expect(forwarded).toMatchObject({model: "gpt-4.1-mini", stream: true, store: false});
            expect(forwarded).not.toHaveProperty("reasoning");
            expect(forwarded.include ?? []).not.toContain("reasoning.encrypted_content");
            // Substitute a deterministic edit only after exercising real CLI startup.
            const binary = args.indexOf("/usr/local/bin/codex");
            expect(binary).toBeGreaterThan(0);
            const worker = [...prefix, command.cmd, ...args.slice(0, binary)];
            const asWorker = (...argv: string[]) => execFileSync("docker", [...worker, ...argv], {encoding: "utf8"});
            expect(Number(asWorker("id", "-u").trim())).toBeGreaterThan(0);
            expect(spawnSync("docker", [...worker, "sudo", "-n", "--", "id"]).status).toBe(1);
            asWorker("python3", "-I", "-c", "import pathlib,sys; pathlib.Path(sys.argv[1]).write_text(sys.argv[2])", path, after);
            return {exitCode: 0, stdout: async () => ""};
        });
        await f.provider.provision(f.binding, f.signal);
        const output = await f.provider.execute(f.binding, {title: "offline", rationale: "fixture"}, f.signal);
        expect(output.files).toEqual([{path, contentBase64: Buffer.from(after).toString("base64")}]);
        expect(f.vm.runCommand).toHaveBeenCalledTimes(3);
    } finally {
        execFileSync("docker", ["rm", "-f", id]);
    }
}, 120_000);
