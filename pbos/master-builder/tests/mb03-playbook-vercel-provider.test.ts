import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import type { Sandbox } from "@vercel/sandbox";
import { describe, expect, it, vi } from "vitest";
import {
    assertPlaybookRemoteTarget, createRemotePlaybookMission, playbookRemotePath
} from "../playbook-remote-mission";
import type { PlaybookMb03MissionId, PlaybookRemoteTarget } from "../playbook-remote-mission";
import { SandboxCreateError, VercelPlaybookProvider, probeWorkerEdit, rehearsalWorker } from "../vercel-remote-provider";
import { generateHostedPlaybookProposal } from "../hosted-playbook-proposal";
import continuationReview from "../../../infra/mb03/mission-001-continuation-review.json";
import { fixtureDispatchBucket } from "./fixture-dispatch-journal";
import { evidenceDigest, evidenceJson, requireRemoteSignature } from "../remote-attestation";
import { REMOTE_DISPOSAL_DOMAIN, verifyProvision, verifyRemoteReturn, verifyRemoteDisposal } from "../trusted-remote-worker";
import type { RemoteWorkerBinding } from "../trusted-remote-worker";

const sourceSha = "a".repeat(40);
const before = "# MB-03 placeholder — not completed\n";
const after = "# MB-03 output verified by Codex\n";

