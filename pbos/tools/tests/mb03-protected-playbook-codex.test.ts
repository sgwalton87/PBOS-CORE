import { createHash, generateKeyPairSync } from "node:crypto";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { GenesisStateRepository } from "../../genesis-state";
import { rehearsalWorker } from "../../master-builder/vercel-remote-provider";
import { ProductionRuntimeService } from "../../production-runtime/production-runtime-service";
import type { MissionQueueItem } from "../../production-runtime/contracts";
import { allowsManagedSecretAlias, assertRehearsalQueueAdmission, googleRuntimeIdentity, pinRehearsalStateSeed,
    protectedMb03FileBoundaryCode, readProtectedMb03File, runProtectedMb03PlaybookCodex, requireProtectedMb03Environment } from "../mb03-protected-playbook-codex";

const SHA = "a".repeat(64);
const controllerProcessTimeoutMs = 30_000;
// Allow the child to exit and the fixture to validate stderr and remove its temporary directory.
const controllerFixtureTimeoutMs = controllerProcessTimeoutMs + 5_000;

function fixture(): NodeJS.ProcessEnv {
    return {
        CLOUD_RUN_JOB: "pbos-mb03-playbook-codex",
        PBOS_MISSION_EXECUTION_APPROVED: "true",
        PBOS_DATABASE_URL: "postgresql://pbos_worker:fixture-password@ep-staging.neon.tech/pbos_runner",
        PBOS_EXPECTED_NEON_HOST: "ep-staging.neon.tech",
        PBOS_EXPECTED_NEON_ROLE: "pbos_worker",
        PBOS_DISPOSABLE_STATE_FILE: "/var/lib/pbos-missions/disposable.json",
        PBOS_STATE_NAMESPACE: "mb03-private-staging",
        PBOS_DISPOSABLE_AUTHORITY_ID: "01234567-89ab-4def-8abc-0123456789ab",
        PBOS_OBSERVATION_HOME: "/var/lib/pbos-observation",
        PBOS_OBSERVATION_KEY_FILE: "/var/run/secrets/canonical-seal.key",
        PBOS_EXPECTED_STATE_SET_SHA256: SHA,
        PBOS_PPS_DIRECTORY: "/var/run/pbos-canon",
        PBOS_PPS_MANIFEST_SHA256: SHA,
        PBOS_MISSION_INPUT_FILE: "/var/run/pbos-missions/approved.json",
        PBOS_APPROVAL_PUBLIC_KEY_FILE: "/var/run/pbos-operator/public.pem",
        PBOS_APPROVAL_PUBLIC_KEY_SHA256: SHA,
        PBOS_PROVIDER_SIGNING_KEY_FILE: "/var/run/pbos-provider/private.pem",
        PBOS_PROVIDER_PUBLIC_KEY_FILE: "/var/run/pbos-provider/public.pem",
        PBOS_PROVIDER_PUBLIC_KEY_SHA256: "b".repeat(64),
        PBOS_PROVIDER_AUTHORITY_ID: "approved-authority",
        PBOS_PROVIDER_ID: "vercel-playbook",
        PBOS_PLAYBOOK_SOURCE_SHA: "c".repeat(40),
        PBOS_PLAYBOOK_IMAGE: "vcr.vercel.com/pbos-genesis/the-playbook/pbos-mb03-playbook-worker@sha256:" + SHA,
        PBOS_CODEX_BINARY_SHA256: SHA,
        PBOS_WORKER_ID: "worker-001",
        PBOS_WORKER_MODEL: "reviewed-model",
        PBOS_VERCEL_SANDBOX_TOKEN: "synthetic-fixture-token",
        PBOS_VERCEL_SANDBOX_TEAM_ID: "team_Fixture",
        PBOS_VERCEL_SANDBOX_PROJECT_ID: "prj_Fixture",
        PBOS_MODEL_ORIGIN: "https://model.example.invalid",
        PBOS_MODEL_ADMIN_ORIGIN: "https://model-control.example.invalid",
        PBOS_MODEL_ADMIN_CREDENTIAL: "synthetic-control-secret",
        PBOS_DISPATCH_JOURNAL_BUCKET: "pbos-genesis-staging-mb03-dispatch-journal",
        PBOS_EVIDENCE_DIRECTORY: "/var/lib/pbos-evidence",
        PBOS_CHECKPOINT_KEY_BASE64: Buffer.alloc(32, 1).toString("base64"),
        PBOS_EXPECTED_RUNTIME_SERVICE_ACCOUNT:
            "pbos-mb03-worker@pbos-genesis-staging.iam.gserviceaccount.com"
    };
}

