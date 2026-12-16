/**
 * Protected Cloud Run entrypoint for MB-03 Playbook Codex missions.
 *
 * This is NOT the existing read-only pbos-genesis-admission observer job.
 * Requires a separately approved mb03 worker job, sealed canonical observation,
 * an existing private disposable state containing the reviewed queue, durable
 * Neon fencing, and mission-specific Ed25519 authorization.
 *
 * Never initializes state, signs approvals, creates cloud resources, or deploys.
 */
import { a1Mode, matchesA1Mode, rehearsalSql } from "../production-runtime/a1-rehearsals";
import { signedControllerJob as CANONICAL_WORKER_JOB } from "../production-runtime/disposable-lease-host";
import { createHash, createPrivateKey, createPublicKey } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";
import { neon, type NeonQueryFunction } from "@neondatabase/serverless";
import { reserveA1Journal, disposableStateObject, probeDisposableWriter } from "../genesis-state/gcs-disposable-state";
import type { GenerationObject } from "../genesis-state/generation-state-store";
import { GenesisStateRepository } from "../genesis-state";
import { ProductionRuntimeService } from "../production-runtime/production-runtime-service";
import { ProductionMissionRunner } from "../production-runtime/production-mission-runner";
import { inspectSealedAdmissionSnapshot } from "../production-runtime/sealed-admission-snapshot";
import { verifyPpsCanon } from "../boot/pps-canon-snapshot-verifier";
import { CLEAN_REHEARSAL_NEON_DATABASE, HOSTED_NEON_DATABASE, MISSION_NEON_BRANCH, MISSION_NEON_ENDPOINT,
    verifyHostedNeonReadiness, verifyHostedNeonRehearsalReadiness } from "../production-runtime/hosted-neon-readiness";
import { NeonDisposableGenesisState } from "../production-runtime/neon-disposable-genesis-state";
import { composeHostedNeonExecutor } from "../production-runtime/hosted-neon-executor-composition";
import { readForwardApproval, resolveRuntimeCredentials } from "../production-runtime/a1-credentials";
import a1Controller from "../production-runtime/mission001-a1-controller.json";
import { forwardDecisions, verifyForwardDecisions } from "../production-runtime/mission001-a1-decisions";
import { enterMission001 } from "../production-runtime/mission001-a1";
import type { NeonLeaseSql } from "../production-runtime/neon-fenced-lease-provider";
import {
    executeHostedPlaybookCodexMission, executeHostedPlaybookCodexRehearsal, recoverHostedPlaybookCodexMission
} from "../production-runtime/hosted-playbook-codex-composition";
import type { PlanReadyRecoveryAuthorization } from "../production-runtime/hosted-signed-mission-approval";
import { inspectHostedPlanReady, interruptedPlan, prepareHostedPlanReadyHandoff } from "../production-runtime/hosted-plan-ready-inspection";
import { ed25519PublicPemFingerprint } from "../master-builder/remote-attestation";
import { checkpointSealer } from "./mb03-hosted-executor";
import { probeVercelWorkerBoot, rehearsalWorker, VercelPlaybookProvider } from "../master-builder/vercel-remote-provider";
import { PLAYBOOK_REMOTE_REPOSITORY } from "../master-builder/playbook-remote-mission";
import { GcsRemoteDispatchJournal } from "../master-builder/remote-dispatch-journal";
import { HttpsModelLeaseIssuer } from "../master-builder/remote-model-credential";
import { requireA1Trust } from "../master-builder/storage-handoff";
import { GcsHostedEvidence } from "../master-builder/gcs-hosted-evidence";
import { oneShotMutations } from "../master-builder/one-shot-fetch.cjs";
import { rehearsalDraftAckDrill } from "../production-runtime/rehearsal-draft-ack-drill";
import { GitHubAppPlaybookPrApi } from "../production-runtime/github-app-playbook-pr-api";
import { executeTerminalSuccessor } from "../production-runtime/hosted-terminal-successor";
export { dispatchProtectedForwardContinuation } from "../production-runtime/mission-forward-claim";
import { assertForwardCustodianKey, dispatchProtectedForwardContinuation, expectedForwardClaim } from "../production-runtime/mission-forward-claim";
import { inspectForwardRehearsal, observeForwardHost } from "../production-runtime/forward-host-observation";
import { validateForwardDecisionDocument, type constructForwardDeploymentDecision } from "../production-runtime/mission-forward-decision";
import { verifyForwardContinuationApproval, type SignedForwardContinuationApproval } from "../production-runtime/hosted-signed-mission-approval";
import { verifyTerminalSuccessorApproval, type SignedTerminalSuccessorApproval } from "../production-runtime/hosted-signed-mission-approval";
import { originalPlanReadyPublicKey } from "../production-runtime/hosted-plan-ready-inspection";
import { isNewTerminalExecution, successorLineage, policyDigest } from "../production-runtime/terminal-successor-admission";
import { forwardAdmissionDb } from "../production-runtime/mission001-forward-db";
import { evidenceJson as canonicalA1 } from "../master-builder/remote-attestation";
import forwardCandidate from "../../infra/mb03/mission-001-forward-candidate.json";
import terminalReview from "../../infra/mb03/mission-001-continuation-review.json";
import { recoveryPreview, recoveryKeyFingerprint } from "./mb03-sign-mission";
import {
    inspectOriginalRecoveryPackage, MB03_PROTECTED_PACKAGE_BINDINGS, REHEARSAL_MISSION, validateProtectedPlaybookMissionFile,
    validateProtectedRehearsalFile, type ProtectedPlaybookMissionFile, type ProtectedRehearsalFile
} from "./mb03-mission-package";

const REQUIRED = [
    "PBOS_DATABASE_URL", "PBOS_EXPECTED_NEON_HOST", "PBOS_EXPECTED_NEON_ROLE",
    "PBOS_DISPOSABLE_STATE_FILE", "PBOS_STATE_NAMESPACE", "PBOS_DISPOSABLE_AUTHORITY_ID",
    "PBOS_OBSERVATION_HOME", "PBOS_OBSERVATION_KEY_FILE", "PBOS_EXPECTED_STATE_SET_SHA256",
    "PBOS_PPS_DIRECTORY", "PBOS_PPS_MANIFEST_SHA256", "PBOS_MISSION_INPUT_FILE",
    "PBOS_APPROVAL_PUBLIC_KEY_FILE", "PBOS_APPROVAL_PUBLIC_KEY_SHA256",
    "PBOS_PROVIDER_SIGNING_KEY_FILE", "PBOS_PROVIDER_PUBLIC_KEY_FILE",
    "PBOS_PROVIDER_PUBLIC_KEY_SHA256", "PBOS_PROVIDER_AUTHORITY_ID", "PBOS_PROVIDER_ID",
    "PBOS_PLAYBOOK_SOURCE_SHA", "PBOS_PLAYBOOK_IMAGE", "PBOS_CODEX_BINARY_SHA256",
    "PBOS_WORKER_ID", "PBOS_WORKER_MODEL",
    "PBOS_VERCEL_SANDBOX_TOKEN", "PBOS_VERCEL_SANDBOX_TEAM_ID", "PBOS_VERCEL_SANDBOX_PROJECT_ID",
    "PBOS_MODEL_ORIGIN", "PBOS_MODEL_ADMIN_ORIGIN", "PBOS_MODEL_ADMIN_CREDENTIAL",
    "PBOS_DISPATCH_JOURNAL_BUCKET", "PBOS_EVIDENCE_DIRECTORY",
    "PBOS_CHECKPOINT_KEY_BASE64", "PBOS_EXPECTED_RUNTIME_SERVICE_ACCOUNT"
] as const;
type Key = typeof REQUIRED[number];
export type ProtectedMb03Environment = Record<Key, string> & NodeJS.ProcessEnv;

// Readiness proves the immutable, read-only boundary only. Execution-only
// bindings (provider authority, model lease and evidence sinks) are
// deliberately not required until a separately authorized mission run.
const READINESS_REQUIRED = REQUIRED.filter(name => ![
    "PBOS_MISSION_INPUT_FILE", "PBOS_PROVIDER_SIGNING_KEY_FILE", "PBOS_PROVIDER_SIGNING_KEY_PEM",
    "PBOS_PROVIDER_AUTHORITY_ID", "PBOS_PROVIDER_ID", "PBOS_WORKER_ID",
    "PBOS_WORKER_MODEL", "PBOS_MODEL_ORIGIN", "PBOS_MODEL_ADMIN_ORIGIN",
    "PBOS_MODEL_ADMIN_CREDENTIAL",
    "PBOS_EVIDENCE_DIRECTORY", "PBOS_CHECKPOINT_KEY_BASE64",
    "PBOS_VERCEL_SANDBOX_TOKEN"
].includes(name));
const REHEARSAL_READINESS_REQUIRED = [
    ...READINESS_REQUIRED, "PBOS_MISSION_INPUT_FILE", "PBOS_WORKER_ID", "PBOS_WORKER_MODEL",
    "PBOS_MODEL_ORIGIN", "PBOS_MODEL_ADMIN_ORIGIN", "PBOS_EVIDENCE_DIRECTORY"
] as const;

const SHA256 = /^[a-f0-9]{64}$/;
const SHA40 = /^[a-f0-9]{40}$/;
const CANONICAL_READINESS_JOB = "pbos-mb03-playbook-readiness";
const { rehearsalJob, missionJournalBucket: JOURNAL_BUCKET, rehearsalJournalBucket } =
    require("../genesis-state/mb03-storage-routes.json") as typeof import("../genesis-state/mb03-storage-routes.json");
const { storageRoutes }: { storageRoutes(env: NodeJS.ProcessEnv): unknown } = require("../genesis-state/mb03-storage-routes.cjs");
const STAGING_PROJECT = "pbos-genesis-staging";
const REHEARSAL_WRITER_ROLE = "pbos_mb03_rehearsal_executor";
const CONTROLLER_IDENTITY = "pbos-mb03-playbook-codex@pbos-genesis-staging.iam.gserviceaccount.com";