function setup(missionId: PlaybookMb03MissionId = "MB03-MISSION-001", imageTest?: {
    sourceSha: string; before: string; after?: string; codexBinaryDigest: string; modelOrigin: string;
}, rehearsal = imageTest !== undefined, scriptedAckDrill = false) {
    const target: PlaybookRemoteTarget = { missionId, before: imageTest?.before ?? before, after: imageTest?.after ?? after };
    const attemptId = rehearsal ? randomUUID() : "attempt-fixture";
    const stateNamespace = rehearsal ? "mb03-rehearsal-" + attemptId : "staging-fixture";
    const mission = createRemotePlaybookMission(imageTest?.sourceSha ?? sourceSha, "playbook-worker", stateNamespace, attemptId, target);
    const binding: RemoteWorkerBinding = {
        authorityId: randomUUID(), fence: randomUUID(), approvalDigest: "b".repeat(64),
        deadline: new Date(Date.now() + 60_000).toISOString(), mission
    };
    const keys = generateKeyPairSync("ed25519");
    const identity = { teamId: "team_Fixture", projectId: "prj_Fixture", token: "synthetic-credential" };
    const policy = {
        ...identity, scriptedAckDrill, providerId: "playbook-provider-fixture", authorityId: binding.authorityId,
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
        name: "",
        status: "running", image: policy.image, persistent: false,
        expiresAt: new Date(Date.now() + 45_000),
        currentSession: () => ({ sessionId: "playbook-sandbox-fixture" }),
        stop: vi.fn(async () => ({ id: "playbook-sandbox-fixture", status: "stopped" })),
        updateNetworkPolicy: vi.fn(async () => undefined),
        runCommand: vi.fn(async (command: { cmd: string; args?: string[]; sudo?: boolean; cwd?: string }) => ({
            exitCode: command.cmd === "curl" ? 6 : 0,
            stdout: async () => Buffer.from(target.after).toString("base64")
        }))
    };
    const api = { create: vi.fn(async (params: { name: string }) => Object.assign(vm, { name: params.name })), get: vi.fn(async (params: { name: string }) => Object.assign(vm, { name: params.name })) };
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
            const invocation = f.vm.runCommand.mock.calls.find(([command]) => command.cmd === "runuser" && command.args?.includes("exec"))?.[0];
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

    it.each([
        ["approved edit", ""],
        ["empty edit", "only the approved regular file may change"],
        ["extra tracked edit", "only the approved regular file may change"],
        ["extra ignored file", "only the approved regular file may change"],
        ["stale checkout", "source revision changed"],
        ["conflicting output bytes", "unexpected canary output"]
    ])("E01 collects a real detached Git checkout: %s", async (scenario, reason) => {
        const checkout = realpathSync(mkdtempSync(join(tmpdir(), "pbos-collect-")));
        const path = playbookRemotePath("MB03-MISSION-001");
        const target = join(checkout, path);
        const env = { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
        const git = (...args: string[]) => execFileSync("git", ["-C", checkout, ...args], { encoding: "utf8", env });
        try {
            git("init", "-q");
            mkdirSync(dirname(target), { recursive: true });
            writeFileSync(target, before);
            writeFileSync(join(checkout, ".gitignore"), "ignored-output\n");
            git("add", ".");
            git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "Source");
            const revision = git("rev-parse", "HEAD").trim();
            git("checkout", "-q", "--detach", revision);
            const f = setup("MB03-MISSION-001", { sourceSha: revision, before,
                codexBinaryDigest: "a".repeat(64), modelOrigin: "https://broker.example.invalid" });
            const provision = await f.provider.provision(f.binding, f.signal);
            let collected = false;
            f.vm.runCommand.mockImplementation(async ({ cmd, args }) => {
                if (cmd === "runuser" && args?.includes("exec")) {
                    if (scenario !== "empty edit") writeFileSync(target, scenario === "conflicting output bytes" ? "wrong" : after);
                    if (scenario === "extra tracked edit") writeFileSync(join(checkout, ".gitignore"), "changed\n");
                    if (scenario === "extra ignored file") writeFileSync(join(checkout, "ignored-output"), "extra");
                    if (scenario === "stale checkout") git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
                        "commit", "--allow-empty", "-qm", "Later revision");
                }
                if (cmd === "python3" && args?.length === 5) {
                    const value = execFileSync(cmd, [...args.slice(0, 3), checkout, path], { env, encoding: "utf8" });
                    return { exitCode: 0, stdout: async () => value };
                }
                if (cmd === "python3" && args?.length === 7) {
                    // Execute the provider's collector, substituting only the disposable VM mount.
                    expect(args.slice(4)).toEqual([path, revision, after]);
                    const result = spawnSync(cmd, [...args.slice(0, 3), checkout, ...args.slice(4)], { env, encoding: "utf8" });
                    expect(result.error).toBeUndefined();
                    expect(result.status).toBe(reason ? 1 : 0);
                    expect(result.stderr.trim()).toBe(reason);
                    collected = true;
                    return { exitCode: result.status!, stdout: async () => result.stdout, logs: async function* () {
                        yield { stream: "stderr", data: result.stderr };
                    } };
                }
                return { exitCode: cmd === "curl" ? 6 : 0, stdout: async () => "" };
            });
            const result = f.provider.execute(f.binding, { title: "Fixture", rationale: "Collect scoped edit" }, f.signal);
            if (reason) {
                const check = reason === "source revision changed" ? "revision"
                    : reason === "unexpected canary output" ? "content"
                    : "change-set recheck=" + (scenario === "empty edit" ? "no-edit" : "unexpected-changes");
                await expect(result).rejects.toThrow(new Error(
                    `The independent sandbox collector rejected the canary result. exit=1 check=${check} tools=unavailable`));
            }
            else {
                const output = await result;
                expect(output.files).toEqual([{ path, contentBase64: Buffer.from(after).toString("base64") }]);
                verifyRemoteReturn(f.binding, verifyProvision(f.binding, provision, f.trust, Date.now()),
                    output.receipt, f.trust.publicKey, Date.now());
            }
            expect(collected).toBe(true);
            await f.provider.dispose(f.binding);
        } finally {
            rmSync(checkout, { recursive: true, force: true });
        }
    });

    it.each([["expected-change", "expected-change"], ["untrusted private data", "unavailable"]])(
        "keeps a rejected edit closed when the follow-up observation reports %s", async (observation, reported) => {
            const f = setup("MB03-MISSION-001", undefined, true);
            await f.provider.provision(f.binding, f.signal);
            f.vm.runCommand.mockImplementation(async ({ cmd, args }) => {
                if (cmd === "python3" && args?.length === 7) return {
                    exitCode: 1, stdout: async () => "", logs: async function* () {
                        yield { stream: "stderr", data: "only the approved regular file may change" };
                    }
                };
                return { exitCode: 0, stdout: async () => observation };
            });
            await expect(f.provider.execute(f.binding, { title: "review", rationale: "" }, f.signal)).rejects.toThrow(
                new Error("The independent sandbox collector rejected the canary result. exit=1 check=change-set recheck=" +
                    reported + " tools=unavailable"));
            await f.provider.dispose(f.binding);
            expect(f.vm.stop).toHaveBeenCalledOnce();
        });

    it("runs the full rehearsal with the mission argv and confines the scripted patch to the ack drill", async () => {
        const workerArgs = async (rehearsal: boolean, scriptedAckDrill = false) => {
            const f = setup("MB03-MISSION-001", undefined, rehearsal, scriptedAckDrill);
            await f.provider.provision(f.binding, f.signal);
            await f.provider.execute(f.binding, { title: "review", rationale: "one file" }, f.signal);
            const invocation = f.vm.runCommand.mock.calls.find(([command]) => command.cmd === "runuser" && command.args?.includes("exec"))?.[0];
            expect(invocation?.args).toBeDefined();
            return invocation!.args!;
        };
        const mission = await workerArgs(false);
        expect(await workerArgs(true)).toEqual(mission);
        const rehearsal = await workerArgs(true, true);
        const envPrefix = "shell_environment_policy.set.PBOS_REHEARSAL_PATCH=";
        const at = rehearsal.findIndex(arg => arg.startsWith(envPrefix));
        expect(at).toBeGreaterThan(0);
        expect(rehearsal[at - 1]).toBe("--config");
        expect([...rehearsal.slice(0, at - 1), ...rehearsal.slice(at + 1, -1)]).toEqual(mission.slice(0, -1));
        expect(mission).toContain("model_providers.pbos_broker.stream_max_retries=0");
        expect(mission).toContain("model_providers.pbos_broker.request_max_retries=0");
        expect(mission.at(-1)).toContain("Read applicable repository instructions.");
        expect(mission.at(-1)).not.toContain("*** Begin Patch");
        expect(rehearsal.at(-1)).not.toContain("Read applicable repository instructions.");
        expect(rehearsal.at(-1)).toContain('/usr/local/bin/apply_patch "$PBOS_REHEARSAL_PATCH"');
        expect(rehearsal.at(-1)).not.toContain("*** Begin Patch");
        expect(JSON.parse(rehearsal[at].slice(envPrefix.length))).toBe([
            "*** Begin Patch", `*** Update File: ${playbookRemotePath("MB03-MISSION-001")}`, "@@",
            "-# MB-03 placeholder — not completed", "+# MB-03 output verified by Codex", "*** End Patch"
        ].join("\n"));
    });

    it("passes Markdown quotes and shell metacharacters as one literal patch argument", async () => {
        const content = "It's `code` with $HOME and a blank line.\n\nLast line.\n";
        const f = setup("MB03-MISSION-001", { sourceSha, before, after: content,
            codexBinaryDigest: "a".repeat(64), modelOrigin: "https://broker.example.invalid" }, true, true);
        await f.provider.provision(f.binding, f.signal);
        await f.provider.execute(f.binding, { title: "review", rationale: "one file" }, f.signal);
        const call = f.vm.runCommand.mock.calls.find(([cmd]) => cmd.cmd === "runuser" && cmd.args?.includes("exec"));
        const prompt = call?.[0].args?.at(-1) ?? "";
        const command = prompt.split("\n\n")[1];
        expect(command).toBe('/usr/local/bin/apply_patch "$PBOS_REHEARSAL_PATCH"');
        const envPrefix = "shell_environment_policy.set.PBOS_REHEARSAL_PATCH=";
        const setting = call?.[0].args?.find(arg => arg.startsWith(envPrefix));
        const patch = JSON.parse(setting!.slice(envPrefix.length));
        // Count and capture the actual shell argument. The Linux image test runs the pinned executable.
        const output = execFileSync("/bin/sh", ["-c", command.replace("/usr/local/bin/apply_patch",
            'capture() { test "$#" = 1 && printf "%s" "$1"; }; capture')], { encoding: "utf8",
            env: { PATH: "/usr/bin:/bin", HOME: "must remain literal", PBOS_REHEARSAL_PATCH: patch } });
        expect(output).toBe(["*** Begin Patch", "*** Update File: " + playbookRemotePath("MB03-MISSION-001"),
            "@@", "-" + before.trimEnd(), "+It's `code` with $HOME and a blank line.", "+", "+Last line.", "*** End Patch"].join("\n"));
        await f.provider.dispose(f.binding);
    });

    it.each([
        { exact: true, diagnostic: "command not found", category: "command-missing" },
        { exact: false, diagnostic: "command not found", category: "command-missing" },
        { exact: false, diagnostic: "apply_patch accepts exactly one argument.", category: "patch-argument-count" },
        { exact: false, diagnostic: "Invalid hunk at line 3", category: "patch-hunk" },
        { exact: false, diagnostic: "Invalid patch text", category: "patch-format" },
    ])("keeps a failed rehearsal closed and records $category (exact=$exact)", async ({ exact, diagnostic, category }) => {
        const f = setup("MB03-MISSION-001", undefined, true);
        await f.provider.provision(f.binding, f.signal);
        f.vm.runCommand.mockImplementation(async command => {
            const stdout = async () => "private value";
            if (command.cmd === "runuser" && command.args?.includes("exec")) {
                return { exitCode: 1, cmdId: "cmd_123abc", stdout, logs: async function* () {
                    const item = { type: "command_execution", status: "failed", command: "private value",
                        exit_code: 127, aggregated_output: "private value: " + diagnostic };
                    yield { stream: "stdout", data: JSON.stringify({ type: "item.completed", item }) + "\n" };
                    yield { stream: "stderr", data: "private value" };
                } };
            }
            return { exitCode: exact ? 0 : 1, stdout };
        });
        await expect(f.provider.execute(f.binding, { title: "fixture", rationale: "" }, f.signal)).rejects
            .toThrow(new Error("The Vercel Codex canary exited unsuccessfully. exit=1 command=cmd_123abc " +
                "tools=command-failed-exit-127-" + category + " finalEdit=" + (exact ? "exact" : "unverified")));
        await f.provider.dispose(f.binding);
        expect(f.vm.stop).toHaveBeenCalledTimes(1);
        expect(f.policy.modelLeases.revoke).toHaveBeenCalledTimes(1);
    });

    it.each([
        ["unexpected canary output\n", "content"],
        ["unexpected canary output: private value\n", "unavailable"],
        ["x".repeat(513), "unavailable"],
    ])("retains only allowlisted evidence when the edit exits zero and collection fails", async (message, check) => {
        const f = setup("MB03-MISSION-001", undefined, true);
        await f.provider.provision(f.binding, f.signal);
        f.vm.runCommand.mockImplementation(async command => {
            const stdout = async () => "private value";
            if (command.cmd === "runuser" && command.args?.includes("exec")) {
                return { exitCode: 0, stdout, logs: async function* () {
                    yield { stream: "stdout", data: JSON.stringify({ type: "item.completed",
                        item: { type: "file_change", status: "failed", changes: ["private value"] } }) };
                } };
            }
            return { exitCode: 1, stdout, logs: async function* () {
                yield { stream: "stdout", data: "private value" };
                yield { stream: "stderr", data: message.slice(0, 5) };
                yield { stream: "stderr", data: message.slice(5) };
            } };
        });
        await expect(f.provider.execute(f.binding, { title: "fixture", rationale: "" }, f.signal)).rejects.toThrow(new Error(
            `The independent sandbox collector rejected the canary result. exit=1 check=${check} tools=patch-failed`));
        await f.provider.dispose(f.binding);
        expect(f.vm.stop).toHaveBeenCalledOnce();
        expect(f.policy.modelLeases.revoke).toHaveBeenCalledOnce();
    });

    it("rejects a different Sandbox before provisioning or stopping it", async () => {
        const f = setup();
        f.vm.name = "other-sandbox";
        f.api.create.mockResolvedValueOnce(f.vm);
        await expect(f.provider.provision(f.binding, f.signal)).rejects.toThrow("Sandbox identity mismatch");
        await expect(f.provider.dispose(f.binding)).rejects.toThrow("Sandbox identity mismatch");
        expect(f.vm.runCommand).not.toHaveBeenCalled();
        expect(f.policy.modelLeases.issue).not.toHaveBeenCalled();
        expect(f.vm.stop).not.toHaveBeenCalled();
    });

    it("refuses to stop an unrelated Sandbox returned by a cleanup lookup", async () => {
        const f = setup();
        f.api.create.mockRejectedValueOnce(new Error("create response lost"));
        f.vm.name = "other-sandbox";
        f.api.get.mockResolvedValueOnce(f.vm);
        await expect(f.provider.provision(f.binding, f.signal)).rejects.toThrow();
        await expect(f.provider.dispose(f.binding)).rejects.toThrow("Sandbox identity mismatch");
        expect(f.vm.stop).not.toHaveBeenCalled();
    });

    it("leaves a conflicting matching-name Sandbox untouched after an explicit create denial", async () => {
        const f = setup();
        const transport = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(null, { status: 403 }));
        try {
            f.api.create.mockImplementationOnce(async params => {
                const send = (params as { name: string; fetch: typeof fetch }).fetch;
                await send("https://sandbox.example.invalid/v3/sandboxes", { method: "POST" });
                throw new Error("Expected the create to be denied");
            });
            await expect(f.provider.provision(f.binding, f.signal)).rejects.toThrow("HTTP 403");
            await expect(f.provider.dispose(f.binding)).rejects.toThrow("conflicts with rejected creation");
            expect(f.api.get).toHaveBeenCalledOnce();
            expect(f.vm.stop).not.toHaveBeenCalled();
            expect(f.policy.dispatch.reserve).toHaveBeenCalledOnce();
            expect(transport).toHaveBeenCalledOnce();
        } finally {
            transport.mockRestore();
        }
    });

    it("does not reserve dispatch if disposal occurred while resolving the controller identity", async () => {
        const f = setup();
        let release!: () => void;
        const pending = new Promise<void>(resolve => { release = resolve; });
        const policy = { ...f.policy, credentials: async () => { await pending; return f.policy.credentials(); } };
        const provider = new VercelPlaybookProvider(policy, f.api as unknown as Pick<typeof Sandbox, "create" | "get">);
        const provisioning = provider.provision(f.binding, f.signal);
        await provider.dispose(f.binding);
        release();
        await expect(provisioning).rejects.toThrow();
        expect(policy.dispatch.reserve).not.toHaveBeenCalled();
        expect(f.api.create).not.toHaveBeenCalled();
    });

    it.each(["creation", "lease issuance"])("does not advance provisioning after disposal during %s", async phase => {
        const f = setup();
        let release!: () => void;
        let reached!: () => void;
        const pending = new Promise<void>(resolve => { release = resolve; });
        const active = new Promise<void>(resolve => { reached = resolve; });
        if (phase === "creation") {
            f.api.create.mockImplementationOnce(async ({ name }) => {
                reached();
                await pending;
                return Object.assign(f.vm, { name });
            });
        } else {
            const issue = f.policy.modelLeases.issue.getMockImplementation()!;
            f.policy.modelLeases.issue.mockImplementationOnce(async () => {
                reached();
                await pending;
                return issue();
            });
        }
        const provisioning = f.provider.provision(f.binding, f.signal);
        await active;
        const disposing = f.provider.dispose(f.binding);
        release();
        await expect(provisioning).rejects.toThrow("disposed");
        await disposing;
        if (phase === "creation") {
            expect(f.vm.runCommand).not.toHaveBeenCalled();
            expect(f.policy.modelLeases.issue).not.toHaveBeenCalled();
        } else {
            expect(f.policy.modelLeases.revoke).toHaveBeenCalledOnce();
        }
        expect(f.vm.updateNetworkPolicy).not.toHaveBeenCalled();
        expect(f.vm.stop).toHaveBeenCalledOnce();
    });

    it.each(["wrong image", "persistent", "snapshot", "missing session"])(
        "keeps the reservation and refuses a same-name cleanup target with %s", async mismatch => {
            const f = setup();
            f.api.create.mockRejectedValueOnce(new Error("create response lost"));
            const recovered = { ...f.vm, name: `pbos-playbook-${f.binding.fence}`,
                image: mismatch === "wrong image" ? f.policy.image.replace(/a$/, "b") : f.policy.image,
                persistent: mismatch === "persistent", currentSnapshotId: mismatch === "snapshot" ? "snapshot-id" : undefined,
                currentSession: mismatch === "missing session" ? () => ({ sessionId: "" }) : f.vm.currentSession };
            f.api.get.mockResolvedValueOnce(recovered);
            await expect(f.provider.provision(f.binding, f.signal)).rejects.toThrow();
            await expect(f.provider.dispose(f.binding)).rejects.toThrow();
            expect(f.api.get).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ name: recovered.name, resume: false }));
            expect(f.vm.stop).not.toHaveBeenCalled();
            expect(f.api.create).toHaveBeenCalledOnce();
            expect(f.policy.dispatch.reserve).toHaveBeenCalledOnce();
            expect(f.policy.modelLeases.issue).not.toHaveBeenCalled();
        }
    );

    it.each(["stop", "revocation"])("waits for outstanding cleanup after failed %s", async failed => {
        const f = setup();
        await f.provider.provision(f.binding, f.signal);
        let release!: () => void;
        const pending = new Promise<void>(resolve => { release = resolve; });
        if (failed === "stop") {
            f.vm.stop.mockRejectedValueOnce(new Error("failed stop"));
            f.api.get.mockRejectedValueOnce(new Error("lookup unavailable"));
            f.policy.modelLeases.revoke.mockImplementationOnce(async () => { await pending; return undefined; });
        } else {
            f.policy.modelLeases.revoke.mockRejectedValueOnce(new Error("failed revocation"));
            f.vm.stop.mockImplementationOnce(async () => {
                await pending;
                return { id: f.vm.currentSession().sessionId, status: "stopped" };
            });
        }
        let settled = false;
        const disposed = f.provider.dispose(f.binding);
        void disposed.then(() => { settled = true; }, () => { settled = true; });
        try {
            await new Promise(resolve => setImmediate(resolve));
            expect(f.vm.stop).toHaveBeenCalledOnce();
            expect(f.policy.modelLeases.revoke).toHaveBeenCalledOnce();
            expect(settled).toBe(false);
        } finally {
            release();
            await expect(disposed).rejects.toThrow(`failed ${failed}`);
        }
        await expect(f.provider.dispose(f.binding)).rejects.toThrow(`failed ${failed}`);
        expect(f.vm.stop).toHaveBeenCalledOnce();
        expect(f.policy.modelLeases.revoke).toHaveBeenCalledOnce();
    });

    it("reports both failed cleanup operations without issuing a receipt", async () => {
        const f = setup();
        await f.provider.provision(f.binding, f.signal);
        f.vm.stop.mockRejectedValueOnce(new Error("stop unavailable"));
        f.api.get.mockRejectedValueOnce(new Error("lookup unavailable"));
        f.policy.modelLeases.revoke.mockRejectedValueOnce(new Error("revocation unavailable"));
        await expect(f.provider.dispose(f.binding)).rejects.toThrow("Sandbox shutdown and model lease revocation both failed");
        expect(f.vm.stop).toHaveBeenCalledOnce();
        expect(f.policy.modelLeases.revoke).toHaveBeenCalledOnce();
    });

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
                    const send = (params as { name: string; fetch: typeof fetch }).fetch;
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

    it("stops before issuing credentials when the actual tool sandbox cannot start", async () => {
        const f = setup();
        f.vm.runCommand.mockResolvedValueOnce({exitCode: 0, stdout: async () => ""})
            .mockResolvedValueOnce({exitCode: 1, stdout: async () => ""});
        await expect(f.provider.provision(f.binding, f.signal)).rejects.toThrow("tool sandbox preflight");
        const probe = f.vm.runCommand.mock.calls[1][0];
        expect(probe.cmd).toBe("runuser");
        expect(probe.args).toEqual(expect.arrayContaining(["sandbox", "sandbox_workspace_write.network_access=false",
            "/usr/bin/test", "-w", playbookRemotePath("MB03-MISSION-001")]));
        expect(f.policy.modelLeases.issue).not.toHaveBeenCalled();
        expect(f.vm.updateNetworkPolicy).not.toHaveBeenCalled();
        await f.provider.dispose(f.binding);
        expect(f.vm.stop).toHaveBeenCalledOnce();
    });

    it("performs a non-dispatch sandbox probe without model credentials or a reservation", async () => {
        const f = setup();
        await expect(f.provider.probe(f.signal)).resolves.toMatchObject({
            status: "READY_WITHOUT_MODEL", sourceSha
        });
        expect(f.policy.dispatch.reserve).not.toHaveBeenCalled();
        expect(f.policy.modelLeases.issue).not.toHaveBeenCalled();
        expect(f.vm.stop).toHaveBeenCalledOnce();
        expect(f.vm.runCommand.mock.calls.map(([command]) => command.cmd)).toEqual(["python3", "runuser", "curl"]);
    });
});

