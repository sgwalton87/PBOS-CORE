import { randomUUID, sign } from "node:crypto";
import type { KeyObject } from "node:crypto";
import { a1SandboxTransport } from "./a1-sandbox-transport";
import { Sandbox } from "@vercel/sandbox";
import type { GenesisStateRepository, OperatorIdentityService } from "../genesis-state";
import type { VerifiableApproval } from "../genesis-state/operator-identity";
import type { ProductionMissionRequest } from "../production-runtime/production-mission-runner";
import type { DisposableCodexContext, Mb03Mission } from "./mb03-disposable-mission";
import { CodexCanonPhaseImplementationAgent, DISPOSABLE_CODEX_SANDBOX_CONFIG } from "../application-readiness/playbook-canon-phase-executor";
import { evidenceDigest, evidenceGitSha, evidenceJson, evidenceSha256, evidenceSignatureInput, remoteKeyFingerprint } from "./remote-attestation";
import type { SignedRemoteEvidence } from "./remote-attestation";
import { CANARY_AFTER, CANARY_BEFORE, CANARY_PATH, CANARY_REPOSITORY, createRemoteCanaryMission } from "./remote-canary";
import { assertPlaybookRemoteTarget, createRemotePlaybookMission, isPlaybookRehearsalScope, PLAYBOOK_REMOTE_REPOSITORY, type PlaybookRemoteTarget } from "./playbook-remote-mission";
import type { GcsRemoteDispatchJournal } from "./remote-dispatch-journal";
import { MODEL_LEASE_DEADLINE_MARGIN_MS, type HttpsModelLeaseIssuer, type ScopedModelLease } from "./remote-model-credential";
import { MAX_REMOTE_TTL_MS, REMOTE_DISPOSAL_DOMAIN, REMOTE_PROVISION_DOMAIN, REMOTE_RETURN_DOMAIN, runTrustedRemoteMission } from "./trusted-remote-worker";
import type { RemoteDisposal, RemoteProvision, RemoteReturn, RemoteWorkerBinding, RemoteWorkerTrust, TrustedRemoteWorkerProvider } from "./trusted-remote-worker";

const ROOT = "/var/lib/pbos-canary";
const WORKTREE = ROOT + "/worktree";
const HOME = ROOT + "/home";
const CODEX_HOME = HOME + "/codex";
const SCRATCH = ROOT + "/scratch";
const USER = "pboscanary";
const CODEX = "/usr/local/bin/codex";
interface RemoteSandboxTarget { readonly repository: string; readonly path: string; readonly before: string; readonly after: string; }
const CANARY_TARGET: RemoteSandboxTarget = { repository: CANARY_REPOSITORY, path: CANARY_PATH, before: CANARY_BEFORE, after: CANARY_AFTER };

const BOOTSTRAP = String.raw`
import hashlib, os, pathlib, stat, subprocess, sys
source, root, worktree, home, codex_home, scratch, user, path, origin, sha, codex, binary_hash, expected = sys.argv[1:]
def run(*args):
    return subprocess.check_output(args, text=True).strip()
def git(*args):
    return run("git", "-c", "safe.directory="+source, "-c", "safe.directory="+worktree,
        "-c", "core.hooksPath=/dev/null", *args)
if os.geteuid() != 0 or os.path.realpath(source) != source or git("-C", source, "rev-parse", "HEAD") != sha:
    raise SystemExit("unexpected source or init identity")
if git("-C", source, "remote", "get-url", "origin").removesuffix(".git") != origin:
    raise SystemExit("unexpected source origin")
if hashlib.sha256(pathlib.Path(codex).read_bytes()).hexdigest() != binary_hash:
    raise SystemExit("unexpected codex binary")
os.mkdir(root, 0o755)
run("useradd", "--no-create-home", "--home-dir", home, "--shell", "/usr/sbin/nologin", user)
uid = int(run("id", "-u", user))
gid = int(run("id", "-g", user))
if run("id", "-G", user) != str(gid) or uid == 0:
    raise SystemExit("unexpected worker privileges")
git("-C", source, "worktree", "add", "--detach", worktree, sha)
run("git", "config", "--system", "--add", "safe.directory", worktree)
os.chown(source, 0, 0)
os.chmod(source, 0o700)
for directory, folders, files in os.walk(worktree, followlinks=False):
    os.chown(directory, 0, 0)
    os.chmod(directory, 0o755)
    for item in folders + files:
        target = os.path.join(directory, item)
        info = os.lstat(target)
        if stat.S_ISLNK(info.st_mode):
            raise SystemExit("symlinks are unsupported in canary source")
        if stat.S_ISREG(info.st_mode):
            os.chown(target, 0, 0)
            os.chmod(target, 0o755 if info.st_mode & 0o111 else 0o644)
# Codex rust-v0.171.0 protects .git, .agents, .codex and .aws in workspace-write mode.
# Git already created the .git worktree file. Prepare the directory mount points
# before dropping privileges, preserving any tracked content.
if origin == "https://github.com/${PLAYBOOK_REMOTE_REPOSITORY}":
    for name in (".agents", ".codex", ".aws"):
        mountpoint = pathlib.Path(worktree, name)
        mountpoint.mkdir(mode=0o755, exist_ok=True)
        mountinfo = mountpoint.lstat()
        if not stat.S_ISDIR(mountinfo.st_mode) or mountinfo.st_uid != 0 or mountinfo.st_mode & 0o022:
            raise SystemExit("insecure Codex workspace mount point")
target = os.path.join(worktree, path)
info = os.lstat(target)
if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or pathlib.Path(target).read_text() != expected:
    raise SystemExit("unexpected canary input")
os.chown(target, uid, gid)
for directory in [home, codex_home, scratch]:
    os.mkdir(directory, 0o700)
    os.chown(directory, uid, gid)
# A non-root filesystem probe checks an allowed write permission and denied directory writes.
run("runuser", "-u", user, "--", "/usr/bin/test", "-w", target)
if subprocess.run(["runuser", "-u", user, "--", "/usr/bin/test", "-w", os.path.dirname(target)]).returncode != 1:
    raise SystemExit("worker can replace repository files")
if subprocess.run(["runuser", "-u", user, "--", "/usr/bin/test", "-r", source]).returncode != 1:
    raise SystemExit("worker can read administrative Git checkout")
`;