export function requireProtectedMb03Environment(env: NodeJS.ProcessEnv, verifyOnly = false, rehearsal = false, forward = false): ProtectedMb03Environment {
    const required = verifyOnly ? (rehearsal ? REHEARSAL_READINESS_REQUIRED : READINESS_REQUIRED) : REQUIRED;
    const principal = env.PBOS_EXPECTED_RUNTIME_SERVICE_ACCOUNT;
    if (forward ? principal !== a1Controller.serviceAccount : principal?.trim() === a1Controller.serviceAccount)
        throw Error("A1_CONTROLLER_IDENTITY");
    const deferred = rehearsal && !verifyOnly && a1Mode(env.PBOS_REHEARSAL_STORAGE_ID) !== undefined;
    if (deferred && (env.PBOS_REHEARSAL_WRITER_GRANT_JSON !== undefined || env.PBOS_VERCEL_SANDBOX_TOKEN !== undefined))
        throw Error("A1_EARLY_CREDENTIAL");
    if (forward && (rehearsal || verifyOnly || env.PBOS_GITHUB_APP_WRITER_GRANT_JSON!==undefined ||
        env.PBOS_VERCEL_SANDBOX_TOKEN!==undefined || !env.PBOS_A1_HOST_DATABASE_URL ||
        env.PBOS_EXPECTED_NEON_ROLE!=="pbos_mb03_staging_executor" ||
        env.PBOS_EXPECTED_NEON_HOST?.split(".")[0].replace(/-pooler$/,"")!==MISSION_NEON_ENDPOINT))
        throw Error("A1_FORWARD_ENVIRONMENT");
    const missing = required.filter(name => !((deferred || forward) && name === "PBOS_VERCEL_SANDBOX_TOKEN") && !env[name]?.trim());
    if (missing.length) throw new Error("MB-03 protected worker configuration missing: " + missing.join(", "));
    const job = rehearsal ? rehearsalJob : verifyOnly ? CANONICAL_READINESS_JOB : CANONICAL_WORKER_JOB;
    if (env.CLOUD_RUN_JOB !== job || env.PBOS_MISSION_EXECUTION_APPROVED !== (verifyOnly || rehearsal ? "false" : "true") ||
        (!rehearsal && ["PBOS_REHEARSAL_EXECUTION_APPROVED", "PBOS_REHEARSAL_STORAGE_ID",
            "PBOS_REHEARSAL_STATE_SHA256", "PBOS_REHEARSAL_WRITER_GRANT_JSON", "PBOS_REHEARSAL_WRITER_BOT_ID",
            "PBOS_EXPECTED_NEON_DATABASE", "PBOS_EXPECTED_NEON_BRANCH"].some(name => env[name] !== undefined))) {
        throw new Error("MB-03 requires its distinct, explicitly approved Cloud Run mission job.");
    }
    const config = Object.assign({}, env) as ProtectedMb03Environment;
    for (const name of required) if (env[name] !== undefined) config[name] = env[name]!.trim();
    for (const key of ["PBOS_EXPECTED_STATE_SET_SHA256", "PBOS_PPS_MANIFEST_SHA256",
        "PBOS_APPROVAL_PUBLIC_KEY_SHA256", "PBOS_PROVIDER_PUBLIC_KEY_SHA256",
        "PBOS_CODEX_BINARY_SHA256"] as const) {
        if (!SHA256.test(config[key])) throw new Error("Invalid reviewed digest: " + key);
    }
    if (!SHA40.test(config.PBOS_PLAYBOOK_SOURCE_SHA) ||
        !/^mb03-[A-Za-z0-9._-]+$/.test(config.PBOS_STATE_NAMESPACE) ||
        !/^[a-f0-9-]{36}$/.test(config.PBOS_DISPOSABLE_AUTHORITY_ID) ||
        !/^team_[A-Za-z0-9]+$/.test(config.PBOS_VERCEL_SANDBOX_TEAM_ID) ||
        !/^prj_[A-Za-z0-9]+$/.test(config.PBOS_VERCEL_SANDBOX_PROJECT_ID) ||
        !/^vcr\.vercel\.com\/pbos-genesis\/the-playbook\/pbos-mb03-playbook-worker@sha256:[a-f0-9]{64}$/.test(config.PBOS_PLAYBOOK_IMAGE)) {
        throw new Error("Unreviewed Playbook source, disposable state, or sandbox image identity.");
    }
    if (config.PBOS_DISPATCH_JOURNAL_BUCKET !== (rehearsal ? rehearsalJournalBucket : JOURNAL_BUCKET)) {
        throw new Error("Unreviewed staging dispatch journal.");
    }
    if ((!verifyOnly && (!/^[A-Za-z0-9._-]+$/.test(config.PBOS_WORKER_ID) ||
        !/^[A-Za-z0-9._-]+$/.test(config.PBOS_PROVIDER_AUTHORITY_ID) ||
        !/^[A-Za-z0-9._-]+$/.test(config.PBOS_PROVIDER_ID) ||
        !/^[a-zA-Z0-9][a-zA-Z0-9.-]+$/.test(config.PBOS_WORKER_MODEL))) ||
        !/^pbos-mb03-[a-z0-9-]+@pbos-genesis-staging\.iam\.gserviceaccount\.com$/.test(
            config.PBOS_EXPECTED_RUNTIME_SERVICE_ACCOUNT)) {
        throw new Error("Unreviewed protected execution provider or cloud identity.");
    }
    const url = new URL(config.PBOS_DATABASE_URL);
    const databasePin = config.PBOS_EXPECTED_NEON_DATABASE;
    const branchPin = config.PBOS_EXPECTED_NEON_BRANCH;
    if (databasePin !== undefined && databasePin !== CLEAN_REHEARSAL_NEON_DATABASE) {
        throw Error("REHEARSAL_NEON_DATABASE_PIN");
    }
    if (databasePin === CLEAN_REHEARSAL_NEON_DATABASE) {
        if (!branchPin || !/^br-[a-z0-9-]{1,63}$/.test(branchPin) || branchPin === MISSION_NEON_BRANCH ||
            config.PBOS_EXPECTED_NEON_ROLE !== REHEARSAL_WRITER_ROLE ||
            !/^ep-[a-z0-9-]+\.(?:[a-z0-9-]+\.)*neon\.tech$/.test(url.hostname) ||
            url.hostname.split(".")[0].replace(/-pooler$/, "") === MISSION_NEON_ENDPOINT ||
            (url.port !== "" && url.port !== "5432") || url.hash ||
            [...url.searchParams].some(([key, value]) =>
                !["sslmode", "channel_binding"].includes(key) || value !== "require" || url.searchParams.getAll(key).length !== 1)) {
            throw Error("REHEARSAL_NEON_BRANCH_PIN");
        }
    } else if (branchPin !== undefined) {
        throw Error("REHEARSAL_NEON_BRANCH_PIN");
    }
    if (url.protocol !== "postgresql:" || url.hostname !== config.PBOS_EXPECTED_NEON_HOST ||
        !url.hostname.endsWith(".neon.tech") || url.pathname !== `/${databasePin ?? HOSTED_NEON_DATABASE}` ||
        decodeURIComponent(url.username) !== config.PBOS_EXPECTED_NEON_ROLE ||
        config.PBOS_EXPECTED_NEON_ROLE === "pbos_runner_owner") {
        throw new Error("MB-03 durable Neon connection does not match the reviewed worker role.");
    }
    const privateState = resolve(config.PBOS_DISPOSABLE_STATE_FILE);
    const canonical = resolve(config.PBOS_OBSERVATION_HOME);
    if (privateState === resolve(canonical, "genesis-state.json") ||
        privateState.startsWith(canonical + sep) || canonical.startsWith(dirname(privateState) + sep)) {
        throw new Error("MB-03 cannot use the canonical observation mount as writable execution state.");
    }
    return config;
}

function requireRehearsalSettings(config: ProtectedMb03Environment, verifyOnly: boolean) {
    const { CLOUD_RUN_EXECUTION: execution, PBOS_REHEARSAL_STORAGE_ID: nonce, PBOS_REHEARSAL_STATE_SHA256: seedStateSha256 } = config;
    storageRoutes(config);
    const neonEndpoint = config.PBOS_EXPECTED_NEON_HOST.split(".")[0].replace(/-pooler$/, "");
    if (config.PBOS_REHEARSAL_EXECUTION_APPROVED !== (verifyOnly ? "false" : "true") ||
        ["PBOS_RECOVERY_APPROVAL_JSON", "PBOS_SUCCESSOR_OWNER_NONCE", "PBOS_GITHUB_APP_WRITER_GRANT_JSON",
            "PBOS_GITHUB_APP_INSTALLATION_TOKEN"].some(name => config[name] !== undefined) ||
        config.CLOUD_RUN_JOB !== process.env.CLOUD_RUN_JOB || nonce !== process.env.PBOS_REHEARSAL_STORAGE_ID ||
        config.PBOS_STATE_NAMESPACE !== "mb03-rehearsal-" + nonce ||
        config.CLOUD_RUN_TASK_COUNT !== "1" || config.CLOUD_RUN_TASK_INDEX !== "0" || config.CLOUD_RUN_TASK_ATTEMPT !== "0" ||
        !nonce || !execution || execution.length > 63 || !execution.startsWith(rehearsalJob + "-") ||
        !/^[a-z0-9]+$/.test(execution.slice(rehearsalJob.length + 1))) throw Error("REHEARSAL_EXECUTION_SCOPE");
    if (!seedStateSha256 || !SHA256.test(seedStateSha256)) throw Error("REHEARSAL_STATE_SEED_PIN");
    if (config.PBOS_EXPECTED_RUNTIME_SERVICE_ACCOUNT !== CONTROLLER_IDENTITY ||
        config.PBOS_EXPECTED_NEON_ROLE !== REHEARSAL_WRITER_ROLE ||
        neonEndpoint === MISSION_NEON_ENDPOINT ||
        [recoveryKeyFingerprint, ed25519PublicPemFingerprint(originalPlanReadyPublicKey(interruptedPlan, ""))]
            .includes(config.PBOS_APPROVAL_PUBLIC_KEY_SHA256) ||
        config.PBOS_MISSION_INPUT_FILE !== "/var/lib/pbos-missions/mission.json" ||
        config.PBOS_DISPOSABLE_STATE_FILE !== "/var/lib/pbos-missions/genesis-state.json" ||
        config.PBOS_EVIDENCE_DIRECTORY !== "/var/lib/pbos-evidence" ||
        config.PBOS_PLAYBOOK_SOURCE_SHA !== rehearsalWorker.source || config.PBOS_PLAYBOOK_IMAGE !== rehearsalWorker.image ||
        config.PBOS_CODEX_BINARY_SHA256 !== rehearsalWorker.binary || config.PBOS_WORKER_MODEL !== "gpt-4.1-mini" ||
        config.PBOS_WORKER_ID !== MB03_PROTECTED_PACKAGE_BINDINGS.workerId ||
        config.PBOS_MODEL_ORIGIN !== "https://mb03-model-ingress.playbookseriesinc.org" ||
        config.PBOS_MODEL_ADMIN_ORIGIN !== "https://mb03-model-admin.playbookseriesinc.org" ||
        config.PBOS_VERCEL_SANDBOX_TEAM_ID !== rehearsalWorker.teamId ||
        config.PBOS_VERCEL_SANDBOX_PROJECT_ID !== rehearsalWorker.projectId) throw Error("REHEARSAL_RUNTIME_PINS");
    const neonBranch = config.PBOS_EXPECTED_NEON_BRANCH;
    const neonDatabase = config.PBOS_EXPECTED_NEON_DATABASE ?? HOSTED_NEON_DATABASE;
    const cleanNeonIdentity = neonBranch === undefined ? undefined : { branch: neonBranch, endpoint: neonEndpoint };
    return { nonce, seedStateSha256, neonDatabase, cleanNeonIdentity, executionName: execution,
        neonEvidence: { neonDatabase, neonRole: config.PBOS_EXPECTED_NEON_ROLE,
            ...(cleanNeonIdentity && { neonBranch: cleanNeonIdentity.branch, neonEndpoint: cleanNeonIdentity.endpoint }) },
        execution: `projects/${STAGING_PROJECT}/locations/us-west1/jobs/${rehearsalJob}/executions/${execution}` };
}