describe("disposable live-probe routing (simulated Vercel transport)", () => {
    const before = readFileSync("pbos/production-runtime/tests/fixtures/mission-001-reviewed-input.md", "utf8");
    it("looks up and tears down a rehearsal sandbox when its create acknowledgment was lost", async () => {
        const f = setup();
        const sessionId = f.vm.currentSession().sessionId;
        f.vm.image = rehearsalWorker.image;
        f.api.create.mockRejectedValueOnce(new Error("lost create acknowledgment"));
        const get = vi.fn()
            .mockImplementationOnce(async ({ name }: { name: string }) => ({ ...f.vm, name }))
            .mockImplementationOnce(async ({ name }: { name: string }) => ({
                name, image: rehearsalWorker.image, persistent: false,
                currentSession: () => ({ sessionId, status: "stopped", requestedStopAt: new Date(1000), stoppedAt: new Date(2000) })
            }));
        const api = { create: f.api.create, get } as unknown as Pick<typeof Sandbox, "create" | "get">;

        await expect(probeWorkerEdit("fixture-token", before, "fixture", f.signal, api))
            .rejects.toThrow(/create outcome unknown.*teardown=stopped/);
        const name = f.api.create.mock.calls[0][0].name;
        expect(f.api.create).toHaveBeenCalledOnce();
        expect(get.mock.calls.map(([request]) => [request.name, request.resume])).toEqual([[name, false], [name, false]]);
        expect(f.vm.stop).toHaveBeenCalledOnce();
        expect(f.vm.runCommand).not.toHaveBeenCalled();
    });

    it.each(["wrong identity", "wrong image", "persistent", "snapshot", "missing"])(
        "fails closed on ambiguous create with %s read-back", async outcome => {
            const f = setup();
            f.api.create.mockRejectedValueOnce(new Error("lost create acknowledgment"));
            const get = vi.fn(async ({ name }: { name: string }) => {
                if (outcome === "missing") throw Error("unavailable");
                return { ...f.vm, name: outcome === "wrong identity" ? "other" : name,
                    image: outcome === "wrong image" ? "unrelated" : rehearsalWorker.image,
                    persistent: outcome === "persistent", currentSnapshotId: outcome === "snapshot" ? "snapshot" : undefined };
            });

            await expect(probeWorkerEdit("fixture-token", before, "fixture", f.signal,
                { create: f.api.create, get } as unknown as Pick<typeof Sandbox, "create" | "get">))
                .rejects.toThrow(/create outcome unknown.*teardown=unconfirmed/);
            expect(f.api.create).toHaveBeenCalledOnce();
            expect(get).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ resume: false }));
            expect(f.vm.stop).not.toHaveBeenCalled();
            expect(f.vm.runCommand).not.toHaveBeenCalled();
        }
    );

    it("does not look up or retry an explicitly rejected sandbox create", async () => {
        const f = setup();
        const get = vi.fn();
        f.api.create.mockRejectedValueOnce(new SandboxCreateError("Sandbox create returned HTTP 403.", 403));

        await expect(probeWorkerEdit("fixture-token", before, "fixture", f.signal,
            { create: f.api.create, get } as unknown as Pick<typeof Sandbox, "create" | "get">))
            .rejects.toThrow("Sandbox create returned HTTP 403.");
        expect(f.api.create).toHaveBeenCalledOnce();
        expect(get).not.toHaveBeenCalled();
        expect(f.vm.stop).not.toHaveBeenCalled();
    });

    it("rejects a different Sandbox before rehearsing or stopping it", async () => {
        const f = setup();
        f.vm.image = rehearsalWorker.image;
        f.vm.name = "other-sandbox";
        f.api.create.mockResolvedValueOnce(f.vm);
        await expect(probeWorkerEdit("fixture-token", before, "fixture", f.signal,
            f.api as unknown as Pick<typeof Sandbox, "create" | "get">)).rejects.toThrow("Sandbox identity mismatch");
        expect(f.vm.runCommand).not.toHaveBeenCalled();
        expect(f.vm.stop).not.toHaveBeenCalled();
    });
    it.each(["verified", "wrong bytes", "missing tool turn", "namespace denied", "wrong readback session", "missing readback", "command and teardown failed"])("requires all evidence: %s", async outcome => {
        const f = setup();
        f.vm.image = rehearsalWorker.image;
        const after = "# Disposable MB-03 worker edit verified\n";
        f.vm.runCommand.mockImplementation(async command => {
            const denied = (outcome === "namespace denied" || outcome === "command and teardown failed") && command.args?.includes("sandbox");
            const output = command.cmd === "cat" ? (outcome === "missing tool turn" ? "" : "call_mb03_fixture")
                : Buffer.from(outcome === "wrong bytes" ? "-" : after).toString("base64");
            return { exitCode: denied ? 1 : 0, stderr: async () => "bwrap: No permissions to create new namespace",
                stdout: async () => output };
        });
        const get = vi.fn(async (params: {name: string}) => {
            if (outcome === "missing readback" || outcome === "command and teardown failed") throw new Error("lookup unavailable");
            return { name: params.name, image: rehearsalWorker.image, persistent: false, currentSession: () => ({
                sessionId: outcome === "wrong readback session" ? "unrelated-session" : f.vm.currentSession().sessionId,
                status: "stopped", requestedStopAt: new Date(1000), stoppedAt: new Date(2000),
            }) };
        });
        if (outcome === "command and teardown failed") {
            f.vm.stop.mockRejectedValueOnce(new Error("lost acknowledgment"));
        }
        const result = probeWorkerEdit("fixture-token", before, "fixture", f.signal, { create: f.api.create, get } as unknown as Pick<typeof Sandbox, "create" | "get">);
        if (outcome === "verified") await expect(result).resolves.toMatchObject({ image: rehearsalWorker.image, teardown: "stopped",
            teardownEvidence: "session-readback", outputSha256: evidenceDigest(after), verifiedChangedFiles: 1 });
        else if (outcome === "wrong readback session") await expect(result).rejects.toThrow("readback-mismatch");
        else if (outcome === "missing readback") await expect(result).rejects.toThrow("readback-unavailable");
        else if (outcome === "command and teardown failed") await expect(result).rejects.toThrow(/bwrap: No permissions.*teardown.*readback-unavailable/);
        else await expect(result).rejects.toThrow(outcome === "namespace denied" ? "bwrap: No permissions" :
            outcome === "wrong bytes" ? "unexpected" : "tool turn");
        expect(f.vm.stop).toHaveBeenCalledOnce();
        expect(get).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({name: f.vm.name, resume: false}));
        expect(f.api.create).toHaveBeenCalledWith(expect.objectContaining({persistent: false, networkPolicy: "deny-all", ports: []}));
        expect(f.vm.updateNetworkPolicy).not.toHaveBeenCalled();
        expect(f.policy.dispatch.reserve).not.toHaveBeenCalled();
    });
});