// Login shells in the pinned image cannot resolve Codex's transient patch helper.
// Expose only the pinned binary's shipped argv[0] entrypoint, before dropping privileges.
const PLAYBOOK_BOOTSTRAP = BOOTSTRAP.replace("os.mkdir(root, 0o755)", String.raw`
helper = pathlib.Path("/usr/local/bin/apply_patch")
parent = helper.parent.stat()
if parent.st_uid != 0 or parent.st_mode & 0o022:
    raise SystemExit("insecure patch command directory")
if not os.path.lexists(helper):
    helper.symlink_to(codex)
if not helper.is_symlink() or helper.lstat().st_uid != 0 or helper.resolve(strict=True) != pathlib.Path(codex):
    raise SystemExit("unexpected patch command")
os.mkdir(root, 0o755)`);

const COLLECT = String.raw`
import base64, os, pathlib, stat, subprocess, sys
root, relative, sha, expected = sys.argv[1:]
def git(*args):
    return subprocess.check_output(["git", "-c", "safe.directory="+root, "-C", root, *args])
if git("rev-parse", "HEAD").strip().decode() != sha or git("rev-parse", "--abbrev-ref", "HEAD").strip() != b"HEAD":
    raise SystemExit("source revision changed")
if git("status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignored") != b" M " + os.fsencode(relative) + b"\0":
    raise SystemExit("only the approved regular file may change")
target = os.path.join(root, relative)
if os.path.realpath(target) != target:
    raise SystemExit("noncanonical file path")
with os.fdopen(os.open(target, os.O_RDONLY | os.O_NOFOLLOW), "rb") as result:
    info = os.fstat(result.fileno())
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size > 1024:
        raise SystemExit("invalid output file")
    content = result.read(1025)
if content != expected.encode():
    raise SystemExit("unexpected canary output")
print(base64.b64encode(content).decode())
`;

// Preserve the legacy canary collector unchanged and use a strict 256 KiB
// bound for approved Playbook documentation output.
const PLAYBOOK_COLLECT = COLLECT.replace("info.st_size > 1024", "info.st_size > 262144")
    .replace("result.read(1025)", "result.read(262145)");

interface VercelControlIdentity {
    readonly token: string;
    readonly teamId: string;
    readonly projectId: string;
}

export interface VercelCanaryPolicy {
    readonly providerId: string;
    readonly authorityId: string;
    readonly sourceSha: string;
    readonly workerId: string;
    readonly image: string;
    readonly codexBinaryDigest: string;
    readonly model: string;
    readonly teamId: string;
    readonly projectId: string;
    readonly credentials: () => Promise<VercelControlIdentity>;
    readonly signer: KeyObject;
    readonly dispatch: Pick<GcsRemoteDispatchJournal, "reserve">;
    readonly modelLeases: Pick<HttpsModelLeaseIssuer, "modelOrigin" | "issue" | "revoke">;
    readonly playbook?: PlaybookRemoteTarget;
    readonly scriptedAckDrill?: boolean;
    readonly rehearsalCurrent?: () => Promise<boolean>;
}
export interface VercelPlaybookPolicy extends VercelCanaryPolicy {
    readonly playbook: PlaybookRemoteTarget;
}

type Vm = Awaited<ReturnType<typeof Sandbox.create>>;
type SandboxApi = Pick<typeof Sandbox, "create" | "get">;

const workerCommand = ["-u", USER, "--", "/usr/bin/env", "-i", "PATH=/usr/local/bin:/usr/bin:/bin",
    `HOME=${HOME}`, `CODEX_HOME=${CODEX_HOME}`, `TMPDIR=${SCRATCH}`, CODEX];


async function bootstrap(vm: Vm, sha: string, codexBinaryDigest: string, signal: AbortSignal,
    target: RemoteSandboxTarget = CANARY_TARGET, diagnostic = false) {
    const result = await vm.runCommand({ cmd: "python3", sudo: true, signal, args: ["-I", "-c",
        target.repository === PLAYBOOK_REMOTE_REPOSITORY ? PLAYBOOK_BOOTSTRAP : BOOTSTRAP,
        "/opt/pbos-source", ROOT, WORKTREE, HOME, CODEX_HOME, SCRATCH, USER, target.path,
        `https://github.com/${target.repository}`, sha, CODEX, codexBinaryDigest, target.before] });
    if (result.exitCode !== 0) throw new Error("Vercel Sandbox source, binary, or write boundary could not be verified." +
        (diagnostic ? await probeDiagnostic(result) : ""));
    if (target.repository === PLAYBOOK_REMOTE_REPOSITORY) {
        // Exercise the pinned CLI's actual Linux sandbox before acquiring a model lease.
        const probe = await vm.runCommand({ cmd: "runuser", sudo: true, cwd: WORKTREE, signal, timeoutMs: 6000,
            args: [...workerCommand, "sandbox", "--config", 'sandbox_mode="workspace-write"',
                ...DISPOSABLE_CODEX_SANDBOX_CONFIG, "--", "/usr/bin/test", "-w", target.path] });
        if (probe.exitCode !== 0) throw new Error("Playbook worker tool sandbox preflight failed before model lease issuance." +
            (diagnostic ? await probeDiagnostic(probe) : ""));
    }
}

// Command logs become unavailable after disposal. Keep only the pinned CLI's
// event categories and statuses; arguments, output and paths can be sensitive.
async function rehearsalToolOutcomes(command: Awaited<ReturnType<Vm["runCommand"]>>, signal: AbortSignal) {
    let stdout = "";
    try {
        for await (const entry of command.logs({ signal })) {
            if (entry.stream !== "stdout") continue;
            if (stdout.length + entry.data.length > 128 * 1024) return "unavailable";
            stdout += entry.data;
        }
        const events: string[] = [];
        for (const line of stdout.trim().split("\n")) {
            if (!line) continue;
            const event = JSON.parse(line);
            if (event?.type !== "item.completed") continue;
            const item = event.item;
            if (!["command_execution", "file_change"].includes(item?.type)) continue;
            const status = ["completed", "failed", "declined"].includes(item.status) ? item.status : "unknown";
            // Codex can exit zero after a failed shell call. Retain its nested exit status
            // and a fixed diagnostic category before Sandbox disposal makes the logs unavailable.
            let detail = "";
            if (item.type === "command_execution" && status === "failed") {
                if (Number.isInteger(item.exit_code) && item.exit_code >= 0 && item.exit_code <= 255) {
                    detail = "-exit-" + item.exit_code;
                }
                const output = typeof item.aggregated_output === "string" ? item.aggregated_output : "";
                if (/failed to find expected lines|apply_patch verification failed/i.test(output)) detail += "-patch-context";
                else if (/apply_patch accepts exactly one argument/i.test(output)) detail += "-patch-argument-count";
                else if (/invalid hunk/i.test(output)) detail += "-patch-hunk";
                else if (/invalid patch/i.test(output)) detail += "-patch-format";
                else if (/command not found|apply_patch: not found/i.test(output)) detail += "-command-missing";
                else if (/permission denied|operation not permitted|read-only file system/i.test(output)) detail += "-access-denied";
            }
            events.push((item.type === "file_change" ? "patch" : "command") + "-" + status + detail);
            if (events.length === 5) return events.join(",") + ",bounded";
        }
        return events.join(",") || "none-recorded";
    } catch { return "unavailable"; }
}