function requireRehearsalWriter(config: ProtectedMb03Environment) {
    const { PBOS_REHEARSAL_WRITER_GRANT_JSON: writerGrant, PBOS_REHEARSAL_WRITER_BOT_ID: bot } = config;
    if (!writerGrant?.trim() || Buffer.byteLength(writerGrant) > 65536 || !bot || !/^[1-9][0-9]*$/.test(bot) ||
        !Number.isSafeInteger(Number(bot))) throw Error("REHEARSAL_EXECUTION_SCOPE");
    return { writerGrant, writerBotId: Number(bot) };
}

export function assertRehearsalQueueAdmission(state: GenesisStateRepository, namespace: string, attemptId: string): void {
    new ProductionMissionRunner(state).assertHostedDisposableAdmission({
        systemId: MB03_PROTECTED_PACKAGE_BINDINGS.systemId,
        repository: PLAYBOOK_REMOTE_REPOSITORY,
        authorizationArtifactId: `hosted-approval:${attemptId}`
    }, { namespace, attemptId, missionId: REHEARSAL_MISSION });
}

export function pinRehearsalStateSeed(seedStateSha256: string, mounted: Buffer, routed: GenerationObject): GenerationObject {
    if (createHash("sha256").update(mounted).digest("hex") !== seedStateSha256) throw Error("REHEARSAL_STATE_SEED_MISMATCH");
    const { generation: initialGeneration, bytes: initialBytes } = routed.read();
    if (!Buffer.from(initialBytes, "utf8").equals(mounted)) throw Error("REHEARSAL_STATE_MOUNT_MISMATCH");
    let committed = false;
    return {
        read() {
            const observed = routed.read();
            if (!committed && (observed.generation !== initialGeneration || observed.bytes !== initialBytes)) {
                throw Error("REHEARSAL_STATE_SEED_CHANGED");
            }
            return observed;
        },
        replace(generation, bytes) {
            if (!committed && generation !== initialGeneration) throw Error("REHEARSAL_STATE_SEED_CHANGED");
            routed.replace(generation, bytes);
            committed = true;
        }
    };
}

export type ProtectedMb03FileCategory =
    | "operator-public-key" | "provider-public-key" | "provider-signing-key"
    | "mission-input" | "disposable-state" | "forward-decision" | "forward-rehearsal";

export function protectedMb03FileBoundaryCode(
    category: ProtectedMb03FileCategory, condition: string
): string {
    return `MB03_FILE_BOUNDARY:${category}:${condition}`;
}