describe("MB-03 separate protected remote Codex job configuration", () => {
    it("accepts only a complete, narrowly scoped configuration without doing I/O", () => {
        const config = requireProtectedMb03Environment(fixture());
        expect(config.PBOS_STATE_NAMESPACE).toBe("mb03-private-staging");
        expect(config.PBOS_DISPOSABLE_STATE_FILE).not.toContain("pbos-observation");
    });
    it.each([false, true])("keeps the existing database path and rejects rehearsal pins for signed and readiness jobs (%s)", verifyOnly => {
        const env = fixture();
        if (verifyOnly) {
            env.CLOUD_RUN_JOB = "pbos-mb03-playbook-readiness";
            env.PBOS_MISSION_EXECUTION_APPROVED = "false";
        }
        expect(() => requireProtectedMb03Environment(env, verifyOnly)).not.toThrow();
        expect(() => requireProtectedMb03Environment({ ...env, PBOS_EXPECTED_NEON_DATABASE: "mb03_rehearsal_clean" }, verifyOnly))
            .toThrow(/distinct/);
        expect(() => requireProtectedMb03Environment({ ...env, PBOS_EXPECTED_NEON_BRANCH: "br-isolated" }, verifyOnly))
            .toThrow(/distinct/);
        expect(() => requireProtectedMb03Environment({ ...env,
            PBOS_DATABASE_URL: env.PBOS_DATABASE_URL!.replace("/pbos_runner", "/mb03_rehearsal_clean") }, verifyOnly))
            .toThrow(/Neon connection/);
    });
    it.each(["pin mismatch", "operator private PEM", "provider mixed PEM"] as const)("rejects %s before opening a mission package", scenario => {
        const dir = realpathSync(mkdtempSync(join(tmpdir(), "mb03-fixture-identity-")));
        try {
            const config = fixture();
            for (const field of ["PBOS_APPROVAL_PUBLIC_KEY_FILE", "PBOS_PROVIDER_PUBLIC_KEY_FILE"]) {
                config[field] = join(dir, field + ".pem");
                const { publicKey, privateKey } = generateKeyPairSync("ed25519");
                const publicPem = publicKey.export({ format: "pem", type: "spki" });
                const privatePem = privateKey.export({ format: "pem", type: "pkcs8" });
                let pem = publicPem;
                if (scenario === "operator private PEM" && field === "PBOS_APPROVAL_PUBLIC_KEY_FILE") pem = privatePem;
                if (scenario === "provider mixed PEM" && field === "PBOS_PROVIDER_PUBLIC_KEY_FILE") pem += privatePem;
                if (scenario !== "pin mismatch") config[field.replace("_FILE", "_SHA256")] = createHash("sha256")
                    .update(publicKey.export({ format: "der", type: "spki" })).digest("hex");
                writeFileSync(config[field]!, pem, { mode: 0o600 });
            }
            config.PBOS_MISSION_INPUT_FILE = join(dir, "absent-package.json");
            const metadata = join(dir, "simulate-cloud-metadata.cjs");
            writeFileSync(metadata, `
                global.fetch = async (input, init) => {
                    if ((init?.method ?? "GET") !== "GET") throw Error("Unexpected fixture write");
                    const url = new URL(input);
                    const headers = { "metadata-flavor": "Google" };
                    if (url.hostname === "metadata.google.internal" && url.pathname.endsWith("/email"))
                        return new Response(process.env.PBOS_EXPECTED_RUNTIME_SERVICE_ACCOUNT, { headers });
                    if (url.hostname === "metadata.google.internal" && url.pathname.endsWith("/token"))
                        return Response.json({ access_token: "fixture", expires_in: 600 }, { headers });
                    if (url.origin === "https://storage.googleapis.com" &&
                        url.pathname === "/storage/v1/b/pbos-genesis-staging-mb03-dispatch-journal")
                        return Response.json({ retentionPolicy: { isLocked: true, retentionPeriod: "31536000" },
                            iamConfiguration: { publicAccessPrevention: "enforced", uniformBucketLevelAccess: { enabled: true } } });
                    throw Error("Unexpected fixture URL");
                };
            `);
            const result = spawnSync(process.execPath, ["--require", metadata, "--import", "tsx",
                join(__dirname, "../mb03-protected-playbook-codex.ts"), "--terminal-successor"], {
                encoding: "utf8", env: { PATH: process.env.PATH, ...config }, timeout: controllerProcessTimeoutMs,
            });
            expect(result.error).toBeUndefined();
            expect(result.status).toBe(2);
            expect(result.stdout).toBe("");
            expect(JSON.parse(result.stderr)).toMatchObject({
                status: "BLOCKED", reason: scenario === "pin mismatch"
                    ? "Independently pinned operator and provider public keys are invalid or reused."
                    : "Expected one Ed25519 SPKI public key only."
            });
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    }, controllerFixtureTimeoutMs);
    it("allows non-mission readiness without inventing execution-only identities", () => {
        const config = fixture();
        for (const key of [
            "PBOS_MISSION_INPUT_FILE", "PBOS_PROVIDER_SIGNING_KEY_FILE",
            "PBOS_PROVIDER_AUTHORITY_ID", "PBOS_PROVIDER_ID", "PBOS_WORKER_ID",
            "PBOS_WORKER_MODEL", "PBOS_MODEL_ORIGIN", "PBOS_MODEL_ADMIN_ORIGIN",
            "PBOS_MODEL_ADMIN_CREDENTIAL",
            "PBOS_EVIDENCE_DIRECTORY", "PBOS_CHECKPOINT_KEY_BASE64",
            "PBOS_VERCEL_SANDBOX_TOKEN"
        ]) delete config[key];
        config.CLOUD_RUN_JOB = "pbos-mb03-playbook-readiness";
        config.PBOS_MISSION_EXECUTION_APPROVED = "false";
        expect(requireProtectedMb03Environment(config, true).PBOS_STATE_NAMESPACE)
            .toBe("mb03-private-staging");
        expect(() => requireProtectedMb03Environment(config)).toThrow("configuration missing");
    });
    it.each([true, false])("rejects denied journal metadata before accessing mission inputs or admission (readiness=%s)", async readiness => {
        const config = fixture();
        if (readiness) {
            config.CLOUD_RUN_JOB = "pbos-mb03-playbook-readiness";
            config.PBOS_MISSION_EXECUTION_APPROVED = "false";
        }
        const urls: string[] = [];
        vi.stubGlobal("fetch", async (input: URL | string, init?: RequestInit) => {
            const url = new URL(input);
            urls.push(url.pathname);
            expect(init?.method ?? "GET").toBe("GET");
            if (url.hostname === "metadata.google.internal") {
                const headers = { "metadata-flavor": "Google" };
                return url.pathname.endsWith("/email") ? new Response(config.PBOS_EXPECTED_RUNTIME_SERVICE_ACCOUNT, { headers }) :
                    Response.json({ access_token: "test-only", expires_in: 600 }, { headers });
            }
            expect(url.origin).toBe("https://storage.googleapis.com");
            return new Response(null, { status: 403 });
        });
        try {
            await expect(runProtectedMb03PlaybookCodex(config, readiness)).rejects.toThrow(/journal.*403/i);
            expect(urls).toEqual(["/computeMetadata/v1/instance/service-accounts/default/email",
                "/computeMetadata/v1/instance/service-accounts/default/token",
                "/storage/v1/b/pbos-genesis-staging-mb03-dispatch-journal"]);
        } finally { vi.unstubAllGlobals(); }
    });
    it.each([undefined, "another-valid-bucket"])("fails closed on a missing or substituted staging journal (%s)", bucket => {
        const config = { ...fixture(), CLOUD_RUN_JOB: "pbos-mb03-playbook-readiness",
            PBOS_MISSION_EXECUTION_APPROVED: "false", PBOS_DISPATCH_JOURNAL_BUCKET: bucket };
        expect(() => requireProtectedMb03Environment(config, true)).toThrow(/journal/i);
    });
    it("enforces separate identities for signed missions and non-mission readiness", () => {
        expect(() => requireProtectedMb03Environment({
            ...fixture(), CLOUD_RUN_JOB: "pbos-mb03-playbook-readiness"
        })).toThrow("distinct");
        expect(() => requireProtectedMb03Environment({
            ...fixture(), PBOS_MISSION_EXECUTION_APPROVED: "false"
        }, true)).toThrow("distinct");
        expect(() => requireProtectedMb03Environment({
            ...fixture(), CLOUD_RUN_JOB: "pbos-mb03-playbook-readiness",
            PBOS_MISSION_EXECUTION_APPROVED: "true"
        }, true)).toThrow("distinct");
    });
    it("attests only the correct job identity for each execution mode", async () => {
        const expected = "pbos-mb03-worker@pbos-genesis-staging.iam.gserviceaccount.com";
        const request = vi.fn().mockResolvedValue({
            ok: true,
            headers: { get: (name: string) => name === "metadata-flavor" ? "Google" : null },
            text: async () => expected
        });
        vi.stubGlobal("fetch", request);
        try {
            const readiness = { CLOUD_RUN_JOB: "pbos-mb03-playbook-readiness" };
            const mission = { CLOUD_RUN_JOB: "pbos-mb03-playbook-codex" };
            expect(await googleRuntimeIdentity(expected, readiness, true)).toBe(true);
            expect(await googleRuntimeIdentity(expected, mission, false)).toBe(true);
            const callsBeforeRejection = request.mock.calls.length;
            expect(await googleRuntimeIdentity(expected, readiness, false)).toBe(false);
            expect(await googleRuntimeIdentity(expected, mission, true)).toBe(false);
            expect(request.mock.calls.length).toBe(callsBeforeRejection);
        } finally {
            vi.unstubAllGlobals();
        }
    });
    it("does not execute in the existing read-only admission observer", () => {
        expect(() => requireProtectedMb03Environment({
            ...fixture(), CLOUD_RUN_JOB: "pbos-genesis-admission"
        })).toThrow("distinct");
    });
    it("rejects absent positive mission activation", () => {
        expect(() => requireProtectedMb03Environment({
            ...fixture(), PBOS_MISSION_EXECUTION_APPROVED: "false"
        })).toThrow("explicitly approved");
    });
    it("rejects missing protected runtime resources", () => {
        expect(() => requireProtectedMb03Environment({
            ...fixture(), PBOS_PROVIDER_SIGNING_KEY_FILE: ""
        })).toThrow("PROVIDER_SIGNING_KEY_FILE");
    });
    it("blocks a canonical observation snapshot used as the execution file", () => {
        expect(() => requireProtectedMb03Environment({
            ...fixture(), PBOS_DISPOSABLE_STATE_FILE: "/var/lib/pbos-observation/genesis-state.json"
        })).toThrow("cannot use the canonical");
    });
    it("rejects any writable state directory containing the protected canonical observation", () => {
        expect(() => requireProtectedMb03Environment({
            ...fixture(), PBOS_OBSERVATION_HOME: "/var/lib/pbos-missions/canonical"
        })).toThrow("cannot use the canonical");
    });
    it("rejects non-Neon database, elevated role and incorrect pin", () => {
        expect(() => requireProtectedMb03Environment({
            ...fixture(), PBOS_DATABASE_URL: "postgresql://pbos_worker:fixture@db.example.invalid/pbos_runner",
            PBOS_EXPECTED_NEON_HOST: "db.example.invalid"
        })).toThrow("Neon connection");
        expect(() => requireProtectedMb03Environment({
            ...fixture(), PBOS_EXPECTED_NEON_ROLE: "pbos_runner_owner",
            PBOS_DATABASE_URL: "postgresql://pbos_runner_owner:fixture@ep-staging.neon.tech/pbos_runner"
        })).toThrow("Neon connection");
        expect(() => requireProtectedMb03Environment({
            ...fixture(), PBOS_APPROVAL_PUBLIC_KEY_SHA256: "invalid"
        })).toThrow("digest");
    });
    it("rejects a floating image or a Core canary image", () => {
        expect(() => requireProtectedMb03Environment({
            ...fixture(), PBOS_PLAYBOOK_IMAGE: "vcr.vercel.com/pbos-genesis/pbos-mb03-playbook/worker:latest"
        })).toThrow("image identity");
        expect(() => requireProtectedMb03Environment({
            ...fixture(), PBOS_PLAYBOOK_IMAGE:
                "vcr.vercel.com/pbos-genesis/pbos-mb03-canary/worker@sha256:" + SHA
        })).toThrow("image identity");
    });
    it("rejects unreviewed service account and state authority", () => {
        expect(() => requireProtectedMb03Environment({
            ...fixture(), PBOS_EXPECTED_RUNTIME_SERVICE_ACCOUNT:
                "pbos-genesis-executor@pbos-genesis-staging.iam.gserviceaccount.com"
        })).toThrow("cloud identity");
        expect(() => requireProtectedMb03Environment({
            ...fixture(), PBOS_DISPOSABLE_AUTHORITY_ID: "unbound"
        })).toThrow("state");
    });
});

describe("MB-03 disposable Cloud Run rehearsal entrypoint", () => {
    const nonce = "964d9946-79c8-4185-bbdf-3594d0a735b5";
    const job = "pbos-mb03-playbook-rehearsal";
    const journal = "pbos-genesis-staging-mb03-rehearsal-journal";
    function rehearsalEnvironment(): NodeJS.ProcessEnv {
        return {
            ...fixture(),
            CLOUD_RUN_JOB: job,
            CLOUD_RUN_EXECUTION: job + "-abc",
            CLOUD_RUN_TASK_COUNT: "1",
            CLOUD_RUN_TASK_INDEX: "0",
            CLOUD_RUN_TASK_ATTEMPT: "0",
            PBOS_MISSION_EXECUTION_APPROVED: "false",
            PBOS_REHEARSAL_EXECUTION_APPROVED: "true",
            PBOS_REHEARSAL_STORAGE_ID: nonce,
            PBOS_REHEARSAL_STATE_SHA256: SHA,
            PBOS_REHEARSAL_WRITER_GRANT_JSON: "{}",
            PBOS_REHEARSAL_WRITER_BOT_ID: "123",
            PBOS_STATE_NAMESPACE: "mb03-rehearsal-" + nonce,
            PBOS_DISPATCH_JOURNAL_BUCKET: journal,
            PBOS_DISPOSABLE_STATE_FILE: "/var/lib/pbos-missions/genesis-state.json",
            PBOS_MISSION_INPUT_FILE: "/var/lib/pbos-missions/mission.json",
            PBOS_EXPECTED_NEON_HOST: "ep-isolated.neon.tech",
            PBOS_EXPECTED_NEON_ROLE: "pbos_mb03_rehearsal_executor",
            PBOS_DATABASE_URL: "postgresql://pbos_mb03_rehearsal_executor:fixture@ep-isolated.neon.tech/pbos_runner",
            PBOS_EXPECTED_RUNTIME_SERVICE_ACCOUNT: "pbos-mb03-playbook-codex@pbos-genesis-staging.iam.gserviceaccount.com",
            PBOS_PLAYBOOK_IMAGE: rehearsalWorker.image,
            PBOS_PLAYBOOK_SOURCE_SHA: rehearsalWorker.source,
            PBOS_CODEX_BINARY_SHA256: rehearsalWorker.binary,
            PBOS_VERCEL_SANDBOX_TEAM_ID: rehearsalWorker.teamId,
            PBOS_VERCEL_SANDBOX_PROJECT_ID: rehearsalWorker.projectId,
            PBOS_WORKER_MODEL: "gpt-4.1-mini",
            PBOS_WORKER_ID: "vercel-pbos-canary-01",
            PBOS_MODEL_ORIGIN: "https://mb03-model-ingress.playbookseriesinc.org",
            PBOS_MODEL_ADMIN_ORIGIN: "https://mb03-model-admin.playbookseriesinc.org"
        };
    }

    it.each([false, true])("requires the exact database and branch pins for the clean rehearsal path (%s)", verifyOnly => {
        const legacy = rehearsalEnvironment();
        expect(() => requireProtectedMb03Environment(legacy, verifyOnly, true)).not.toThrow();
        const url = legacy.PBOS_DATABASE_URL!.replace("/pbos_runner", "/mb03_rehearsal_clean");
        const clean = { ...legacy, PBOS_DATABASE_URL: url + "?sslmode=require&channel_binding=require",
            PBOS_EXPECTED_NEON_DATABASE: "mb03_rehearsal_clean", PBOS_EXPECTED_NEON_BRANCH: "br-isolated" };
        expect(() => requireProtectedMb03Environment(clean, verifyOnly, true)).not.toThrow();
        for (const changes of [
            { PBOS_EXPECTED_NEON_DATABASE: undefined }, { PBOS_EXPECTED_NEON_DATABASE: "pbos_runner" },
            { PBOS_EXPECTED_NEON_BRANCH: undefined }, { PBOS_EXPECTED_NEON_BRANCH: "br-billowing-forest-ar8pwj81" },
            { PBOS_EXPECTED_NEON_BRANCH: "br-other " }, { PBOS_EXPECTED_NEON_HOST: "ep-mismatch.neon.tech" },
            { PBOS_EXPECTED_NEON_HOST: "ep-silent-lab-ar43qcr3-pooler.neon.tech",
                PBOS_DATABASE_URL: url.replace("ep-isolated", "ep-silent-lab-ar43qcr3-pooler") },
            { PBOS_DATABASE_URL: legacy.PBOS_DATABASE_URL }, { PBOS_DATABASE_URL: `${url}/other` },
            { PBOS_DATABASE_URL: url.replace("pbos_mb03_rehearsal_executor", "pbos_mb03_staging_executor") },
            { PBOS_DATABASE_URL: url + "?options=-cneon.branch_id=br-isolated" },
            { PBOS_DATABASE_URL: url + "?sslmode=require&sslmode=disable" },
        ]) {
            expect(() => requireProtectedMb03Environment({ ...clean, ...changes }, verifyOnly, true)).toThrow(/NEON|Neon connection/);
        }
    });

    it.each(["--disposable-rehearsal", "--verify-rehearsal-bindings"])("attests staging before an isolated journal read with %s", mode => {
        const dir = mkdtempSync(join(tmpdir(), "mb03-rehearsal-metadata-"));
        try {
            const env = rehearsalEnvironment();
            if (mode === "--verify-rehearsal-bindings") {
                env.PBOS_REHEARSAL_EXECUTION_APPROVED = "false";
                for (const key of ["PBOS_REHEARSAL_WRITER_GRANT_JSON", "PBOS_REHEARSAL_WRITER_BOT_ID",
                    "PBOS_VERCEL_SANDBOX_TOKEN", "PBOS_MODEL_ADMIN_CREDENTIAL", "PBOS_PROVIDER_SIGNING_KEY_FILE",
                    "PBOS_CHECKPOINT_KEY_BASE64"]) delete env[key];
            }
            const metadata = join(dir, "fixture.cjs");
            writeFileSync(metadata, `
                let requests = 0;
                const expected = [
                    "http://metadata.google.internal/computeMetadata/v1/project/project-id",
                    "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/email",
                    "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token",
                    "https://storage.googleapis.com/storage/v1/b/${journal}?fields=retentionPolicy%2Clifecycle%2CiamConfiguration"
                ];
                global.fetch = async (input, init) => {
                    if ((init?.method ?? "GET") !== "GET" || new URL(input).href !== expected[requests++])
                        throw Error("Unexpected request");
                    const headers = { "metadata-flavor": "Google" };
                    if (requests === 1) return new Response("pbos-genesis-staging", { headers });
                    if (requests === 2) return new Response(process.env.PBOS_EXPECTED_RUNTIME_SERVICE_ACCOUNT, { headers });
                    if (requests === 3) return Response.json({ access_token: "fixture", expires_in: 600 }, { headers });
                    return new Response(null, { status: 403 });
                };
            `);
            const result = spawnSync(process.execPath, ["--require", metadata, "--import", "tsx",
                join(__dirname, "../mb03-protected-playbook-codex.ts"), mode], {
                encoding: "utf8", env: { PATH: process.env.PATH, ...env }, timeout: controllerProcessTimeoutMs
            });
            expect(result.error).toBeUndefined();
            expect(result.status).toBe(2);
            expect(result.stdout).toBe("");
            expect(JSON.parse(result.stderr)).toMatchObject({ status: "BLOCKED", reason: expect.stringMatching(/journal.*403/i) });
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    }, controllerFixtureTimeoutMs);

    it("requires the rehearsal approval flag to be off for read-only bindings checks", async () => {
        const request = vi.fn();
        vi.stubGlobal("fetch", request);
        vi.stubEnv("CLOUD_RUN_JOB", job);
        vi.stubEnv("PBOS_REHEARSAL_STORAGE_ID", nonce);
        try {
            await expect(runProtectedMb03PlaybookCodex(rehearsalEnvironment(), "verify-rehearsal-bindings"))
                .rejects.toThrow("REHEARSAL_EXECUTION_SCOPE");
            expect(request).not.toHaveBeenCalled();
        } finally {
            vi.unstubAllGlobals();
            vi.unstubAllEnvs();
        }
    });

    it("verifies the actual approval-required queue head without mutating the state", () => {
        const dir = realpathSync(mkdtempSync(join(tmpdir(), "mb03-rehearsal-queue-")));
        try {
            const path = join(dir, "genesis-state.json");
            const namespace = "mb03-rehearsal-" + nonce;
            const state = GenesisStateRepository.createDisposable(path, namespace);
            const runtime = new ProductionRuntimeService(state);
            const mounted = new GenesisStateRepository(path, namespace, { readOnlyRemote: true });
            const mission: MissionQueueItem = {
                systemId: "PLAYBOOK-SYSTEM-001", missionId: "MB03-MISSION-001", title: "Disposable worker rehearsal",
                dependencies: [], status: "QUEUED", rationale: "Verify the one-file edit", approvalRequired: true, evidenceIds: []
            };
            const inspect = () => assertRehearsalQueueAdmission(mounted, namespace, nonce);
            expect(inspect).toThrow("approval-required queue head");
            for (const queue of [[{ ...mission, approvalRequired: false }],
                [{ ...mission, status: "COMPLETE" as const }],
                [{ ...mission, missionId: "MB03-MISSION-002" }, mission]]) {
                runtime.reconcileQueue(mission.systemId, queue);
                expect(inspect).toThrow("approval-required queue head");
            }
            runtime.reconcileQueue(mission.systemId, [mission]);
            const before = readFileSync(path);
            expect(inspect).not.toThrow();
            expect(readFileSync(path)).toEqual(before);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it("checks the reviewed state bytes before a routed read and rejects matching but unreviewed copies", () => {
        const bytes = Buffer.from('{"fixtureState":"reviewed"}\n');
        const pin = createHash("sha256").update(bytes).digest("hex");
        const readReviewed = vi.fn(() => ({ bytes: bytes.toString("utf8"), generation: "1" }));
        const replace = vi.fn();
        expect(() => pinRehearsalStateSeed(pin, bytes, { read: readReviewed, replace })).not.toThrow();
        expect(readReviewed).toHaveBeenCalledOnce();
        const altered = Buffer.from('{"fixtureState":"different"}\n');
        const readAltered = vi.fn(() => ({ bytes: altered.toString("utf8"), generation: "1" }));
        expect(() => pinRehearsalStateSeed(pin, altered, { read: readAltered, replace })).toThrow("REHEARSAL_STATE_SEED_MISMATCH");
        expect(readAltered).not.toHaveBeenCalled();
        expect(() => pinRehearsalStateSeed(pin, bytes, { read: readAltered, replace })).toThrow("REHEARSAL_STATE_MOUNT_MISMATCH");
        expect(readAltered).toHaveBeenCalledOnce();
        expect(replace).not.toHaveBeenCalled();
    });

    it("keeps the reviewed generation pinned until the first successful fenced state write", () => {
        const bytes = Buffer.from('{"fixtureState":"reviewed"}\n');
        const pin = createHash("sha256").update(bytes).digest("hex");
        const initial = { bytes: bytes.toString("utf8"), generation: "1" };
        let current = initial;
        const replace = vi.fn((generation: string, contents: string) => {
            expect(generation).toBe(current.generation);
            current = { bytes: contents, generation: String(Number(generation) + 1) };
        });
        const backend = { read: () => current, replace };
        const pinned = pinRehearsalStateSeed(pin, bytes, backend);
        current = { ...initial, generation: "2" };
        expect(() => pinned.read()).toThrow("REHEARSAL_STATE_SEED_CHANGED");
        expect(() => pinned.replace(current.generation, '{"unreviewed":true}')).toThrow("REHEARSAL_STATE_SEED_CHANGED");
        expect(replace).not.toHaveBeenCalled();

        current = initial;
        replace.mockImplementationOnce(() => { throw Error("fixture CAS rejected"); });
        expect(() => pinned.replace(initial.generation, '{"claimed":true}')).toThrow("fixture CAS rejected");
        expect(pinned.read()).toEqual(initial);
        pinned.replace(initial.generation, '{"claimed":true}');
        expect(pinned.read()).toEqual({ bytes: '{"claimed":true}', generation: "2" });
        pinned.replace(pinned.read().generation, '{"finished":true}');
        expect(pinned.read()).toEqual({ bytes: '{"finished":true}', generation: "3" });

        current = initial;
        const interrupted = pinRehearsalStateSeed(pin, bytes, backend);
        replace.mockImplementationOnce((generation, contents) => {
            current = { bytes: contents, generation: String(Number(generation) + 1) };
            throw Error("fixture acknowledgment lost");
        });
        expect(() => interrupted.replace(initial.generation, '{"claimed":true}')).toThrow("fixture acknowledgment lost");
        expect(() => interrupted.read()).toThrow("REHEARSAL_STATE_SEED_CHANGED");
    });

    it.each([
        [{ CLOUD_RUN_JOB: "pbos-mb03-playbook-codex" }, /distinct/],
        [{ PBOS_MISSION_EXECUTION_APPROVED: "true" }, /distinct/],
        [{ PBOS_REHEARSAL_EXECUTION_APPROVED: undefined }, /REHEARSAL_EXECUTION_SCOPE/],
        [{ PBOS_REHEARSAL_STATE_SHA256: undefined }, /REHEARSAL_STATE_SEED_PIN/],
        [{ PBOS_REHEARSAL_STATE_SHA256: "A".repeat(64) }, /REHEARSAL_STATE_SEED_PIN/],
        [{ CLOUD_RUN_TASK_ATTEMPT: "1" }, /REHEARSAL_EXECUTION_SCOPE/],
        [{ CLOUD_RUN_TASK_COUNT: "2" }, /REHEARSAL_EXECUTION_SCOPE/],
        [{ PBOS_STATE_NAMESPACE: "mb03-private-staging" }, /REHEARSAL_EXECUTION_SCOPE/],
        [{ PBOS_SUCCESSOR_OWNER_NONCE: nonce }, /REHEARSAL_EXECUTION_SCOPE/],
        [{ PBOS_GITHUB_APP_WRITER_GRANT_JSON: "{}" }, /REHEARSAL_EXECUTION_SCOPE/],
        [{ PBOS_DISPATCH_JOURNAL_BUCKET: fixture().PBOS_DISPATCH_JOURNAL_BUCKET }, /journal/],
        [{ PBOS_PLAYBOOK_SOURCE_SHA: "d".repeat(40) }, /REHEARSAL_RUNTIME_PINS/],
        [{ PBOS_CODEX_BINARY_SHA256: SHA }, /REHEARSAL_RUNTIME_PINS/],
        [{ PBOS_WORKER_ID: "worker-001" }, /REHEARSAL_RUNTIME_PINS/],
        [{ PBOS_EXPECTED_NEON_HOST: "ep-silent-lab-ar43qcr3-pooler.us-west-2.aws.neon.tech",
            PBOS_DATABASE_URL: "postgresql://pbos_mb03_rehearsal_executor:fixture@ep-silent-lab-ar43qcr3-pooler.us-west-2.aws.neon.tech/pbos_runner"
        }, /REHEARSAL_RUNTIME_PINS/]
    ] as const)("rejects unsafe configuration %j before I/O", async (overrides, reason) => {
        const request = vi.fn();
        vi.stubGlobal("fetch", request);
        vi.stubEnv("CLOUD_RUN_JOB", job);
        vi.stubEnv("PBOS_REHEARSAL_STORAGE_ID", nonce);
        try {
            await expect(runProtectedMb03PlaybookCodex({ ...rehearsalEnvironment(), ...overrides }, "disposable-rehearsal"))
                .rejects.toThrow(reason);
            expect(request).not.toHaveBeenCalled();
        } finally {
            vi.unstubAllGlobals();
            vi.unstubAllEnvs();
        }
    });

    it("will not use rehearsal routing for a signed Mission 001 execution", () => {
        expect(() => requireProtectedMb03Environment({
            ...fixture(), PBOS_REHEARSAL_STORAGE_ID: nonce
        })).toThrow("distinct");
        expect(() => requireProtectedMb03Environment({
            ...fixture(), PBOS_REHEARSAL_STATE_SHA256: SHA
        })).toThrow("distinct");
    });
});

describe("MB-03 managed protected-file boundary", () => {
    it("allows only the platform-managed /var/run secret alias", () => {
        expect(allowsManagedSecretAlias("/var/run/secrets/mb03/operator/public.pem", "/run/secrets/mb03/operator")).toBe(true);
        expect(allowsManagedSecretAlias("/var/lib/pbos-missions/mission.json", "/tmp/mission")).toBe(false);
        expect(allowsManagedSecretAlias("/var/run/secrets/other/public.pem", "/run/secrets/other")).toBe(false);
        expect(allowsManagedSecretAlias("/var/run/secrets/mb03/operator/public.pem", "/run/secrets/mb03/other")).toBe(false);
        expect(allowsManagedSecretAlias("/var/run/secrets/mb03/operator/public.pem", "/run/secrets/mb03/operator/redirect")).toBe(false);
    });

    function fixturePath(name: string): string {
        const root = realpathSync(mkdtempSync(join(tmpdir(), "mb03-file-boundary-")));
        const path = join(root, name);
        writeFileSync(path, "synthetic-protected-content", { mode: 0o600 });
        chmodSync(path, 0o600);
        return path;
    }

    it("accepts a regular private file and emits stable diagnostic codes", () => {
        const path = fixturePath("valid");
        expect(readProtectedMb03File(path, 1024, "mission-input").toString()).toBe("synthetic-protected-content");
        expect(protectedMb03FileBoundaryCode("provider-public-key", "missing"))
            .toBe("MB03_FILE_BOUNDARY:provider-public-key:missing");
    });
    it("reports an unreadable private file without disclosing its path or contents", () => {
        const path = fixturePath("private-input");
        chmodSync(path, 0o000);
        expect(() => readProtectedMb03File(path, 1024, "mission-input"))
            .toThrow(/^MB03_FILE_BOUNDARY:mission-input:unreadable$/);
    });
    it("classifies missing, symlink, exposed, oversized and non-regular inputs", () => {
        const missing = join(realpathSync(mkdtempSync(join(tmpdir(), "mb03-file-boundary-"))), "missing");
        expect(() => readProtectedMb03File(missing, 1024, "operator-public-key"))
            .toThrow("MB03_FILE_BOUNDARY:operator-public-key:missing");
        const symlinkRoot = realpathSync(mkdtempSync(join(tmpdir(), "mb03-file-boundary-")));
        const target = join(symlinkRoot, "target");
        writeFileSync(target, "target", { mode: 0o600 }); chmodSync(target, 0o600);
        const link = join(symlinkRoot, "link"); symlinkSync(target, link);
        expect(() => readProtectedMb03File(link, 1024, "provider-signing-key"))
            .toThrow("MB03_FILE_BOUNDARY:provider-signing-key:redirected");
        const exposed = fixturePath("exposed"); chmodSync(exposed, 0o644);
        expect(() => readProtectedMb03File(exposed, 1024, "provider-public-key"))
            .toThrow("MB03_FILE_BOUNDARY:provider-public-key:exposed-permissions");
        const oversized = fixturePath("oversized");
        expect(() => readProtectedMb03File(oversized, 1, "mission-input"))
            .toThrow("MB03_FILE_BOUNDARY:mission-input:oversized");
        const directory = realpathSync(mkdtempSync(join(tmpdir(), "mb03-file-boundary-dir-")));
        expect(() => readProtectedMb03File(directory, 1024, "disposable-state"))
            .toThrow("MB03_FILE_BOUNDARY:disposable-state:not-regular");
    });
});