// Map only the collector's own fixed messages. Never publish paths, file bytes or arbitrary stderr.
async function rehearsalCollectorReason(command: Awaited<ReturnType<Vm["runCommand"]>>, signal: AbortSignal) {
    const reasons = new Map([
        ["source revision changed", "revision"], ["only the approved regular file may change", "change-set"],
        ["noncanonical file path", "path"], ["invalid output file", "file-type-or-size"],
        ["unexpected canary output", "content"],
    ]);
    let stderr = "";
    try {
        for await (const entry of command.logs({ signal })) {
            if (entry.stream !== "stderr") continue;
            if (entry.data.length + stderr.length > 512) return "unavailable";
            stderr += entry.data;
        }
        return reasons.get(stderr.trim()) ?? "unavailable";
    } catch { return "unavailable"; }
}

// The collector bytes are part of the signed isolation profile. After rejection, take a
// separate observation. Reduce Git output inside the VM so paths never enter the log.
async function recheckChangeSet(vm: Vm, path: string, signal: AbortSignal) {
    const script = String.raw`
import os, subprocess, sys
root, relative = sys.argv[1:]
status = subprocess.check_output(["git", "-c", "safe.directory="+root, "-C", root, "status",
    "--porcelain=v1", "-z", "--untracked-files=all", "--ignored"], env={**os.environ, "GIT_OPTIONAL_LOCKS": "0"})
expected = b" M " + os.fsencode(relative) + b"\0"
print("no-edit" if not status else "expected-change" if status == expected else "unexpected-changes")
`;
    try {
        const observed = await vm.runCommand({ cmd: "python3", sudo: true, signal, timeoutMs: 1500,
            args: ["-I", "-c", script, WORKTREE, path] });
        if (observed.exitCode !== 0) return "unavailable";
        const result = (await observed.stdout()).trim();
        return ["no-edit", "expected-change", "unexpected-changes"].includes(result) ? result : "unavailable";
    } catch { return "unavailable"; }
}

async function editAndCollect(vm: Vm, target: RemoteSandboxTarget, missionId: string, sourceSha: string,
    model: string, modelOrigin: string, playbook: boolean, time: () => number, signal: AbortSignal,
    options: Readonly<{ diagnostic?: boolean; rehearsal?: boolean; scriptedEdit?: boolean }> = {}) {
    const providerConfig = ["--config", 'model_provider="pbos_broker"', "--config", `model=${JSON.stringify(model)}`,
        "--config", 'model_providers.pbos_broker.name="PBOS scoped broker"',
        "--config", `model_providers.pbos_broker.base_url=${JSON.stringify(modelOrigin + "/v1")}`,
        "--config", 'model_providers.pbos_broker.wire_api="responses"',
        "--config", "model_providers.pbos_broker.requires_openai_auth=false",
        "--config", "model_providers.pbos_broker.supports_websockets=false", "--config", 'web_search="disabled"'];
    // The single Playbook worker needs no delegation. The pinned CLI otherwise
    // advertises multi_agent_v1, which the restricted Responses broker rejects.
    if (playbook) providerConfig.push("--config", "agents.enabled=false",
        // An empty broker 403 is retryable to Codex 0.171.0. A bounded worker
        // must surface the refusal to its controller on the first denied turn.
        "--config", "model_providers.pbos_broker.stream_max_retries=0",
        "--config", "model_providers.pbos_broker.request_max_retries=0");
    const collectArgs = ["-I", "-c", playbook ? PLAYBOOK_COLLECT : COLLECT, WORKTREE, target.path, sourceSha, target.after];
    let editCommand: Awaited<ReturnType<Vm["runCommand"]>> | undefined;
    const agent = new CodexCanonPhaseImplementationAgent({
        run: async (args) => {
            const result = await vm.runCommand({ cmd: "runuser", args: [...workerCommand, args[0], ...providerConfig, ...args.slice(1)], cwd: WORKTREE, sudo: true, timeoutMs: Math.max(1, time()), signal });
            if (result.exitCode !== 0) {
                const failure = "The Vercel Codex canary exited unsuccessfully.";
                if (options.rehearsal && !options.diagnostic) {
                    const bounded = AbortSignal.any([signal, AbortSignal.timeout(2500)]);
                    const [tools, edit] = await Promise.all([
                        rehearsalToolOutcomes(result, bounded),
                        vm.runCommand({ cmd: "python3", sudo: true, args: collectArgs, signal: bounded, timeoutMs: 2000 })
                            .then(check => check.exitCode === 0 ? "exact" : "unverified").catch(() => "unverified")
                    ]);
                    const id = /^cmd_[a-zA-Z0-9]{1,64}$/.test(result.cmdId) ? result.cmdId : "unavailable";
                    throw Error(failure + ` exit=${result.exitCode} command=${id} tools=${tools} finalEdit=${edit}`);
                }
                throw Error(failure + (options.diagnostic ? await probeDiagnostic(result) : ""));
            }
            editCommand = result;
            return { stdout: "", stderr: "" };
        },
    });
    await agent.execute({ missionId: missionId, title: `Update ${target.path} under an exact signed worker scope`,
        rationale: `Replace the file contents with exactly ${JSON.stringify(target.after)}. Do not change other files.`,
        repository: target.repository, revision: sourceSha, workingDirectory: WORKTREE, manifestPath: "",
        disposableCore: { allowedPaths: [target.path], home: HOME, codexHome: CODEX_HOME, temporaryDirectory: SCRATCH,
            ...(options.scriptedEdit ? { rehearsalEdit: { before: target.before, after: target.after } } : {}) }, signal });
    signal.throwIfAborted();
    const collected = await vm.runCommand({ cmd: "python3", sudo: true, signal, args: collectArgs });
    if (collected.exitCode !== 0) {
        const failure = "The independent sandbox collector rejected the canary result.";
        if (!options.rehearsal) throw new Error(failure);
        const bounded = AbortSignal.any([signal, AbortSignal.timeout(2500)]);
        const [reason, tools] = await Promise.all([
            rehearsalCollectorReason(collected, bounded),
            editCommand ? rehearsalToolOutcomes(editCommand, bounded) : "unavailable",
        ]);
        const recheck = reason === "change-set" ? " recheck=" + await recheckChangeSet(vm, target.path, bounded) : "";
        throw new Error(failure + ` exit=${collected.exitCode} check=${reason}${recheck} tools=${tools}`);
    }
    const contentBase64 = (await collected.stdout()).trim();
    if (contentBase64 !== Buffer.from(target.after).toString("base64") || time() <= 0) {
        throw new Error("The canary result was unexpected or arrived after the deadline.");
    }
    return contentBase64;
}