export function allowsManagedSecretAlias(path: string, canonicalParent: string): boolean {
    // Only the exact platform /var/run -> /run spelling is trusted.
    // Prefix-only checks could accidentally permit other nested redirects.
    return path.startsWith("/var/run/secrets/mb03/") &&
        canonicalParent === dirname(path).replace(/^\/var\/run\//, "/run/");
}

/** Require immutable review inputs; no file creation, symlink or credential output. */
export function readProtectedMb03File(
    path: string, maximum: number, category: ProtectedMb03FileCategory
): Buffer {
    const full = resolve(path), parent = dirname(full);
    let meta;
    try {
        meta = lstatSync(full);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
            throw new Error(protectedMb03FileBoundaryCode(category, "missing"));
        }
        throw new Error(protectedMb03FileBoundaryCode(category, "stat-failed"));
    }
    try {
        const canonicalParent = realpathSync(parent);
        const managedSecretAlias = allowsManagedSecretAlias(full, canonicalParent);
        if (canonicalParent !== parent && !managedSecretAlias) {
            throw new Error(protectedMb03FileBoundaryCode(category, "parent-redirected"));
        }
        const canonicalFull = realpathSync(full);
        if (canonicalFull !== full &&
            !(managedSecretAlias && canonicalFull === full.replace(/^\/var\/run\//, "/run/"))) {
            throw new Error(protectedMb03FileBoundaryCode(category, "redirected"));
        }
    } catch (error) {
        if (error instanceof Error && error.message.startsWith("MB03_FILE_BOUNDARY:")) throw error;
        throw new Error(protectedMb03FileBoundaryCode(category, "realpath-failed"));
    }
    if (meta.isSymbolicLink()) throw new Error(protectedMb03FileBoundaryCode(category, "symlink"));
    if (!meta.isFile()) throw new Error(protectedMb03FileBoundaryCode(category, "not-regular"));
    if (meta.size < 1) throw new Error(protectedMb03FileBoundaryCode(category, "empty"));
    if (meta.size > maximum) throw new Error(protectedMb03FileBoundaryCode(category, "oversized"));
    if ((meta.mode & 0o077) !== 0) throw new Error(protectedMb03FileBoundaryCode(category, "exposed-permissions"));
    if ((meta.mode & 0o400) === 0) throw new Error(protectedMb03FileBoundaryCode(category, "unreadable"));
    try {
        return readFileSync(full);
    } catch {
        // Never propagate a filesystem exception containing the protected path.
        throw new Error(protectedMb03FileBoundaryCode(category, "unreadable"));
    }
}

function readPublicKeyForReadiness(path: string, envName: string, env: NodeJS.ProcessEnv, verifyOnly: boolean): string {
    const fromSecretEnv = verifyOnly ? env[envName]?.trim() : undefined;
    return fromSecretEnv || readProtectedMb03File(path, 16_384,
        envName === "PBOS_APPROVAL_PUBLIC_KEY_PEM" ? "operator-public-key" : "provider-public-key").toString("utf8");
}

export async function googleRuntimeIdentity(expected: string, env: NodeJS.ProcessEnv,
    verifyOnly = false): Promise<boolean> {
    const expectedJob = verifyOnly ? CANONICAL_READINESS_JOB : CANONICAL_WORKER_JOB;
    if (env.CLOUD_RUN_JOB !== expectedJob) return false;
    return serviceAccountMatches(expected);
}

async function serviceAccountMatches(expected: string): Promise<boolean> {
    return metadataMatches("instance/service-accounts/default/email", expected);
}

async function metadataMatches(path: string, expected: string): Promise<boolean> {
    try {
        const response = await fetch(
            "http://metadata.google.internal/computeMetadata/v1/" + path,
            { headers: { "Metadata-Flavor": "Google" }, signal: AbortSignal.timeout(4000), redirect: "error" }
        );
        return response.ok && response.headers.get("metadata-flavor") === "Google" &&
            (await response.text()).trim() === expected;
    } catch { return false; }
}

function isRehearsalFile(file: ProtectedPlaybookMissionFile | ProtectedRehearsalFile): file is ProtectedRehearsalFile {
    return file.approval?.payload?.schema === "pbos.hosted-disposable-rehearsal.v1";
}

const { googleAccessToken }: { googleAccessToken: (signal: AbortSignal) => Promise<string> } =
    require("../genesis-state/gcs-state-request.cjs");

function sanitizedFailure(error: unknown): string {
    const raw = error instanceof Error ? error.message : String(error);
    return raw
        .replace(/postgres(?:ql)?:\/\/[^\s'\"]+/gi, "postgresql://[REDACTED]")
        .replace(/Bearer\s+[^\s'\"]+/gi, "Bearer [REDACTED]")
        .replace(/(password|token|secret|credential)(\s*[=:]\s*)[^\s'\"]+/gi, "$1$2[REDACTED]")
        .slice(0, 500);
}

function hostedEvidence(directory: string | undefined) {
    if (directory !== "/var/lib/pbos-evidence") throw new Error("Unexpected evidence mount.");
    return new GcsHostedEvidence(directory, googleAccessToken, fetch);
}

async function verifyProbeIdentity(env: NodeJS.ProcessEnv, readinessJob = false) {
    const identity = "pbos-mb03-playbook-codex@pbos-genesis-staging.iam.gserviceaccount.com";
    if (env.PBOS_MISSION_EXECUTION_APPROVED !== "false" ||
        env.PBOS_EXPECTED_RUNTIME_SERVICE_ACCOUNT !== identity || !await googleRuntimeIdentity(identity, env, readinessJob)) {
        throw new Error("MB03_PROBE_IDENTITY: staging job, service account or execution-disabled setting rejected.");
    }
}

/** Boot-only staging check. Resolve the numbered secret only after validating the task and target. */
export async function verifyWorkerImageBoot(env: NodeJS.ProcessEnv) {
    const image = "vcr.vercel.com/pbos-genesis/the-playbook/pbos-mb03-playbook-worker@sha256:16f0f932bf78ae440ba00f5e1541bfa056740fe6b7013886e1bc1131f5572e95";
    const teamId = "team_uEIqx3HHy04a9D2ePf3NwRdl";
    const projectId = "prj_1zGe3VEqWFxaBgxRfKYPI9hafyg9";
    if (env.PBOS_PLAYBOOK_IMAGE !== image || env.PBOS_VERCEL_SANDBOX_TEAM_ID !== teamId ||
        env.PBOS_VERCEL_SANDBOX_PROJECT_ID !== projectId || env.PBOS_VERCEL_SANDBOX_TOKEN !== undefined ||
        env.PBOS_RECOVERY_APPROVAL_JSON !== undefined || env.CLOUD_RUN_TASK_INDEX !== "0" ||
        env.CLOUD_RUN_TASK_COUNT !== "1" || env.CLOUD_RUN_TASK_ATTEMPT !== "0" ||
        !/^pbos-mb03-playbook-readiness-[a-z0-9-]+$/.test(env.CLOUD_RUN_EXECUTION ?? "")) throw Error("BOOT_PROBE_BINDING");
    await verifyProbeIdentity(env, true);
    const resource = "projects/211508256780/secrets/mb03-vercel-sandbox-token/versions/1";
    const signal = AbortSignal.timeout(8000);
    const bearer = await googleAccessToken(signal);
    const response = await fetch(`https://secretmanager.googleapis.com/v1/${resource}:access`, {
        headers: { authorization: "Bearer " + bearer }, redirect: "error", signal
    });
    if (!response.ok) throw Error(`BOOT_PROBE_SECRET_HTTP_${response.status}`);
    const record = await response.json().catch(() => { throw Error("BOOT_PROBE_SECRET_FORMAT"); });
    if (!record || typeof record !== "object" || !("name" in record) || record.name !== resource)
        throw Error("BOOT_PROBE_SECRET_VERSION");
    const payload = "payload" in record && record.payload;
    const data = payload && typeof payload === "object" && "data" in payload && payload.data;
    if (typeof data !== "string" || !data.length || data.length > 8192) throw Error("BOOT_PROBE_SECRET_FORMAT");
    const bytes = Buffer.from(data, "base64");
    const token = bytes.toString("utf8");
    if (bytes.toString("base64") !== data || !/^[!-~]+$/.test(token)) throw Error("BOOT_PROBE_SECRET_FORMAT");
    const receipt = await probeVercelWorkerBoot({ token, image, teamId, projectId }, AbortSignal.timeout(90_000));
    return { status: "WORKER_IMAGE_BOOT_VERIFIED", execution: env.CLOUD_RUN_EXECUTION, teamId, projectId,
        ...receipt, secretVersion: 1, missionExecuted: false };
}

/** Authenticate the injected grant from inside the staging readiness task. Discard the writer client. */
export async function verifyRecoveryWriterGrant(env: NodeJS.ProcessEnv) {
    if (env.PBOS_PLAYBOOK_SOURCE_SHA !== interruptedPlan.commit || env.PBOS_RECOVERY_APPROVAL_JSON !== undefined ||
        env.CLOUD_RUN_TASK_INDEX !== "0" || env.CLOUD_RUN_TASK_COUNT !== "1" || env.CLOUD_RUN_TASK_ATTEMPT !== "0" ||
        !env.CLOUD_RUN_EXECUTION?.startsWith(CANONICAL_READINESS_JOB + "-") ||
        !/^[a-z0-9-]{1,63}$/.test(env.CLOUD_RUN_EXECUTION)) throw Error("WRITER_PROBE_BINDING");
    await verifyProbeIdentity(env, true);
    try {
        await GitHubAppPlaybookPrApi.fromRecoveryWriterGrant(env.PBOS_GITHUB_APP_WRITER_GRANT_JSON ?? "",
            new Date(Date.now() + 15 * 60_000).toISOString());
    } catch (error) {
        const reason = error instanceof Error ? error.message : "";
        if (/^(RECOVERY_WRITER_(GRANT|REPOSITORY)|GitHub App API GET [45][0-9]{2})$/.test(reason)) throw Error(reason);
        throw Error("WRITER_PROBE_GITHUB_RESPONSE");
    }
    return { status: "RECOVERY_WRITER_GRANT_VERIFIED", execution: env.CLOUD_RUN_EXECUTION,
        missionId: interruptedPlan.missionId, sourceSha: interruptedPlan.commit, repository: interruptedPlan.repository,
        missionExecutionAuthorized: false };
}

export async function verifyMission001JournalRead(env: NodeJS.ProcessEnv) {
    if (env.PBOS_DISPATCH_JOURNAL_BUCKET !== JOURNAL_BUCKET ||
        env.PBOS_PLAYBOOK_SOURCE_SHA !== interruptedPlan.commit) throw Error("RECOVERY_JOURNAL_BINDING");
    await verifyProbeIdentity(env, true);
    await new GcsRemoteDispatchJournal(JOURNAL_BUCKET, googleAccessToken).verifyReservationReadBoundary(
        interruptedPlan.repository, interruptedPlan.missionId, AbortSignal.timeout(10_000));
    return { status: "MISSION_001_JOURNAL_READ_VERIFIED", missionId: interruptedPlan.missionId,
        reservationHttp: 404, siblingHttp: 403, missionExecutionAuthorized: false };
}

// Storage probes may use the dedicated rehearsal job without granting execution authority.
async function verifyStorageProbeIdentity(env: NodeJS.ProcessEnv) {
    if (env.CLOUD_RUN_JOB !== process.env.CLOUD_RUN_JOB ||
        env.PBOS_REHEARSAL_STORAGE_ID !== process.env.PBOS_REHEARSAL_STORAGE_ID)
        throw Error("STATE_STORAGE_BINDING");
    storageRoutes(env);
    if (env.CLOUD_RUN_JOB !== rehearsalJob) return verifyProbeIdentity(env);
    const identity = "pbos-mb03-playbook-codex@pbos-genesis-staging.iam.gserviceaccount.com";
    if (env.PBOS_MISSION_EXECUTION_APPROVED !== "false" || env.PBOS_EXPECTED_RUNTIME_SERVICE_ACCOUNT !== identity ||
        env.CLOUD_RUN_TASK_COUNT !== "1" || env.CLOUD_RUN_TASK_INDEX !== "0" || env.CLOUD_RUN_TASK_ATTEMPT !== "0" ||
        !await serviceAccountMatches(identity)) throw Error("MB03_PROBE_IDENTITY: disposable storage probe rejected.");
}

export async function verifyStateWriter(env: NodeJS.ProcessEnv) {
    await verifyStorageProbeIdentity(env);
    return probeDisposableWriter(await googleAccessToken(AbortSignal.timeout(4000)));
}

export async function verifyEvidenceMount(env: NodeJS.ProcessEnv) {
    await verifyStorageProbeIdentity(env);
    const evidenceDigest = await hostedEvidence(env.PBOS_EVIDENCE_DIRECTORY).preserve({
        schema: "pbos.mb03.synthetic-evidence-probe.v1", execution: env.CLOUD_RUN_EXECUTION
    });
    return { status: "EVIDENCE_MOUNT_VERIFIED", evidenceDigest, missionExecutionAuthorized: false };
}

/** Read externally supplied documents without treating them as observations.
 * The observer separately reconstructs deployment, source and history before
 * dispatchProtectedForwardContinuation can admit this exact signed decision.
 */
export function readProtectedForwardInputs(env: NodeJS.ProcessEnv, operatorPublicKey: string) {
    assertForwardCustodianKey(operatorPublicKey);
    const raw = env.PBOS_RECOVERY_APPROVAL_JSON;
    const nonce = env.PBOS_SUCCESSOR_OWNER_NONCE;
    const decisionFile = env.PBOS_FORWARD_DECISION_FILE;
    const rehearsalFile = env.PBOS_FORWARD_REHEARSAL_FILE;
    const imageBuildRunId = env.PBOS_FORWARD_IMAGE_BUILD_RUN_ID;
    const githubReadToken = env.PBOS_FORWARD_GITHUB_READ_TOKEN;
    if (!raw || Buffer.byteLength(raw) > 8192 || !nonce || !decisionFile || !rehearsalFile ||
        !imageBuildRunId || !/^[1-9][0-9]*$/.test(imageBuildRunId) ||
        !githubReadToken || /\s/.test(githubReadToken) || Buffer.byteLength(githubReadToken) > 16384)
        throw Error("FORWARD_CONTROLLER_INPUTS");
    const approval: SignedForwardContinuationApproval = JSON.parse(raw);
    const decisionBytes = readProtectedMb03File(decisionFile, 1024 * 1024, "forward-decision");
    let supplied: ReturnType<typeof constructForwardDeploymentDecision>;
    try { supplied = validateForwardDecisionDocument(JSON.parse(decisionBytes.toString("utf8"))); }
    catch { throw Error("FORWARD_CONTROLLER_AUTHORITY"); }
    if (supplied.decision.nonce !== nonce ||
        approval?.payload?.nonce !== nonce ||
        !verifyForwardContinuationApproval(approval, successorLineage, operatorPublicKey,
            new Date(), supplied.decisionSha256)) throw Error("FORWARD_CONTROLLER_AUTHORITY");
    expectedForwardClaim(nonce, supplied.decisionSha256);
    const rehearsalPacket: unknown = JSON.parse(
        readProtectedMb03File(rehearsalFile, 8 * 1024 * 1024, "forward-rehearsal").toString("utf8"));
    return {approval, nonce, supplied, rehearsalPacket, imageBuildRunId, githubReadToken};
}

// Before staging private material, verify the signed public envelope with the pinned
// operator public key. This cannot grant a worker permit or replace live observation.
function requireForwardExecution(env:NodeJS.ProcessEnv) {
    if (!Object.hasOwn(env, "PBOS_MISSION_EXECUTION_APPROVED") || env.PBOS_MISSION_EXECUTION_APPROVED !== "true" ||
        env.CLOUD_RUN_JOB !== CANONICAL_WORKER_JOB || !isNewTerminalExecution(env.CLOUD_RUN_EXECUTION ?? "") ||
        env.CLOUD_RUN_TASK_COUNT !== "1" || env.CLOUD_RUN_TASK_INDEX !== "0" || env.CLOUD_RUN_TASK_ATTEMPT !== "0" ||
        env.PBOS_EXPECTED_RUNTIME_SERVICE_ACCOUNT !== a1Controller.serviceAccount ||
        env.PBOS_APPROVAL_PUBLIC_KEY_SHA256 !== recoveryKeyFingerprint ||
        env.PBOS_APPROVAL_PUBLIC_KEY_FILE !== "/var/lib/pbos-private/operator-public.pem" ||
        Object.keys(env).some(name => name.startsWith("PBOS_REHEARSAL_")))
        throw Error("FORWARD_EXECUTION_NOT_AUTHORIZED");
}

export async function preflightForwardReference(env:NodeJS.ProcessEnv,readOperator:()=>string) {
    requireForwardExecution(env);
    if (env.PBOS_RECOVERY_APPROVAL_JSON!==undefined || env.PBOS_GITHUB_APP_WRITER_GRANT_JSON!==undefined ||
        env.PBOS_VERCEL_SANDBOX_TOKEN!==undefined || !env.PBOS_FORWARD_APPROVAL_REF ||
        env.CLOUD_RUN_EXECUTION===forwardCandidate.latestExecution) throw Error("A1_FORWARD_ENVIRONMENT");
    requireA1Trust();
    const raw=await readForwardApproval(env.PBOS_FORWARD_APPROVAL_REF,googleAccessToken);
    return preflightProtectedForward({...env,PBOS_RECOVERY_APPROVAL_JSON:raw},readOperator);
}

export function preflightProtectedForward(env: NodeJS.ProcessEnv, readOperator: () => string) {
    requireForwardExecution(env);
    const forward = readProtectedForwardInputs(env, readOperator());
    const {packet, receiptSha256} = inspectForwardRehearsal(forward.rehearsalPacket);
    const {decision} = forward.supplied;
    if (decision.deployment.jobGeneration !== a1Controller.armedGeneration ||
        decision.deployment.controllerIdentity !== env.PBOS_EXPECTED_RUNTIME_SERVICE_ACCOUNT ||
        !isDeepStrictEqual(packet.receipt.plannedDeployment, decision.deployment) ||
        env.CLOUD_RUN_EXECUTION === decision.latestExecution ||
        receiptSha256 !== decision.rehearsalReceiptSha256 || packet.reviewComment !== decision.rehearsalReviewComment)
        throw Error("FORWARD_CONTROLLER_BINDING");
    forwardDecisions(forward.approval);
    requireA1Trust();
    return forward;
}

export async function assertProtectedForwardDurableLineage(db: NeonLeaseSql): Promise<void> {
    const d = terminalReview.decision;
    const existing = await db.query(
        `SELECT (SELECT count(DISTINCT nonce) FROM pbos_runner.mission_approval_nonce
            WHERE nonce IN ($1::uuid, $3::uuid, $5::uuid) AND mission_id=$2 AND repository=$4) = 3 AS consumed,
         NOT EXISTS(SELECT 1 FROM pbos_runner.mission_checkpoint WHERE mission_id=$2) AS clear`,
        [interruptedPlan.nonce, d.missionId, d.predecessorNonce, d.repository, forwardCandidate.spentNonce]);
    if (existing.rows.length !== 1 || existing.rows[0].consumed !== true || existing.rows[0].clear !== true)
        throw Error("FORWARD_NEON_LINEAGE");
}

/** Each forward database operation receives its own deadline, including readiness and lineage reads. */
export function protectedControllerDatabase(
    sql: NeonQueryFunction<false, true>,
    {readOnly, forwardContinuation}: {readOnly: boolean; forwardContinuation: boolean}
): NeonLeaseSql {
    return {
        async query<T extends Record<string, unknown>>(query: string, params: readonly unknown[]) {
            // A constructor-level signal would expire before later lease and checkpoint operations.
            // Historical modes retain their existing request options and behavior.
            const options = forwardContinuation ? {fetchOptions: {signal: AbortSignal.timeout(15_000)}} : undefined;
            const result = readOnly
                ? (await sql.transaction(tx => [tx.query(query, [...params])], {readOnly: true, ...options}))[0]
                : await sql.query(query, [...params], options);
            return {rows: result.rows as T[]};
        }
    };
}

export async function runProtectedMb03PlaybookCodex(
    env: NodeJS.ProcessEnv = process.env,
    mode: boolean | "inspect-plan-ready" | "verify-recovery-package" | "recover-plan-ready" |
        "terminal-successor" | "forward-continuation" | "disposable-rehearsal" | "verify-rehearsal-bindings" = false
): Promise<Readonly<Record<string, unknown>>> {
    const checkedForward = mode === "forward-continuation" ? await preflightForwardReference(env, () =>
        readPublicKeyForReadiness(env.PBOS_APPROVAL_PUBLIC_KEY_FILE!, "PBOS_APPROVAL_PUBLIC_KEY_PEM", env, false)) : undefined;
    const startedAt = Date.now();
    const verifyOnly = mode !== false && mode !== "recover-plan-ready" && mode !== "terminal-successor" && mode !== "forward-continuation" && mode !== "disposable-rehearsal";
    const rehearsalMode = mode === "disposable-rehearsal" || mode === "verify-rehearsal-bindings";
    const ackDrill = env.PBOS_REHEARSAL_DRAFT_ACK_DRILL;
    if (ackDrill !== undefined && (mode !== "disposable-rehearsal" || ackDrill !== "withhold-one-create-response")) {
        throw Error("Draft acknowledgment drill requires the disposable rehearsal execution mode");
    }
    const config = requireProtectedMb03Environment(env, verifyOnly, rehearsalMode, !!checkedForward);
    const rehearsal = rehearsalMode ? requireRehearsalSettings(config, verifyOnly) : undefined;
    const deferred = mode === "disposable-rehearsal" && a1Mode(rehearsal?.nonce) !== undefined;
    let rehearsalWriter = mode === "disposable-rehearsal" && !deferred ? requireRehearsalWriter(config) : undefined;
    const writerBotId = deferred && config.PBOS_REHEARSAL_WRITER_BOT_ID === "365019426" ? 365019426 : rehearsalWriter?.writerBotId;
    const verifyHost = async () => rehearsal ? await metadataMatches("project/project-id", STAGING_PROJECT) &&
        await serviceAccountMatches(config.PBOS_EXPECTED_RUNTIME_SERVICE_ACCOUNT)
        : googleRuntimeIdentity(config.PBOS_EXPECTED_RUNTIME_SERVICE_ACCOUNT, env, verifyOnly);
    if (!await verifyHost()) {
        throw new Error("Protected Cloud Run worker identity is not attested.");
    }
    let a1: Awaited<ReturnType<typeof enterMission001>> | undefined;
    let a1Custody: {manifestSha256: string; packageSha256: string; credentialRefsSha256: string} | undefined;
    const mutationGuard = {
        proof() { if (!a1) throw Error("A1_MUTATION_GUARD"); return a1.mutationProof(); },
        stop() { a1?.stop(); }
    };
    const dispatchJournal = new GcsRemoteDispatchJournal(config.PBOS_DISPATCH_JOURNAL_BUCKET, googleAccessToken, fetch,
        mode === "disposable-rehearsal" || checkedForward ? async () => !!a1 && await a1.workerCurrent() : undefined,
        mode === "disposable-rehearsal" || checkedForward ? data => reserveA1Journal(data, mutationGuard) : undefined);
    await dispatchJournal.verifyProtection(AbortSignal.timeout(5000));
    if (mode === "disposable-rehearsal") requireA1Trust();
    const operatorPublicKey = readPublicKeyForReadiness(
        config.PBOS_APPROVAL_PUBLIC_KEY_FILE, "PBOS_APPROVAL_PUBLIC_KEY_PEM", env, verifyOnly);
    const providerPublicKey = readPublicKeyForReadiness(
        config.PBOS_PROVIDER_PUBLIC_KEY_FILE, "PBOS_PROVIDER_PUBLIC_KEY_PEM", env, verifyOnly);
    if (ed25519PublicPemFingerprint(operatorPublicKey) !== config.PBOS_APPROVAL_PUBLIC_KEY_SHA256 ||
        ed25519PublicPemFingerprint(providerPublicKey) !== config.PBOS_PROVIDER_PUBLIC_KEY_SHA256 ||
        config.PBOS_APPROVAL_PUBLIC_KEY_SHA256 === config.PBOS_PROVIDER_PUBLIC_KEY_SHA256) {
        throw new Error("Independently pinned operator and provider public keys are invalid or reused.");
    }
    let mission: ProtectedPlaybookMissionFile | ProtectedRehearsalFile | undefined;
    let packageSha: string | undefined;
    if (!verifyOnly) {
        const packageBytes = readProtectedMb03File(config.PBOS_MISSION_INPUT_FILE, 1024 * 1024, "mission-input");
        packageSha = createHash("sha256").update(packageBytes).digest("hex");
        mission = JSON.parse(packageBytes.toString("utf8"));
        if (!mission || typeof mission !== "object" || !mission.target ||
            mission.request?.commit !== config.PBOS_PLAYBOOK_SOURCE_SHA ||
            mission.approval?.payload?.commit !== config.PBOS_PLAYBOOK_SOURCE_SHA) {
            throw new Error("Protected mission envelope is missing or differs from the Playbook image source.");
        }
        if (rehearsal) {
            if (!writerBotId || !isRehearsalFile(mission)) throw Error("REHEARSAL_SIGNED_SCOPE");
            validateProtectedRehearsalFile(mission, {
                storageId: rehearsal.nonce, ackDrill: Boolean(ackDrill), writerBotId, publicKeyPem: operatorPublicKey
            }, new Date(startedAt));
        } else if (isRehearsalFile(mission)) {
            throw Error("REHEARSAL_AUTHORITY_ON_MISSION_PATH");
        }
    }

    // The private writable state must exist. Neither the observer nor this
    // entrypoint is allowed to initialize or silently recover Genesis.
    const mountedState = readProtectedMb03File(config.PBOS_DISPOSABLE_STATE_FILE, 32 * 1024 * 1024, "disposable-state");
    const readOnlyState = verifyOnly || mode === "terminal-successor" || mode === "forward-continuation";
    let routedState = rehearsal || !readOnlyState ? disposableStateObject(config.PBOS_DISPOSABLE_STATE_FILE, mutationGuard) : undefined;
    if (rehearsal) {
        if (!routedState) throw Error("REHEARSAL_STATE_MOUNT_MISMATCH");
        routedState = pinRehearsalStateSeed(rehearsal.seedStateSha256, mountedState, routedState);
    }
    const state = new GenesisStateRepository(config.PBOS_DISPOSABLE_STATE_FILE, config.PBOS_STATE_NAMESPACE,
        // Readiness inspects the mount. The mission writer fences the same staging
        // object directly; GCSFuse cannot supply the POSIX lock/rename contract.
        { readOnlyRemote: readOnlyState, managedRemote: !readOnlyState, versionedObject: readOnlyState ? undefined : routedState,
            readOnlySnapshot: rehearsal && verifyOnly ? mountedState.toString("utf8") : undefined });
    state.assertDisposableAuthority(config.PBOS_DISPOSABLE_AUTHORITY_ID);
    const runtime = new ProductionRuntimeService(state);
    if (!runtime.verifyIntegrity().valid) throw new Error("Disposable state integrity failed.");
    if (rehearsal && verifyOnly) {
        assertRehearsalQueueAdmission(state, config.PBOS_STATE_NAMESPACE, rehearsal.nonce);
    }

    // Observe independently: the sealed canonical snapshot is NEVER the
    // mutation store. This proves read-only lineage, not runtime approval.
    const canonical = inspectSealedAdmissionSnapshot(
        config.PBOS_OBSERVATION_HOME, config.PBOS_OBSERVATION_KEY_FILE,
        config.PBOS_EXPECTED_STATE_SET_SHA256
    );
    if (canonical.status !== "INSPECTED" || !canonical.operatorAuthenticated ||
        canonical.integrityValid !== true || canonical.stateFilesUnchanged !== true ||
        canonical.activeRuns !== 0 || canonical.activeLeases !== 0) {
        throw new Error("Sealed canonical observation is not independently ready.");
    }
    const canon = await verifyPpsCanon(config.PBOS_PPS_DIRECTORY, config.PBOS_PPS_MANIFEST_SHA256);
    if (!canon.valid) throw new Error("The reviewed Playbook PPS Canon is invalid.");

    // Read-only database readiness must succeed before the nonce or lease
    // can ever be written. No in-memory fallback is available.
    const sql = neon(config.PBOS_DATABASE_URL, { fullResults: true });
    const readOnlyDb = protectedControllerDatabase(sql, {readOnly: true, forwardContinuation: mode === "forward-continuation"});
    const neonVerified = rehearsal
        ? await verifyHostedNeonRehearsalReadiness(readOnlyDb, rehearsal.neonDatabase, config.PBOS_EXPECTED_NEON_ROLE, rehearsal.cleanNeonIdentity)
        : await verifyHostedNeonReadiness(readOnlyDb, HOSTED_NEON_DATABASE, config.PBOS_EXPECTED_NEON_ROLE);
    if (!neonVerified) {
        throw new Error("Protected Neon worker catalog or role is unavailable.");
    }
    if (rehearsal && verifyOnly) {
        const durableState = new NeonDisposableGenesisState(readOnlyDb, config.PBOS_STATE_NAMESPACE);
        if (!await durableState.matchesBinding(config.PBOS_EXPECTED_STATE_SET_SHA256, config.PBOS_DISPOSABLE_AUTHORITY_ID)) {
            throw Error("REHEARSAL_NEON_STATE_BINDING");
        }
        return {
            schema: "pbos.mb03.rehearsal-bindings.v1", status: "REHEARSAL_BINDINGS_VERIFIED",
            execution: rehearsal.execution, attemptNonce: rehearsal.nonce, stateNamespace: config.PBOS_STATE_NAMESPACE,
            sourceSha: config.PBOS_PLAYBOOK_SOURCE_SHA, workerImage: config.PBOS_PLAYBOOK_IMAGE, seedStateSha256: rehearsal.seedStateSha256,
            ...rehearsal.neonEvidence, journalProtectionVerified: true, rehearsalQueueHeadVerified: true,
            rehearsalExecutionAuthorized: false, missionExecutionAuthorized: false
        };
    }
    if (mode === "inspect-plan-ready" || mode === "verify-recovery-package") {
        if (config.PBOS_PLAYBOOK_SOURCE_SHA !== interruptedPlan.commit ||
            config.PBOS_MISSION_EXECUTION_APPROVED !== "false") throw Error("RECOVERY_INSPECTION_BINDING");
        const { stateRequest } = require("../genesis-state/gcs-state-request.cjs");
        const observed = await inspectHostedPlanReady({ accessToken: googleAccessToken, db: readOnlyDb, journal: dispatchJournal,
            readPinnedPair: async pin => stateRequest({ object: "synthetic/genesis-state.json", op: "inspect-recovery",
                generation: pin.stateGeneration, recovery: pin, token: await googleAccessToken(AbortSignal.timeout(4000)) }) },
            undefined, mode === "verify-recovery-package" ? async run => {
                if (config.PBOS_APPROVAL_PUBLIC_KEY_SHA256 !== recoveryPreview().operatorPublicKeySha256)
                    throw Error("RECOVERY_OPERATOR_KEY_PIN");
                if (env.PBOS_MISSION_INPUT_FILE !== "/var/lib/pbos-missions/mission.json")
                    throw Error("RECOVERY_ORIGINAL_PACKAGE_BINDING");
                if (!env.PBOS_GITHUB_APP_INSTALLATION_TOKEN?.trim()) throw Error("RECOVERY_GITHUB_INSTALLATION_BINDING");
                const raw = readProtectedMb03File(env.PBOS_MISSION_INPUT_FILE, 1024 * 1024, "mission-input");
                let original: ProtectedPlaybookMissionFile;
                try { original = JSON.parse(raw.toString("utf8")); }
                catch { throw Error("RECOVERY_ORIGINAL_PACKAGE_JSON"); }
                await inspectOriginalRecoveryPackage(original, run, operatorPublicKey,
                    new GitHubAppPlaybookPrApi(env.PBOS_GITHUB_APP_INSTALLATION_TOKEN));
            } : undefined);
        if (mode === "inspect-plan-ready") return observed;
        return { ...observed, status: "RECOVERY_PACKAGE_OBSERVED", publicationBase: recoveryPreview().publicationBase,
            scopeDigest: recoveryPreview().scopeDigest, currentApprovalVerified: false };
    }
    if (verifyOnly) {
        return {
            schema: "pbos.mb03.protected-bindings.v1",
            status: "READY_FOR_SEPARATE_SIGNED_APPROVAL",
            missionExecutionAuthorized: false,
            sourceSha: config.PBOS_PLAYBOOK_SOURCE_SHA,
            stateNamespace: config.PBOS_STATE_NAMESPACE,
            neonRole: config.PBOS_EXPECTED_NEON_ROLE,
            journalProtectionVerified: true,
            operatorPublicKeySha256: config.PBOS_APPROVAL_PUBLIC_KEY_SHA256,
            providerPublicKeySha256: config.PBOS_PROVIDER_PUBLIC_KEY_SHA256
        };
    }
    if (mode === "disposable-rehearsal") {
        if (!rehearsal || !packageSha || !mission || !isRehearsalFile(mission) ||
            !deferred || !matchesA1Mode(rehearsal.nonce, Boolean(ackDrill)) || writerBotId !== 365019426) throw Error("A1_SCOPE");
        assertRehearsalQueueAdmission(state, config.PBOS_STATE_NAMESPACE, rehearsal.nonce);
        const durable = new NeonDisposableGenesisState(readOnlyDb, config.PBOS_STATE_NAMESPACE);
        if (!await durable.matchesBinding(config.PBOS_EXPECTED_STATE_SET_SHA256, config.PBOS_DISPOSABLE_AUTHORITY_ID))
            throw Error("REHEARSAL_NEON_STATE_BINDING");
        // Bound each request separately. A timed-out entry is never retried.
        const admissionDb: NeonLeaseSql = {
            async query<T extends Record<string, unknown>>(query: string, params: readonly unknown[]) {
                const result = await sql.query(rehearsalSql(query), [...params], {fetchOptions:{signal:AbortSignal.timeout(4000)}});
                return {rows: result.rows as T[]};
            }
        };
        const manifestSha256 = mission.approval.payload.a1ManifestSha256;
        if (!manifestSha256) throw Error("A1_SCOPE");
        a1 = await enterMission001(admissionDb, {
            attempt: rehearsal.nonce, execution: rehearsal.executionName, packageSha,
            manifest: manifestSha256,
            expiresAt: mission.approval.payload.expiresAt
        });
        const credentials=await resolveRuntimeCredentials(a1,Date.parse(mission.approval.payload.expiresAt),googleAccessToken);
        a1Custody = {manifestSha256, packageSha256: packageSha, credentialRefsSha256: credentials.credentialRefsSha256};
        config.PBOS_VERCEL_SANDBOX_TOKEN=credentials.sandbox;
        rehearsalWriter={writerGrant:credentials.writerGrant,writerBotId};
    }
    let forwardWriter:string|undefined;
    if (checkedForward) {
        const {approval,nonce,supplied,githubReadToken}=checkedForward;
        if (!mission || isRehearsalFile(mission) || mission.approval.payload.nonce!==interruptedPlan.nonce ||
            config.PBOS_MISSION_INPUT_FILE!=="/var/lib/pbos-missions/mission.json" ||
            config.PBOS_DISPOSABLE_STATE_FILE!=="/var/lib/pbos-missions/genesis-state.json" ||
            createHash("sha256").update(mountedState).digest("hex")!==terminalReview.decision.stateSha256)
            throw Error("FORWARD_CONTROLLER_BINDING");
        validateProtectedPlaybookMissionFile(mission,originalPlanReadyPublicKey(interruptedPlan,operatorPublicKey),
            new Date(mission.approval.payload.issuedAt));
        await assertProtectedForwardDurableLineage(readOnlyDb);
        await verifyForwardDecisions(approval,githubReadToken);
        // Bind the fresh signed authorization, never the historical package nonce.
        const admissionDb=await forwardAdmissionDb(env.PBOS_A1_HOST_DATABASE_URL!);
        a1=await enterMission001(admissionDb,{
            attempt:nonce,manifest:approval.payload.a1ManifestSha256!,
            packageSha:createHash("sha256").update(canonicalA1(approval)).digest("hex"),
            execution:env.CLOUD_RUN_EXECUTION!,expiresAt:approval.payload.expiresAt,
            forwardDecision:supplied.decisionSha256
        });
        const credentials=await resolveRuntimeCredentials(a1,Date.parse(approval.payload.expiresAt),googleAccessToken,fetch,true);
        forwardWriter=credentials.writerGrant;
        config.PBOS_VERCEL_SANDBOX_TOKEN=credentials.sandbox;
    }
    const providerSigningPem = env.PBOS_PROVIDER_SIGNING_KEY_PEM?.trim() ||
        readProtectedMb03File(config.PBOS_PROVIDER_SIGNING_KEY_FILE, 32_768, "provider-signing-key").toString("utf8");
    const providerSigningKey = createPrivateKey(providerSigningPem);
    if (providerSigningKey.asymmetricKeyType !== "ed25519" ||
        ed25519PublicPemFingerprint(createPublicKey(providerSigningKey).export({ type: "spki", format: "pem" }).toString()) !==
            config.PBOS_PROVIDER_PUBLIC_KEY_SHA256) {
        throw new Error("Provider signer and independently reviewed public key differ.");
    }
    const db = protectedControllerDatabase(sql, {readOnly: false, forwardContinuation: mode === "forward-continuation"});
    const composed = composeHostedNeonExecutor(db, {
        disposableNamespace: config.PBOS_STATE_NAMESPACE,
        trustedPublicKeyPem: operatorPublicKey,
        expectedStatePin: config.PBOS_EXPECTED_STATE_SET_SHA256,
        disposableAuthorityId: config.PBOS_DISPOSABLE_AUTHORITY_ID,
        verifyConstitution: async () => {
            state.assertDisposableAuthority(config.PBOS_DISPOSABLE_AUTHORITY_ID);
            return runtime.verifyIntegrity().valid &&
                (await verifyPpsCanon(config.PBOS_PPS_DIRECTORY, config.PBOS_PPS_MANIFEST_SHA256)).valid &&
                inspectSealedAdmissionSnapshot(config.PBOS_OBSERVATION_HOME,
                    config.PBOS_OBSERVATION_KEY_FILE, config.PBOS_EXPECTED_STATE_SET_SHA256).status === "INSPECTED";
        },
        verifyWorkloadIdentity: verifyHost
    });
    const policy = {
        authorityId: config.PBOS_PROVIDER_AUTHORITY_ID,
        providerId: config.PBOS_PROVIDER_ID,
        sourceSha: config.PBOS_PLAYBOOK_SOURCE_SHA,
        workerId: config.PBOS_WORKER_ID,
        image: config.PBOS_PLAYBOOK_IMAGE,
        codexBinaryDigest: config.PBOS_CODEX_BINARY_SHA256,
        model: config.PBOS_WORKER_MODEL,
        teamId: config.PBOS_VERCEL_SANDBOX_TEAM_ID,
        projectId: config.PBOS_VERCEL_SANDBOX_PROJECT_ID,
        credentials: async () => ({
            token: config.PBOS_VERCEL_SANDBOX_TOKEN,
            teamId: config.PBOS_VERCEL_SANDBOX_TEAM_ID,
            projectId: config.PBOS_VERCEL_SANDBOX_PROJECT_ID
        }),
        signer: providerSigningKey,
        playbook: mission!.target,
        dispatch: dispatchJournal,
        ...(a1 && { rehearsalCurrent: a1.workerCurrent }),
        modelLeases: new HttpsModelLeaseIssuer(config.PBOS_MODEL_ADMIN_ORIGIN, config.PBOS_MODEL_ORIGIN,
            async () => config.PBOS_MODEL_ADMIN_CREDENTIAL, a1 ? oneShotMutations : fetch)
    };
    const archive = hostedEvidence(config.PBOS_EVIDENCE_DIRECTORY);
    const admission = a1;
    const trust = {
        authorityId: policy.authorityId,
        providerId: policy.providerId,
        publicKey: createPublicKey(providerPublicKey),
        isolationProfile: new VercelPlaybookProvider(policy).isolationProfile,
        archive: admission ? {
            preserve: admission.preserve,
            readBytes: (digest: string) => archive.readBytes(digest, admission.evidenceGeneration(digest))
        } : archive,
        timeoutMs: 60_000
    };
    const worker = {
        policy,
        adapters: {
            runner: new ProductionMissionRunner(state, runtime),
            admission: a1 ? a1.guard(composed.dependencies) : composed.dependencies,
            trust,
            checkpoints: composed.checkpoints,
            sealCheckpoint: checkpointSealer(config.PBOS_CHECKPOINT_KEY_BASE64)
        }
    };
    if (!mission) throw Error("Missing protected worker input.");
    if (rehearsal) {
        if (!a1 || !a1Custody || !rehearsalWriter || !isRehearsalFile(mission) || !await a1.current()) throw Error("REHEARSAL_SIGNED_SCOPE");
        const drill = ackDrill ? rehearsalDraftAckDrill(oneShotMutations, rehearsalWriter.writerBotId, rehearsal.nonce) : undefined;
        const { sequence, draft, workerEvidenceSha256, checkpointSha256, modelBindingSha256 } = await executeHostedPlaybookCodexRehearsal(
            { ...worker, input: mission }, {
                execution: rehearsal.execution, executionStartedAt: startedAt, ackDrill: Boolean(ackDrill), ...rehearsalWriter,
                journal: policy.dispatch, modelLeases: policy.modelLeases,
                readEvidence: digest => trust.archive.readBytes(digest)
            }, undefined, drill?.transport ?? oneShotMutations);
        return { schema: "pbos.mb03.disposable-rehearsal-result.v1", status: "REHEARSAL_DRAFT_PUBLISHED",
            execution: rehearsal.execution, executionStartedAt: new Date(startedAt).toISOString(),
            attemptNonce: rehearsal.nonce, seedStateSha256: rehearsal.seedStateSha256,
            ...rehearsal.neonEvidence,
            writerBotId: rehearsalWriter.writerBotId, draft, workerEvidenceSha256, a1Custody,
            ...(drill ? {draftAckDrill: drill.evidence(draft)} : {}),
            checkpointSha256, modelBindingSha256,
            stopReason: sequence.stopReason, missionExecutionAuthorized: false, certificationGranted: false };
    }
    if (isRehearsalFile(mission)) throw Error("REHEARSAL_AUTHORITY_ON_MISSION_PATH");
    const composition = { ...worker, input: mission };
    if (mode === "forward-continuation") {
        const d = terminalReview.decision;
        if (env.CLOUD_RUN_TASK_ATTEMPT !== "0" || env.CLOUD_RUN_TASK_INDEX !== "0" || env.CLOUD_RUN_TASK_COUNT !== "1" ||
            config.PBOS_APPROVAL_PUBLIC_KEY_SHA256 !== recoveryKeyFingerprint ||
            config.PBOS_MISSION_INPUT_FILE !== "/var/lib/pbos-missions/mission.json" ||
            config.PBOS_DISPOSABLE_STATE_FILE !== "/var/lib/pbos-missions/genesis-state.json" ||
            createHash("sha256").update(mountedState).digest("hex") !== d.stateSha256 ||
            !forwardWriter || !a1 || !await a1.current()) throw Error("FORWARD_CONTROLLER_BINDING");
        if (!checkedForward) throw Error("FORWARD_CONTROLLER_AUTHORITY");
        const forward = checkedForward;
        await verifyForwardDecisions(forward.approval, forward.githubReadToken);
        if (mission.approval.payload.nonce !== interruptedPlan.nonce) throw Error("FORWARD_PACKAGE_NONCE");
        validateProtectedPlaybookMissionFile(mission, originalPlanReadyPublicKey(interruptedPlan, operatorPublicKey),
            new Date(mission.approval.payload.issuedAt));
        const github = await GitHubAppPlaybookPrApi.fromForwardWriterGrant(
            forwardWriter, forward.approval.payload.expiresAt);
        const executionName = env.CLOUD_RUN_EXECUTION ?? "";
        return dispatchProtectedForwardContinuation({composition, approval: forward.approval,
            ownerNonce: forward.nonce, github, journal: dispatchJournal, supplied: forward.supplied, executionName,
            observe: async () => {
                requireA1Trust();
                await verifyForwardDecisions(forward.approval, forward.githubReadToken);
                const stateNow = disposableStateObject(config.PBOS_DISPOSABLE_STATE_FILE).read();
                if (stateNow.generation !== d.stateGeneration ||
                    createHash("sha256").update(stateNow.bytes).digest("hex") !== d.stateSha256)
                    throw Error("FORWARD_TERMINAL_STATE_DRIFT");
                await assertProtectedForwardDurableLineage(readOnlyDb);
                return observeForwardHost({executionName, ownerNonce: forward.nonce,
                    rehearsalPacket: forward.rehearsalPacket, imageBuildRunId: forward.imageBuildRunId,
                    githubReadToken: forward.githubReadToken, googleAccessToken, signal: AbortSignal.timeout(60_000)});
            }});
    }
    if (mode === "terminal-successor") {
        const d = terminalReview.decision;
        const raw = env.PBOS_RECOVERY_APPROVAL_JSON;
        if (env.CLOUD_RUN_TASK_ATTEMPT !== "0" || env.CLOUD_RUN_TASK_INDEX !== "0" || env.CLOUD_RUN_TASK_COUNT !== "1" ||
            config.PBOS_APPROVAL_PUBLIC_KEY_SHA256 !== recoveryKeyFingerprint ||
            config.PBOS_MISSION_INPUT_FILE !== "/var/lib/pbos-missions/mission.json" ||
            config.PBOS_DISPOSABLE_STATE_FILE !== "/var/lib/pbos-missions/genesis-state.json" ||
            createHash("sha256").update(mountedState).digest("hex") !== d.stateSha256 ||
            !raw || Buffer.byteLength(raw) > 8192 || !env.PBOS_GITHUB_APP_WRITER_GRANT_JSON)
            throw Error("SUCCESSOR_CONTROLLER_BINDING");
        const approval: SignedTerminalSuccessorApproval = JSON.parse(raw);
        const nonce = env.PBOS_SUCCESSOR_OWNER_NONCE;
        if (!nonce || nonce !== approval?.payload?.nonce ||
            !verifyTerminalSuccessorApproval(approval, successorLineage, operatorPublicKey, new Date(), policyDigest))
            throw Error("SUCCESSOR_AUTHORITY_REJECTED");
        if (mission!.approval.payload.nonce !== interruptedPlan.nonce) throw Error("SUCCESSOR_PACKAGE_NONCE");
        validateProtectedPlaybookMissionFile(mission!, originalPlanReadyPublicKey(interruptedPlan, operatorPublicKey),
            new Date(mission!.approval.payload.issuedAt));
        const github = await GitHubAppPlaybookPrApi.fromRecoveryWriterGrant(env.PBOS_GITHUB_APP_WRITER_GRANT_JSON, approval.payload.expiresAt);
        const inspect = async () => {
            const current = disposableStateObject(config.PBOS_DISPOSABLE_STATE_FILE).read();
            if (current.generation !== d.stateGeneration || createHash("sha256").update(current.bytes).digest("hex") !== d.stateSha256)
                throw Error("SUCCESSOR_TERMINAL_STATE_DRIFT");
            const signal = AbortSignal.timeout(10_000);
            const name = new URL(d.reservation);
            const url = new URL("https://storage.googleapis.com/storage/v1/b/" + name.host + "/o/" + encodeURIComponent(name.pathname.slice(1)));
            url.search = new URLSearchParams({ alt: "media", ifGenerationMatch: d.reservationGeneration }).toString();
            const response = await fetch(url, { method: "GET", redirect: "error", signal,
                headers: { authorization: "Bearer " + await googleAccessToken(signal) } });
            if (!response.ok || response.headers.get("x-goog-generation") !== d.reservationGeneration ||
                !isDeepStrictEqual(await response.json(), { bindingDigest: d.reservationBinding, sourceSha: d.originalSource }))
                throw Error("SUCCESSOR_PARENT_RESERVATION_DRIFT");
            // The custodian reads both locked generations before signing. This runtime can read
            // the original object and the two unique consumed nonce rows under its existing grants.
            const existing = await readOnlyDb.query(
                `SELECT (SELECT count(nonce) FROM pbos_runner.mission_approval_nonce WHERE nonce IN ($1::uuid, $3::uuid)) = 2 AS consumed,
                 NOT EXISTS(SELECT 1 FROM pbos_runner.mission_checkpoint WHERE mission_id=$2) AS clear`, [interruptedPlan.nonce, d.missionId, d.predecessorNonce]);
            if (existing.rows.length !== 1 || existing.rows[0].consumed !== true || existing.rows[0].clear !== true)
                throw Error("SUCCESSOR_NEON_LINEAGE");
        };
        return executeTerminalSuccessor(composition, approval, nonce, github, dispatchJournal, inspect, env.CLOUD_RUN_EXECUTION ?? "");
    }
    if (mode === "recover-plan-ready") {
        const preview = recoveryPreview();
        if (env.CLOUD_RUN_TASK_ATTEMPT !== "0" || env.CLOUD_RUN_TASK_INDEX !== "0" || env.CLOUD_RUN_TASK_COUNT !== "1" ||
            config.PBOS_APPROVAL_PUBLIC_KEY_SHA256 !== preview.operatorPublicKeySha256 ||
            config.PBOS_PLAYBOOK_SOURCE_SHA !== preview.pin.commit ||
            config.PBOS_MISSION_INPUT_FILE !== "/var/lib/pbos-missions/mission.json" ||
            !env.PBOS_RECOVERY_APPROVAL_JSON || Buffer.byteLength(env.PBOS_RECOVERY_APPROVAL_JSON) > 8192 ||
            !env.PBOS_GITHUB_APP_WRITER_GRANT_JSON?.trim()) throw Error("RECOVERY_EXECUTION_BINDINGS");
        let recovery: PlanReadyRecoveryAuthorization;
        try { recovery = JSON.parse(env.PBOS_RECOVERY_APPROVAL_JSON); }
        catch { throw Error("RECOVERY_APPROVAL_FORMAT"); }
        if (!isDeepStrictEqual(recovery?.pin, preview.pin) || recovery.publicationBase !== preview.publicationBase ||
            recovery.approval?.payload?.operatorId !== preview.lineage.operatorId) throw Error("RECOVERY_APPROVAL_PIN");
        const github = await GitHubAppPlaybookPrApi.fromRecoveryWriterGrant(env.PBOS_GITHUB_APP_WRITER_GRANT_JSON, recovery.approval.payload.expiresAt);
        const { stateRequest } = require("../genesis-state/gcs-state-request.cjs");
        const params = { object: "synthetic/genesis-state.json", recovery: preview.pin, generation: preview.pin.stateGeneration };
        const token = () => googleAccessToken(AbortSignal.timeout(4000));
        const recovered = await recoverHostedPlaybookCodexMission(composition, recovery, github, async fence => {
            const handoff = await prepareHostedPlanReadyHandoff({ db: readOnlyDb, accessToken: googleAccessToken,
                journal: dispatchJournal, readPinnedPair: async () => stateRequest({ ...params, op: "inspect-recovery", token: await token() })
            }, fence, undefined, run => inspectOriginalRecoveryPackage(mission!, run, operatorPublicKey, github));
            return async guard => {
                await stateRequest({ ...params, op: "recover-reviewed", bytes: handoff.bytes, token: await token() },
                    fetch, undefined, async () => {
                        await guard();
                        if (Date.now() >= Date.parse(handoff.lease.expiresAt)) throw Error("RECOVERY_HANDOFF_EXPIRED");
                    });
            };
        });
        return { schema: "pbos.mb03.hosted-plan-ready-result.v1", runId: preview.pin.runId,
            missionId: preview.pin.missionId, draft: recovered.draft, stopReason: recovered.sequence.stopReason,
            evidenceIds: recovered.sequence.runs[0].evidenceIds, certificationGranted: false };
    }
    const result = await executeHostedPlaybookCodexMission(composition);
    return {
        schema: "pbos.mb03.hosted-playbook-codex-result.v1",
        executionKind: "REMOTE_CODEX_INDEPENDENT_REVIEW_REQUIRED",
        stopReason: result.stopReason,
        missionId: mission!.mission.missionId,
        runs: result.runs.map(run => ({
            runId: run.runId, status: run.status, evidenceIds: run.evidenceIds
        })),
        certificationGranted: false
    };
}

// Explicit executable only. No automatic dispatch during CI or import.
if (require.main === module) {
    const verifyOnly = process.argv[2] === "--verify-bindings" && process.argv.length === 3;
    const inspect = process.argv[2] === "--inspect-plan-ready" && process.argv.length === 3;
    const successor = process.argv[2] === "--terminal-successor" && process.argv.length === 3;
    const forward = process.argv[2] === "--forward-continuation" && process.argv.length === 3;
    const rehearsal = process.argv[2] === "--disposable-rehearsal" && process.argv.length === 3;
    const rehearsalBindings = process.argv[2] === "--verify-rehearsal-bindings" && process.argv.length === 3;
    const recover = process.argv[2] === "--recover-plan-ready" && process.argv.length === 3;
    const recoveryPackage = process.argv[2] === "--verify-recovery-package" && process.argv.length === 3;
    const probe = process.argv[2] === "--verify-evidence-mount" && process.argv.length === 3;
    const stateProbe = process.argv[2] === "--verify-state-writer" && process.argv.length === 3;
    const journalProbe = process.argv[2] === "--verify-mission-001-journal-read" && process.argv.length === 3;
    const writerProbe = process.argv[2] === "--verify-recovery-writer" && process.argv.length === 3;
    const bootProbe = process.argv[2] === "--verify-worker-image-boot" && process.argv.length === 3;
    const check = bootProbe ? verifyWorkerImageBoot : writerProbe ? verifyRecoveryWriterGrant : journalProbe ? verifyMission001JournalRead :
        stateProbe ? verifyStateWriter : probe ? verifyEvidenceMount : undefined;
    if (process.argv.length > 2 && !verifyOnly && !inspect && !recoveryPackage && !recover && !successor && !forward && !rehearsal && !rehearsalBindings && !check) throw new Error("Unsupported protected controller argument.");
    const mode = rehearsalBindings ? "verify-rehearsal-bindings" : rehearsal ? "disposable-rehearsal" :
        forward ? "forward-continuation" : successor ? "terminal-successor" : recover ? "recover-plan-ready" : recoveryPackage ? "verify-recovery-package" : inspect ? "inspect-plan-ready" : verifyOnly;
    (check ? check(process.env) : runProtectedMb03PlaybookCodex(process.env, mode)).then(result => {
        process.stdout.write(JSON.stringify(result) + "\n");
    }).catch(error => {
        process.stderr.write(JSON.stringify({
            gate: "MB03_PROTECTED_PLAYBOOK_CODEX_EXECUTION",
            status: "BLOCKED",
            note: "Protected execution rejected; inspect private evidence through the approved operator channel.",
            reason: sanitizedFailure(error)
        }) + "\n");
        process.exitCode = 2;
    });
}