// The image workflow sets this only on a disposable Linux runner. Real guest
// processes run with no external network, host mounts, tokens, or model service.
it.skipIf(process.env.MB03_OFFLINE_IMAGE_TEST !== "1")("rehearses the provider commands inside the built Playbook image", async () => {
    const sha = process.env.PLAYBOOK_SOURCE_SHA!;
    expect([ "b2c2259d67f30ca068f32cd1889542991f294e42", "1c313d5f1ce98569a2db940ee7a64e311459c1bf" ]).toContain(sha);
    const path = playbookRemotePath("MB03-MISSION-001");
    const guest = (cwd: string, ...args: string[]) => JSON.parse(execFileSync("python3", [
        "pbos/master-builder/tests/offline-worker/client.py", cwd, ...args
    ], {encoding: "utf8", timeout: 45_000})) as {status: number; stdout: string; stderr: string};
    const run = (...args: string[]) => {
        const result = guest("/", ...args);
        expect(result.status, result.stderr).toBe(0);
        return result.stdout;
    };
    const blob = run("git", "-C", "/opt/pbos-source", "rev-parse", sha + ":" + path).trim();
    expect(blob).toBe("7e046b0a3b1526a8a683eef2e3a9991c40325094");
    const decision = continuationReview.decision;
    const missionProfile = process.env.MB03_OFFLINE_EDIT_PROFILE === "mission";
    const ackDrill = process.env.MB03_OFFLINE_EDIT_PROFILE === "ack-drill";
    if (missionProfile) expect(sha).toBe(decision.originalSource);
    let after = "# Disposable MB-03 worker edit verified\n";
    if (sha === decision.originalSource) {
        // Independently bind the proposal compiler to the reviewed historical document.
        // Its source manifest and the separately mounted runtime Canon have different pins.
        const reviewed = readFileSync("pbos/production-runtime/tests/fixtures/mission-001-reviewed-output.md", "utf8");
        expect(evidenceDigest(reviewed)).toBe(decision.contentSha256);
        const pin = reviewed.match(/^- `docs\/PPS\/manifest\.json` SHA-256 `([a-f0-9]{64})`$/m);
        expect(pin).not.toBeNull();
        const compiled = await generateHostedPlaybookProposal("MB03-MISSION-001", sha, pin![1],
            async (file, revision) => run("git", "-C", "/opt/pbos-source", "show", revision + ":" + file));
        expect(compiled.proposal).toMatchObject({ path: decision.path, branch: decision.branch, content: reviewed });
        expect(compiled.contentSha256).toBe(decision.contentSha256);
        expect(blob).toBe(decision.beforeBlob);
        if (missionProfile) after = compiled.proposal.content;
    }
    const f = setup("MB03-MISSION-001", {
        after,
        sourceSha: sha, before: run("git", "-C", "/opt/pbos-source", "cat-file", "blob", blob),
        codexBinaryDigest: "b76a027d6b210f9a8da7aaf321dd235c700f0ef7a794d4a5314b9af6c134f0f0",
        modelOrigin: "http://127.0.0.1:18884"
    }, !missionProfile, ackDrill);
    // The fixture supplies a tool call. Only the unprivileged Codex process may make the edit.
    run("python3", "-I", "-c",
        "import subprocess,sys; subprocess.Popen(sys.argv[1:], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)",
        "python3", "-I", "/tmp/mb03-tool-fixture.py", path, Buffer.from(after).toString("base64"), Buffer.from(f.target.before).toString("base64"),
        ...(ackDrill ? ["--verify-rehearsal-prompt"] : []));
    run("python3", "-I", "-c", [
        "import pathlib, subprocess, sys, time",
        "with open('/root/mb03-broker.log', 'w') as log:",
        "    child = subprocess.Popen(['/root/mb03-node', '-e', 'require(process.argv[1])', '/root/mb03-broker.cjs', *sys.argv[1:]],",
        "        stdin=subprocess.DEVNULL, stdout=log, stderr=log, start_new_session=True)",
        "    for _ in range(100):",
        "        if pathlib.Path('/root/mb03-broker-ready').exists(): break",
        "        if child.poll() is not None: sys.exit(pathlib.Path(log.name).read_text())",
        "        time.sleep(0.05)",
        "    else: sys.exit('Offline broker did not start')",
    ].join("\n"), JSON.stringify(f.binding), ackDrill ? "ack-drill" : "full");
    let collectorInvocation: string[] = [];
    let collectorCwd = "";
    let workerInvocation: string[] = [];
    let workerCwd = "";
    f.vm.runCommand.mockImplementation(async command => {
        const prefix = command.sudo ? ["sudo", "-n", "--"] : [];
        const cwd = command.cwd ?? "/";
        const args = command.args ?? [];
        if (command.cmd === "python3" && args.length === 7 && args[4] === path) {
            collectorInvocation = [...prefix, command.cmd, ...args];
            collectorCwd = cwd;
        }
        const result = guest(cwd, ...prefix, command.cmd, ...args);
        if (command.cmd !== "runuser" || args.includes("sandbox")) {
            if (result.status !== 0) throw Error("Offline container command failed: " + result.stderr);
            return {exitCode: 0, stdout: async () => result.stdout};
        }
        workerInvocation = [...prefix, command.cmd, ...args];
        workerCwd = cwd;
        expect(result.status, result.stderr + result.stdout).toBe(0);
        expect(run("cat", "/tmp/mb03-tool-receipt")).toBe("call_mb03_fixture");
        // Both captures are made at the upstream, after the real broker forwards the CLI requests.
        const initial = JSON.parse(run("cat", "/tmp/mb03-request-body"));
        const final = JSON.parse(run("cat", "/tmp/mb03-tool-output-request-body"));
        const prompt = args.at(-1)!;
        if (ackDrill) {
            expect(prompt).toContain('/usr/local/bin/apply_patch "$PBOS_REHEARSAL_PATCH"');
        } else {
            expect(prompt).toContain("Read applicable repository instructions.");
            expect(prompt).toContain(JSON.stringify(after));
        }
        expect(args.some(arg => arg.startsWith("shell_environment_policy.set.PBOS_REHEARSAL_PATCH="))).toBe(ackDrill);
        expect(initial.input).toContainEqual(expect.objectContaining({ role: "user", content: expect.arrayContaining([
            expect.objectContaining({ type: "input_text", text: expect.stringContaining(prompt) })
        ]) }));
        expect(final.input).toContainEqual(expect.objectContaining({call_id: "call_mb03_fixture",
            type: expect.stringMatching(/^(custom_tool_call_output|function_call_output)$/)}));
        if (ackDrill) expect(final.tool_choice).toBe("none");
        else expect(final.tool_choice).not.toBe("none");
        for (const body of [initial, final]) {
            expect(body).toMatchObject({model: "gpt-4.1-mini", stream: true, store: false});
            expect(body).not.toHaveProperty("reasoning");
            expect(body.include ?? []).not.toContain("reasoning.encrypted_content");
        }
        if (!missionProfile) {
            const streams = run("cat", "/root/mb03-streams.jsonl").trim().split("\n").map(line => JSON.parse(line));
            expect(streams).toEqual([1, 2].map(responseOrdinal => ({
                event: "pbos.mb03.rehearsal-broker-stream.v1", bindingSha256: evidenceDigest(evidenceJson(f.binding)), responseOrdinal,
            })));
            expect(run("curl", "-sS", "-o", "/dev/null", "-w", "%{http_code}", "-d", "{}", "http://127.0.0.1:18884/v1/responses")).toBe("403");
        }
        run("python3", "-I", "-c", [
            "import os, pathlib, signal, time",
            "os.kill(int(pathlib.Path('/root/mb03-broker-ready').read_text()), signal.SIGTERM)",
            "for _ in range(50):",
            "    if pathlib.Path('/root/mb03-broker-retired').exists(): break",
            "    time.sleep(0.1)",
        ].join("\n"));
        expect(run("cat", "/root/mb03-broker-retired")).toBe("revoked");
        const binary = args.indexOf("/usr/local/bin/codex");
        expect(binary).toBeGreaterThan(0);
        const worker = [...prefix, command.cmd, ...args.slice(0, binary)];
        expect(Number(guest(cwd, ...worker, "id", "-u").stdout.trim())).toBeGreaterThan(0);
        expect(guest(cwd, ...worker, "sudo", "-n", "--", "id").status).toBe(1);
        expect(guest(cwd, ...worker, "test", "-f", ".git").status).toBe(0);
        expect(guest(cwd, ...worker, "test", "-w", ".git").status).toBe(1);
        for (const directory of [".", ".agents", ".codex", ".aws"]) {
            expect(guest(cwd, ...worker, "test", "-d", directory).status).toBe(0);
            expect(guest(cwd, ...worker, "test", "-w", directory).status).toBe(1);
        }
        return {exitCode: 0, stdout: async () => ""};
    });
    await f.provider.provision(f.binding, f.signal);
    const output = await f.provider.execute(f.binding, {title: "offline", rationale: "fixture"}, f.signal);
    expect(output.files).toEqual([{path, contentBase64: Buffer.from(after).toString("base64")}]);
    expect(f.vm.runCommand).toHaveBeenCalledTimes(4);
    if (missionProfile) return; // Rehearsal-only refusal and no-edit scenarios run in the other fresh guest.
    // Run the same binary, uid, prompt and isolation policy against a controlled
    // two-tool upstream. Older clients classified an empty 403 as retryable.
    // The completed two-turn lease is retired. The remaining CLI-only error fixtures
    // address the synthetic endpoint directly to exercise scripted denials and no-edit output.
    const modelUrl = workerInvocation.indexOf('model_providers.pbos_broker.base_url="http://127.0.0.1:18884/v1"');
    expect(modelUrl).toBeGreaterThan(0);
    workerInvocation[modelUrl] = 'model_providers.pbos_broker.base_url="http://127.0.0.1:18883/v1"';
    const retrySetting = workerInvocation.indexOf("model_providers.pbos_broker.stream_max_retries=0");
    expect(retrySetting).toBeGreaterThan(0);
    expect(workerInvocation[retrySetting - 1]).toBe("--config");
    const previousInvocation = workerInvocation.slice();
    previousInvocation.splice(retrySetting - 1, 2);
    for (const [argv, expectedDenials] of [[previousInvocation, 6], [workerInvocation, 1]] as const) {
        run("truncate", "-s", "0", "/tmp/mb03-denial-trace");
        const denied = guest(workerCwd, ...argv);
        expect(denied.status).not.toBe(0);
        const events = run("cat", "/tmp/mb03-denial-trace").trim().split("\n")
            .map(line => JSON.parse(line) as { previousTools: string[]; inputDigest: string });
        expect(events).toHaveLength(2 + expectedDenials);
        expect(events[0].previousTools).toEqual([]);
        expect(events[1].previousTools).toEqual(["call_probe_1"]);
        for (const event of events.slice(2)) {
            expect(event.previousTools).toEqual(["call_probe_1", "call_probe_2"]);
            expect(event.inputDigest).toBe(events[2].inputDigest);
        }
        expect(run("cat", join(workerCwd, path))).toBe(after);
    }
    // Reset only the test preimage after proving the positive path. A text-only model reply
    // must produce a successful CLI exit and a real collector rejection under the same isolation.
    run("python3", "-I", "-c", "import base64,pathlib,sys;pathlib.Path(sys.argv[1]).write_bytes(base64.b64decode(sys.argv[2]))",
        join(workerCwd, path), Buffer.from(f.target.before).toString("base64"));
    run("touch", "/tmp/mb03-text-only-fixture");
    const textOnly = guest(workerCwd, ...workerInvocation);
    expect(textOnly.status, textOnly.stderr).toBe(0);
    expect(run("cat", join(workerCwd, path))).toBe(f.target.before);
    expect(collectorInvocation.length).toBeGreaterThan(0);
    const unchanged = guest(collectorCwd, ...collectorInvocation);
    expect(unchanged.status).toBe(1);
    expect(unchanged.stderr.trim()).toBe("only the approved regular file may change");
}, 120_000);