export interface VercelCanaryReadinessInput extends VercelControlIdentity {
    readonly sourceSha: string;
    readonly image: string;
    readonly codexBinaryDigest: string;
    readonly target?: RemoteSandboxTarget;
}

function isCanaryImage(image: string) { return /^[a-z0-9][a-z0-9./_-]*@sha256:[a-f0-9]{64}$/.test(image); }

function matchesSandboxImage(reported: string | undefined | null, requested: string): boolean {
    if (reported === requested) return true;
    // Vercel can report a VCR image as team/project/repository@digest.
    const relative = /^vcr\.vercel\.com\/([a-z0-9_-]+\/[a-z0-9_-]+\/[a-z0-9._-]+@sha256:[0-9a-f]{64})$/.exec(requested);
    return relative !== null && reported === relative[1];
}

export class SandboxCreateError extends Error {
    // The SDK treats AbortError as final, including for transient HTTP responses.
    override readonly name = "AbortError";

    constructor(message: string, readonly status?: number) {
        super(message);
    }
}

function createWasRejected(error: unknown): boolean {
    return error instanceof SandboxCreateError && error.status !== undefined &&
        [400, 401, 403, 404, 422, 429].includes(error.status);
}

// Retain provider identifiers for support without logging response text or request headers.
async function bootCreateDiagnostic(response: Response, token: string) {
    const identifier = (value: unknown) => typeof value === "string" &&
        /^[A-Za-z0-9][A-Za-z0-9_.:~-]{0,127}$/.test(value) && !value.includes(token) ? value : "unavailable";
    const reader = response.body?.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    let code: unknown;
    let bodyId: unknown;
    try {
        while (reader && size <= 8192) {
            const part = await reader.read();
            if (part.done) {
                const data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
                code = data?.error?.code;
                bodyId = data?.error?.requestId ?? data?.requestId;
                break;
            }
            size += part.value.length;
            if (size <= 8192) chunks.push(part.value);
        }
    } catch { /* Status and header IDs remain available for non-JSON responses. */ }
    finally { await reader?.cancel().catch(() => undefined); }
    const vercelId = response.headers.get("x-vercel-id");
    const requestId = response.headers.get("x-request-id") ?? bodyId ?? vercelId;
    return `code=${identifier(code)} requestId=${identifier(requestId)} vercelId=${identifier(vercelId)}`;
}

function singleSandboxCreate(bootToken?: string, request: typeof fetch = fetch): typeof fetch {
    let sent = false;
    return async (input, options) => {
        const url = new URL(input instanceof Request ? input.url : input);
        const method = options?.method ?? (input instanceof Request ? input.method : "GET");
        if (method !== "POST" || !/^\/v[234]\/sandboxes$/.test(url.pathname)) {
            return request(input, options);
        }
        if (sent) throw new SandboxCreateError("A second Sandbox create request was blocked.");
        sent = true;
        const response = await request(input, { ...options, redirect: "error" }).catch((error: unknown) => {
            if (error instanceof DOMException && error.name === "AbortError" && /^A1_SANDBOX_[A-Z0-9_]+$/.test(error.message)) throw error;
            throw new SandboxCreateError("Sandbox create transport failed. Inspect the existing inventory before any further action.");
        });
        if (!response.ok) {
            if (bootToken) {
                const details = await bootCreateDiagnostic(response, bootToken);
                throw new SandboxCreateError(`Sandbox create returned HTTP ${response.status}. ${details}`, response.status);
            }
            await response.body?.cancel().catch(() => undefined);
            throw new SandboxCreateError(`Sandbox create returned HTTP ${response.status}.`, response.status);
        }
        return response;
    };
}

type ImageIdentity = VercelControlIdentity & { readonly image: string };
function createSandbox(api: SandboxApi, input: ImageIdentity, name: string, timeout: number, signal: AbortSignal,
    bootDiagnostics = false, request?: typeof fetch) {
    const { image, token, teamId, projectId } = input;
    return api.create({ image, token, teamId, projectId, name,
        // Source is already sealed into the reviewed immutable image. Do not ask
        // Vercel to clone through deny-all network policy at startup.
        timeout, persistent: false, ports: [], resources: { vcpus: 1 }, networkPolicy: "deny-all", signal, fetch: singleSandboxCreate(bootDiagnostics ? token : undefined, request) });
}

/** Explicit non-dispatch probe. No journal entry, model credential or Codex process is created. */
export async function probeVercelCanary(input: VercelCanaryReadinessInput, signal: AbortSignal, api: SandboxApi = Sandbox) {
    if (!input.token || /\s/.test(input.token) || !/^team_[A-Za-z0-9]+$/.test(input.teamId) ||
        !/^prj_[A-Za-z0-9]+$/.test(input.projectId) || !isCanaryImage(input.image) ||
        !evidenceGitSha(input.sourceSha) || !evidenceSha256(input.codexBinaryDigest)) {
        throw new Error("Dedicated Vercel controller identity, source and image pins are required.");
    }
    await withReadinessSandbox(input, signal, api, false, async vm => {
        await bootstrap(vm, input.sourceSha, input.codexBinaryDigest, signal, input.target);
        const check = await vm.runCommand({ cmd: "curl", args: ["-sS", "--max-time", "4", "--fail", "https://example.com/"],
            timeoutMs: 6000, signal });
        // DNS, connection or timeout failure is expected. A missing binary or HTTP response is not evidence.
        if (![6, 7, 28].includes(check.exitCode)) throw new Error("Readiness sandbox did not confirm blocked outbound traffic.");
    });
    return { status: "READY_WITHOUT_MODEL", sourceSha: input.sourceSha } as const;
}

function requireSandboxName(vm: Pick<Vm, "name">, requested: string) {
    if (vm.name !== requested) throw new Error(`Sandbox identity mismatch. Reconcile requested sandbox=${requested}`);
}

async function findDisposableSession(api: SandboxApi, input: ImageIdentity, name: string, signal: AbortSignal, request?: typeof fetch) {
    const { token, teamId, projectId } = input;
    const vm = await api.get({ name, token, teamId, projectId, resume: false, signal, ...(request && {fetch:request}) });
    requireSandboxName(vm, name);
    if (vm.persistent !== false || !matchesSandboxImage(vm.image, input.image) || vm.currentSnapshotId !== undefined)
        throw new Error("Recovered Sandbox does not match the requested disposable image.");
    const sessionId = vm.currentSession().sessionId;
    if (typeof sessionId !== "string" || !sessionId.trim()) throw new Error("Missing recovered Sandbox session.");
    return { vm, sessionId };
}

async function confirmSandboxStop(api: SandboxApi, input: ImageIdentity, name: string, sessionId: string) {
    const { token, teamId, projectId } = input;
    const signal = AbortSignal.timeout(5000);
    const observed = await api.get({ name, token, teamId, projectId, resume: false, signal });
    if (observed.name !== name || observed.persistent !== false || !matchesSandboxImage(observed.image, input.image) ||
        observed.currentSnapshotId !== undefined) return false;

    const matches = (id: string, status: string, requested: number | undefined, stopped: number | undefined,
        snapshotted: boolean) => id === sessionId && status === "stopped" && !snapshotted &&
        requested !== undefined && stopped !== undefined && Number.isSafeInteger(requested) && Number.isSafeInteger(stopped) &&
        requested > 0 && stopped >= requested;
    let session: ReturnType<Vm["currentSession"]>;
    try {
        session = observed.currentSession();
    } catch {
        // A stopped disposable guest can have a history entry and no active session.
        const history = await observed.listSessions({ limit: 2, signal });
        if (history.sessions.length !== 1 || history.pagination.next !== null) return false;
        const entry = history.sessions[0];
        return matches(entry.id, entry.status, entry.requestedStopAt, entry.stoppedAt, entry.snapshottedAt !== undefined);
    }
    return matches(session.sessionId, session.status, session.requestedStopAt?.getTime(),
        session.stoppedAt?.getTime(), session.snapshottedAt !== undefined);
}

async function verifySessionStopped(stopped: Awaited<ReturnType<Vm["stop"]>> | undefined, sessionId: string | undefined,
    failure: string, confirmByRead: (sessionId: string) => Promise<boolean>, requireReadback = false) {
    if (!sessionId || (stopped && (stopped.id !== sessionId || stopped.snapshot))) {
        throw new Error(`${failure} reason=stop-identity-or-snapshot`);
    }
    if (stopped?.status === "stopped" && !requireReadback) return;
    if (stopped && stopped.status !== "stopping" && stopped.status !== "stopped") throw new Error(`${failure} reason=stop-state`);
    const confirmed = await confirmByRead(sessionId).catch(() => {
        throw new Error(`${failure} reason=readback-unavailable`);
    });
    if (!confirmed) throw new Error(`${failure} reason=readback-mismatch`);
}

async function stopReadinessSandbox(vm: Pick<Vm, "stop">, api: SandboxApi, input: ImageIdentity, name: string,
    sessionId: string | undefined, requireReadback = false) {
    const stopped = await vm.stop({ signal: AbortSignal.timeout(15_000) }).catch(() => undefined);
    await verifySessionStopped(stopped, sessionId, `Readiness sandbox teardown was not confirmed. sandbox=${name}`,
        id => confirmSandboxStop(api, input, name, id), requireReadback);
}

async function withReadinessSandbox(input: ImageIdentity, signal: AbortSignal, api: SandboxApi,
    bootDiagnostics: boolean, check: (vm: Vm) => Promise<void>,
    options: { timeout?: number; requireStopReadback?: boolean } = {}) {
    signal.throwIfAborted();
    const sandboxName = `pbos-readiness-${randomUUID()}`;
    const vm = await createSandbox(api, input, sandboxName, options.timeout ?? 60_000, signal, bootDiagnostics).catch(async error => {
        if (!bootDiagnostics) throw error;
        const reason = error instanceof SandboxCreateError ? error.message : "Sandbox create outcome unknown.";
        const failure = `${reason} sandbox=${sandboxName}`;
        if (!options.requireStopReadback || createWasRejected(error)) throw new Error(failure);

        // The provider may have committed the create. Find the one requested
        // sandbox without resuming it. A recovered session is only for teardown.
        let recoveredSessionId: string;
        try {
            const recovered = await findDisposableSession(api, input, sandboxName, AbortSignal.timeout(5000));
            recoveredSessionId = recovered.sessionId;
            await stopReadinessSandbox(recovered.vm, api, input, sandboxName, recoveredSessionId, true);
        } catch {
            throw new Error(`${failure} teardown=unconfirmed`);
        }
        throw new Error(`${failure} session=${recoveredSessionId} teardown=stopped`);
    });
    requireSandboxName(vm, sandboxName);
    let sessionId: string | undefined;
    let failure: Error | undefined;
    try {
        sessionId = vm.currentSession().sessionId;
        if (!sessionId || vm.persistent !== false || !matchesSandboxImage(vm.image, input.image) || vm.status !== "running") {
            throw new Error("Readiness sandbox returned an unexpected image or persistence state.");
        }
        await check(vm);
    } catch (error) {
        failure = error instanceof Error ? error : new Error("Worker probe failed");
    } finally {
        try {
            await stopReadinessSandbox(vm, api, input, sandboxName, sessionId, options.requireStopReadback);
        } catch (cleanup) {
            if (!failure) throw cleanup;
            const detail = cleanup instanceof Error ? cleanup.message : "teardown unconfirmed";
            throw new Error(`${failure.message}; ${detail} session=${sessionId ?? "unknown"}`);
        }
    }
    if (failure) throw new Error(`${failure.message} sandbox=${sandboxName} session=${sessionId ?? "unknown"} teardown=stopped`);
    return { sandboxName, sessionId, image: input.image, teardown: "stopped" } as const;
}

// Only the isolated fixture uses this diagnostic. Never emit request bodies, environment or prompts.
async function probeDiagnostic(result: { exitCode: number; stderr(): Promise<string> }) {
    const lines = (await result.stderr()).split("\n");
    const known = lines.find(line => /^(bwrap: |sudo: |unshare: |unexpected |insecure Codex )/.test(line));
    return ` exit=${result.exitCode}` + (known ? " " + known.replace(/[^a-zA-Z0-9 .:/'()_-]/g, "?").slice(0, 300) : "");
}

export const rehearsalWorker = {
    image: "vcr.vercel.com/pbos-genesis/the-playbook/pbos-mb03-playbook-worker@sha256:d3e2be0f9ca1b27e5fc839bef3f42fdafed1a04a4c227b600faf5110cae87b52",
    teamId: "team_uEIqx3HHy04a9D2ePf3NwRdl", projectId: "prj_1zGe3VEqWFxaBgxRfKYPI9hafyg9",
    source: "b2c2259d67f30ca068f32cd1889542991f294e42",
    binary: "b76a027d6b210f9a8da7aaf321dd235c700f0ef7a794d4a5314b9af6c134f0f0",
    beforeSha256: "7a4316190afbdb6b3a6113c1962e6c31f688bd0498a64e006415acde8ab78d9f"
} as const;

/** A fresh, network-denied guest. The loopback server supplies a tool call and cannot write the worker's target. */
export async function probeWorkerEdit(token: string, before: string, fixture: string, signal: AbortSignal, api: SandboxApi = Sandbox) {
    if (!token || /\s/.test(token) || evidenceDigest(before) !== rehearsalWorker.beforeSha256) {
        throw new Error("Disposable credential or pinned input missing");
    }
    const target = { repository: PLAYBOOK_REMOTE_REPOSITORY, path: "docs/pbos-missions/MB03-MISSION-001.md",
        before, after: "# Disposable MB-03 worker edit verified\n" };
    const receipt = await withReadinessSandbox({ ...rehearsalWorker, token }, signal, api, true, async vm => {
        await bootstrap(vm, rehearsalWorker.source, rehearsalWorker.binary, signal, target, true);
        await vm.runCommand({ cmd: "runuser", sudo: true, detached: true, signal,
            args: ["-u", "nobody", "--", "/usr/bin/python3", "-I", "-c", fixture, target.path, Buffer.from(target.after).toString("base64"),
                Buffer.from(before).toString("base64")] });
        const ready = await vm.runCommand({ cmd: "python3", args: ["-I", "-c",
            "import socket,time\nfor _ in range(50):\n try:\n  socket.create_connection(('127.0.0.1',18883),.2).close(); break\n except OSError: time.sleep(.1)\nelse: raise SystemExit(1)"], signal });
        if (ready.exitCode !== 0) throw new Error("Loopback fixture did not start");
        const time = () => (vm.expiresAt?.getTime() ?? 0) - Date.now();
        await editAndCollect(vm, target, "MB03-MISSION-001", rehearsalWorker.source, "gpt-4.1-mini",
            "http://127.0.0.1:18883", true, time, signal, { diagnostic: true, rehearsal: true, scriptedEdit: true });
        const proof = await vm.runCommand({ cmd: "cat", args: ["/tmp/mb03-tool-receipt"], signal });
        if (proof.exitCode !== 0 || (await proof.stdout()) !== "call_mb03_fixture") {
            throw new Error("Missing completed Codex fixture tool turn");
        }
    }, { timeout: 180_000, requireStopReadback: true });
    return { ...receipt, source: rehearsalWorker.source, codex: rehearsalWorker.binary, path: target.path,
        teardownEvidence: "session-readback", outputSha256: evidenceDigest(target.after), upstream: "synthetic-loopback", verifiedChangedFiles: 1 };
}

export async function probeVercelWorkerBoot(input: ImageIdentity, signal: AbortSignal, api: SandboxApi = Sandbox) {
    const receipt = await withReadinessSandbox(input, signal, api, true, async vm => {
        const result = await vm.runCommand({ cmd: "/bin/true", args: [], timeoutMs: 5000, signal })
            .catch(() => { throw new Error("Worker boot command failed to complete."); });
        if (result.exitCode !== 0) throw new Error("Worker boot command returned nonzero.");
    });
    return { ...receipt, command: "/bin/true", exitCode: 0 };
}

interface Attempt {
    bindingDigest: string;
    sandbox?: Vm;
    create?: Promise<Vm>;
    model?: Promise<ScopedModelLease>;
    executing: boolean;
    ready: boolean;
    disposed: boolean;
    disposal?: Promise<SignedRemoteEvidence<RemoteDisposal> | undefined>;
}

export function vercelIsolationProfile(policy: Pick<VercelCanaryPolicy,
    "image" | "codexBinaryDigest" | "model" | "teamId" | "projectId" | "sourceSha" | "playbook">, broker: string) {
    return evidenceDigest(evidenceJson({
        implementation: policy.playbook ? "pbos-vercel-playbook-v1" : "pbos-vercel-canary-v1", image: policy.image, codex: policy.codexBinaryDigest, model: policy.model,
        teamId: policy.teamId, projectId: policy.projectId, broker: broker, bootstrap: evidenceDigest(policy.playbook ? PLAYBOOK_BOOTSTRAP : BOOTSTRAP),
        collector: evidenceDigest(policy.playbook ? PLAYBOOK_COLLECT : COLLECT), egress: "broker-responses-post-only", persistent: false,
        ...(policy.playbook ? { repository: PLAYBOOK_REMOTE_REPOSITORY, mission: policy.playbook.missionId,
            sourceSha: policy.sourceSha, target: assertPlaybookRemoteTarget(policy.playbook) } : {}),
    }));
}

export class VercelCanaryProvider implements TrustedRemoteWorkerProvider {
    readonly mode = "isolated-remote" as const;
    readonly isolationProfile: string;
    private readonly attempts = new Map<string, Attempt>();

    constructor(private readonly policy: VercelCanaryPolicy, private readonly sandbox: SandboxApi = Sandbox) {
        if (!evidenceGitSha(policy.sourceSha) || !evidenceSha256(policy.codexBinaryDigest) ||
            !isCanaryImage(policy.image) ||
            !/^team_[A-Za-z0-9]+$/.test(policy.teamId) || !/^prj_[A-Za-z0-9]+$/.test(policy.projectId) ||
            !/^[A-Za-z0-9._-]+$/.test(policy.workerId) || !/^[a-zA-Z0-9][a-zA-Z0-9.-]+$/.test(policy.model) ||
            !/^[A-Za-z0-9._-]+$/.test(policy.providerId) || policy.signer.type !== "private" || policy.signer.asymmetricKeyType !== "ed25519") {
            throw new Error("Reviewed Vercel Sandbox controller policy is required.");
        }
        if (policy.playbook) {
            assertPlaybookRemoteTarget(policy.playbook);
            if (!/^vcr\.vercel\.com\/pbos-genesis\/the-playbook\/pbos-mb03-playbook-worker@sha256:[a-f0-9]{64}$/.test(policy.image)) {
                throw new Error("Playbook remote work requires its own immutable sandbox image namespace.");
            }
        }
        this.isolationProfile = vercelIsolationProfile(policy, policy.modelLeases.modelOrigin);
    }

    private target(): RemoteSandboxTarget {
        const target = this.policy.playbook;
        return target ? { repository: PLAYBOOK_REMOTE_REPOSITORY,
            path: assertPlaybookRemoteTarget(target).path, before: target.before, after: target.after } : CANARY_TARGET;
    }

    private async checkRehearsal(signal: AbortSignal) {
        if (this.policy.rehearsalCurrent && !await this.policy.rehearsalCurrent())
            throw Error("Rehearsal authority lost.");
        signal.throwIfAborted();
    }

    private async credentials() {
        const identity = await this.policy.credentials();
        if (identity.teamId !== this.policy.teamId || identity.projectId !== this.policy.projectId ||
            !identity.token || /\s/.test(identity.token)) throw new Error("Dedicated Vercel controller identity is unavailable.");
        return { teamId: identity.teamId, projectId: identity.projectId, token: identity.token };
    }

    private bind(binding: RemoteWorkerBinding): string {
        const { mission } = binding;
        const expected = this.policy.playbook
            ? createRemotePlaybookMission(this.policy.sourceSha, this.policy.workerId, mission.stateNamespace, mission.attemptId, this.policy.playbook)
            : createRemoteCanaryMission(this.policy.sourceSha, this.policy.workerId, mission.stateNamespace, mission.attemptId);
        if (binding.authorityId !== this.policy.authorityId || !evidenceSha256(binding.approvalDigest) ||
            !/^[a-f0-9-]{36}$/.test(binding.fence) || evidenceJson(mission) !== evidenceJson(expected)) {
            throw new Error("Vercel provider accepts only the approved disposable canary binding.");
        }
        return evidenceDigest(evidenceJson(binding));
    }

    private signed<T>(domain: string, payload: T) {
        return { payload, signature: sign(null, evidenceSignatureInput(domain, payload), this.policy.signer).toString("hex") };
    }

    private bootstrap(vm: Vm, sha: string, signal: AbortSignal) {
        return bootstrap(vm, sha, this.policy.codexBinaryDigest, signal, this.target());
    }

    async probe(signal: AbortSignal) {
        return probeVercelCanary({ ...await this.credentials(), sourceSha: this.policy.sourceSha,
            image: this.policy.image, codexBinaryDigest: this.policy.codexBinaryDigest, target: this.target() }, signal, this.sandbox);
    }

    async provision(binding: RemoteWorkerBinding, signal: AbortSignal) {
        const bindingDigest = this.bind(binding);
        const deadline = Date.parse(binding.deadline);
        if (!(deadline - Date.now() >= 1000 && deadline - Date.now() <= MAX_REMOTE_TTL_MS) || this.attempts.has(binding.fence)) {
            throw new Error("Vercel provision refused an invalid or repeated lease.");
        }
        const attempt: Attempt = { bindingDigest, disposed: false, executing: false, ready: false };
        this.attempts.set(binding.fence, attempt);
        const identity = await this.credentials();
        signal.throwIfAborted();
        if (attempt.disposed) throw new Error("Vercel sandbox disposed before dispatch reservation.");
        await this.policy.dispatch.reserve(binding, signal);
        signal.throwIfAborted();
        if (this.policy.rehearsalCurrent) await this.checkRehearsal(signal);
        // The SDK measures timeout from provider start, after the create request.
        // Leave the broker's existing margin for that transit, then check actual expiry.
        const timeout = deadline - Date.now() - MODEL_LEASE_DEADLINE_MARGIN_MS;
        if (attempt.disposed || timeout < 1000) throw new Error("Vercel sandbox deadline elapsed before creation.");
        const name = `pbos-${this.policy.playbook ? "playbook" : "canary"}-${binding.fence}`;
        attempt.create = createSandbox(this.sandbox, { ...identity, image: this.policy.image }, name, timeout, signal, false,
            this.policy.rehearsalCurrent && a1SandboxTransport(this.policy.rehearsalCurrent));
        const vm = await attempt.create;
        requireSandboxName(vm, name);
        signal.throwIfAborted();
        if (attempt.disposed) throw new Error("Vercel sandbox disposed before bootstrap.");
        attempt.sandbox = vm;
        const expiresAt = vm.expiresAt?.getTime() ?? NaN;
        // Report only controller-defined conditions. Provider metadata can contain private values.
        const findings: string[] = [];
        if (vm.persistent !== false) findings.push("PERSISTENCE");
        if (!matchesSandboxImage(vm.image, this.policy.image)) findings.push("IMAGE");
        if (vm.status !== "running") findings.push("SESSION_STATUS");
        if (!Number.isFinite(expiresAt)) findings.push("EXPIRY_UNAVAILABLE");
        else if (expiresAt <= Date.now()) findings.push("EXPIRED");
        else if (expiresAt > deadline) findings.push("EXPIRY_AFTER_DEADLINE");
        if (findings.length) throw new Error("Sandbox provisioning rejected: " + findings.join(","));
        if (this.policy.rehearsalCurrent) await this.checkRehearsal(signal);
        await this.bootstrap(vm, binding.mission.sourceSha, signal);
        signal.throwIfAborted();
        if (this.policy.rehearsalCurrent) await this.checkRehearsal(signal);
        if (attempt.disposed) throw new Error("Vercel sandbox disposed before credential issuance.");
        // The broker's scope is the original signed binding. Its lease will not outlive the sandbox.
        attempt.model = this.policy.modelLeases.issue(binding, signal);
        const model = await attempt.model;
        if (Date.parse(model.expiresAt) > expiresAt) {
            throw new Error("The scoped model credential outlives the Vercel session.");
        }
        signal.throwIfAborted();
        if (this.policy.rehearsalCurrent) await this.checkRehearsal(signal);
        if (attempt.disposed) throw new Error("Vercel sandbox disposed before network policy update.");
        const modelHost = new URL(this.policy.modelLeases.modelOrigin).hostname;
        await vm.updateNetworkPolicy({ allow: { [modelHost]: [
            { match: { path: { exact: "/v1/responses" }, method: ["POST"] },
                transform: [{ headers: { Authorization: `Bearer ${model.token}` } }] },
            { response: { statusCode: 403 } },
        ] } }, { signal });
        signal.throwIfAborted();
        if (attempt.disposed) throw new Error("Vercel sandbox was disposed during provisioning.");
        attempt.ready = true;
        return this.signed<RemoteProvision>(REMOTE_PROVISION_DOMAIN, {
            providerId: this.policy.providerId, bindingDigest, sandboxId: vm.currentSession().sessionId,
            isolationProfile: this.isolationProfile, issuedAt: new Date().toISOString(), expiresAt: new Date(expiresAt).toISOString(),
            credentialExpiresAt: model.expiresAt,
        });
    }

    async execute(binding: RemoteWorkerBinding, _work: Readonly<{ title: string; rationale: string }>, signal: AbortSignal) {
        const bindingDigest = this.bind(binding);
        const attempt = this.attempts.get(binding.fence);
        if (!attempt?.ready || !attempt.sandbox || !attempt.model || attempt.bindingDigest !== bindingDigest || attempt.disposed || attempt.executing) {
            throw new Error("No authorized Vercel Sandbox dispatch is active.");
        }
        const vm = attempt.sandbox;
        const lease = await attempt.model;
        signal.throwIfAborted();
        if (this.policy.rehearsalCurrent) await this.checkRehearsal(signal);
        if (attempt.executing || attempt.disposed) throw new Error("Vercel Sandbox dispatch is already used.");
        attempt.executing = true;
        const time = () => Math.min(Date.parse(binding.deadline), Date.parse(lease.expiresAt), vm.expiresAt?.getTime() ?? 0) - Date.now();
        if (time() < 1000) throw new Error("Vercel Sandbox execution credential is expired.");
        const target = this.target();
        const rehearsal = binding.mission.environment === "DISPOSABLE" && isPlaybookRehearsalScope(binding.mission);
        const contentBase64 = await editAndCollect(vm, target, binding.mission.missionId, binding.mission.sourceSha,
            this.policy.model, this.policy.modelLeases.modelOrigin, !!this.policy.playbook, time, signal,
            { rehearsal, scriptedEdit: rehearsal && this.policy.scriptedAckDrill === true });
        const receipt = this.signed<RemoteReturn>(REMOTE_RETURN_DOMAIN, {
            providerId: this.policy.providerId, bindingDigest, sandboxId: vm.currentSession().sessionId,
            completedAt: new Date().toISOString(), status: "SUCCEEDED",
            outputsDigest: evidenceDigest(evidenceJson([{ path: target.path, digest: evidenceDigest(target.after) }])),
        });
        return { receipt, files: [{ path: target.path, contentBase64 }] };
    }

    async dispose(binding: RemoteWorkerBinding) {
        const bindingDigest = this.bind(binding);
        const attempt = this.attempts.get(binding.fence);
        if (!attempt || attempt.bindingDigest !== bindingDigest) return undefined;
        attempt.disposed = true;
        return attempt.disposal ??= (async () => {
            const signal = AbortSignal.timeout(15_000);
            const stop = async () => {
                if (!attempt.create) return undefined;
                const name = `pbos-${this.policy.playbook ? "playbook" : "canary"}-${binding.fence}`;
                const { vm, sessionId: sandboxId } = await attempt.create.then(created => {
                    requireSandboxName(created, name);
                    return { vm: created, sessionId: created.currentSession().sessionId };
                }, async error => {
                    const recovered = await findDisposableSession(this.sandbox,
                        { ...await this.credentials(), image: this.policy.image }, name, signal,
                        this.policy.rehearsalCurrent && a1SandboxTransport(this.policy.rehearsalCurrent));
                    if (createWasRejected(error))
                        throw new Error("Sandbox lookup conflicts with rejected creation. Reconcile before cleanup.");
                    return recovered;
                });
                let stopError: unknown;
                const stopped = await vm.stop({ signal }).catch(error => {
                    stopError = error;
                    return undefined;
                });
                await verifySessionStopped(stopped, sandboxId,
                    "Vercel did not confirm disposal of the non-persistent session.",
                    async id => confirmSandboxStop(this.sandbox,
                        { ...await this.credentials(), image: this.policy.image }, name, id), Boolean(this.policy.rehearsalCurrent))
                    .catch(error => { throw stopError ?? error; });
                return sandboxId;
            };
            const revoke = async () => {
                if (!attempt.model) return;
                // The broker must tombstone the fence even if the issuance request was interrupted.
                await this.policy.modelLeases.revoke(binding, signal);
            };
            const [shutdown, revocation] = await Promise.allSettled([stop(), revoke()]);
            if (shutdown.status === "rejected" && revocation.status === "rejected")
                throw new Error("Sandbox shutdown and model lease revocation both failed.");
            if (shutdown.status === "rejected") throw shutdown.reason;
            if (revocation.status === "rejected") throw revocation.reason;
            const sandboxId = shutdown.value;
            if (!sandboxId) return undefined;
            return this.signed<RemoteDisposal>(REMOTE_DISPOSAL_DOMAIN, { providerId: this.policy.providerId, bindingDigest, sandboxId,
                disposedAt: new Date().toISOString(), status: "STOPPED_AND_REVOKED" });
        })();
    }
}

/** Explicit Playbook provider; never silently broaden the existing Core canary policy. */
export class VercelPlaybookProvider extends VercelCanaryProvider {
    constructor(policy: VercelPlaybookPolicy, sandbox?: SandboxApi) { super(policy, sandbox); }
}

/** Controller entry. The existing runner consumes the legitimate operator approval before acquiring a remote lease. */
export function runVercelCanary(state: GenesisStateRepository, identities: OperatorIdentityService, mission: Mb03Mission,
    approval: VerifiableApproval, request: ProductionMissionRequest, context: DisposableCodexContext,
    policy: VercelCanaryPolicy, trust: RemoteWorkerTrust) {
    if (policy.playbook) throw new Error("The Core canary entry cannot dispatch a Playbook mission.");
    const provider = new VercelCanaryProvider(policy);
    if (trust.authorityId !== policy.authorityId || trust.providerId !== policy.providerId ||
        trust.isolationProfile !== provider.isolationProfile || trust.allowFixture ||
        remoteKeyFingerprint(policy.signer) !== remoteKeyFingerprint(trust.publicKey)) {
        throw new Error("Independent trust pins do not match the reviewed canary provider.");
    }
    return runTrustedRemoteMission(state, identities, mission, approval, request, context, provider, trust);
}
