
import {
    verifyForwardDeploymentDecision,
    verifyAuthenticatedForwardDecision,
    validateForwardDecisionDocument,
    constructForwardDeploymentDecision,
    type ForwardDecisionInputs
} from "../production-runtime/mission-forward-decision";

type ExternalForwardDecision = {
    supplied: ReturnType<
        typeof constructForwardDeploymentDecision
    >;
    observed: ForwardDecisionInputs;
};

// Read-only independent read-back. Run from the reviewed Core checkout with the verifier's own gcloud/gh identity.
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { createDecipheriv, createHash, createPublicKey, type KeyObject } from "node:crypto";
import { constants, closeSync, fstatSync, openSync, readFileSync, readSync, realpathSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { neon } from "@neondatabase/serverless";
import historical from "../../infra/mb03/mission-001-terminal-review.json";
import reviewed from "../../infra/mb03/mission-001-continuation-review.json";
import { GitHubDisposableProposalReader } from "../master-builder/independent-disposable-verifier";
import { ed25519PublicPemFingerprint, evidenceDigest, evidenceJson, evidenceSha256 } from "../master-builder/remote-attestation";
import { MAX_REMOTE_FILE_BYTES, verifyProvision, verifyRemoteReturn, verifyRemoteDisposal } from "../master-builder/trusted-remote-worker";
import type { RemoteWorkerBinding, RemoteProvision, RemoteReturn, RemoteDisposal } from "../master-builder/trusted-remote-worker";
import type { SignedRemoteEvidence } from "../master-builder/remote-attestation";
import { vercelIsolationProfile } from "../master-builder/vercel-remote-provider";
import { createRemotePlaybookMission } from "../master-builder/playbook-remote-mission";
import {
    verifyTerminalSuccessorApproval,
    type SignedTerminalSuccessorApproval,
    verifyForwardContinuationApproval,
    type SignedForwardContinuationApproval
} from "../production-runtime/hosted-signed-mission-approval";
import { isFreshTerminalNonce, isNewTerminalExecution, policyDigest, successorLineage } from "../production-runtime/terminal-successor-admission";

import forwardCandidate from "../../infra/mb03/mission-001-forward-candidate.json";
import {
    forwardCandidateDigest,
    expectedForwardClaim,
    verifyForwardClaimReadback
} from "../production-runtime/mission-forward-claim";
import { HOSTED_NEON_DATABASE, MISSION_NEON_BRANCH, MISSION_NEON_ENDPOINT } from "../production-runtime/hosted-neon-readiness";
import type { NeonLeaseSql } from "../production-runtime/neon-fenced-lease-provider";
import { resolveForwardControllerExecutionImage, verifyForwardHostParity } from "../production-runtime/forward-host-observation";

const d = reviewed.decision;
interface WorkerEvidence {
    schema: string;
    binding: RemoteWorkerBinding;
    successor: SignedTerminalSuccessorApproval;
    provision: SignedRemoteEvidence<RemoteProvision>;
    receipt: SignedRemoteEvidence<RemoteReturn>;
    disposal: SignedRemoteEvidence<RemoteDisposal>;
    manifest: { path: string; digest: string }[];
}

type ForwardWorkerEvidence = Omit<WorkerEvidence, "successor"> & {
    successor: SignedForwardContinuationApproval;
};

/** Independently verify the archived worker link on the exact Platform draft. */
export function verifyForwardDraftProvenance(pr: {
    user: {id:number; type:string; login:string}; head:{repo:{id:number}}; base:{repo:{id:number}}; body:string;
}, digest: string) {
    assert.match(digest, /^(?!0{64})[0-9a-f]{64}$/);
    assert.equal(pr.user.type, "Bot");
    assert.equal(pr.user.id, 362845364);
    assert.equal(pr.user.login, "pbos-mb03-staging-writer[bot]");
    assert.equal(pr.head.repo.id, 1273877600);
    assert.equal(pr.base.repo.id, 1273877600);
    assert.equal(pr.body, "Forward candidate evidence: " + digest);
}

export function verifySuccessorWorkerEvidence(worker: WorkerEvidence, nonce: string, operatorPem: string,
    trust: {providerId: string; authorityId: string; publicKey: KeyObject; isolationProfile: string},
    mission: RemoteWorkerBinding["mission"], start: number, end: number, expectedDigest = policyDigest) {

    return verifyWorkerLifecycle(
        worker, nonce, trust, mission, start, end,
        "pbos.mb03.hosted-remote-worker.v1",
        issued => verifyTerminalSuccessorApproval(
            worker.successor, successorLineage,
            operatorPem, new Date(issued), expectedDigest
        )
    );
}

export function verifyForwardCandidateWorkerLifecycle(
    worker: ForwardWorkerEvidence,
    nonce: string,
    operatorPem: string,
    trust: {providerId: string; authorityId: string; publicKey: KeyObject; isolationProfile: string},
    mission: RemoteWorkerBinding["mission"],
    start: number,
    end: number,
    external?: ExternalForwardDecision
) {
    const decisionSha256 = external
        ? external.supplied.decisionSha256
        : forwardCandidateDigest;

    expectedForwardClaim(nonce, decisionSha256);

    if (external) {
        verifyAuthenticatedForwardDecision({
            supplied: external.supplied,
            observed: external.observed,
            approval: worker.successor,
            registeredPublicKey: operatorPem,
            ownerConfirmedNonce: nonce,
            now: new Date(
                worker.provision.payload.issuedAt
            )
        });
    }
    assert.equal(forwardCandidate.executionAuthorized, false);

    return verifyWorkerLifecycle(
        worker, nonce, trust, mission, start, end,
        "pbos.mb03.hosted-forward-worker.v1",
        issued => verifyForwardContinuationApproval(
            worker.successor, successorLineage,
            operatorPem, new Date(issued), decisionSha256
        )
    );
}

function verifyWorkerLifecycle(worker: WorkerEvidence | ForwardWorkerEvidence, nonce: string,
    trust: {providerId: string; authorityId: string; publicKey: KeyObject; isolationProfile: string},
    mission: RemoteWorkerBinding["mission"],
    start: number,
    end: number,
    expectedSchema: string,
    verifyApproval: (issued: number) => boolean
) {
    assert.equal(worker.schema, expectedSchema);
    assert.ok(Number.isFinite(start) && Number.isFinite(end));
    assert.ok(start < end);
    const {binding, successor} = worker;
    const issued = Date.parse(worker.provision.payload.issuedAt);
    const completed = Date.parse(worker.receipt.payload.completedAt);
    assert.ok(start <= issued && issued <= completed && completed <= end);
    assert.ok(verifyApproval(issued));
    assert.equal(successor.payload.nonce, nonce);
    assert.equal(binding.approvalDigest, evidenceDigest(successor.signatureBase64));
    assert.equal(binding.authorityId, trust.authorityId);
    assert.deepEqual(binding.mission, mission);
    assert.equal(binding.mission.attemptId, nonce);
    assert.ok(Date.parse(binding.deadline) <= Date.parse(successor.payload.expiresAt));
    const provision = verifyProvision(binding, worker.provision, trust, issued);
    const returned = verifyRemoteReturn(binding, provision, worker.receipt, trust.publicKey, completed);
    assert.deepEqual(worker.manifest, [{path: d.path, digest: d.contentSha256}]);
    assert.equal(returned.outputsDigest, evidenceDigest(evidenceJson(worker.manifest)));
    return verifyRemoteDisposal(binding, provision, worker.disposal, trust.publicKey, completed, end);
}

function read(command: string, args: string[]) {
    return execFileSync(command, args, {timeout: 30_000, maxBuffer: 10_000_000, stdio: ["ignore", "pipe", "pipe"]});
}
const cloud = (...args: string[]) => read("gcloud", [...args, "--project=pbos-genesis-staging"]);
const gh = (path: string) => JSON.parse(read("gh", ["api", "--hostname", "github.com", "repos/" + d.repository + "/" + path]).toString());

// Match the established Python rehearsal/parity receipt digest, including DEL
// and UTF-16 surrogate pairs. Decision documents keep their existing UTF-8 hash.
export function forwardRehearsalReceiptDigest(value: unknown): string {
    return evidenceDigest(evidenceJson(value).replace(/[\u007f-\uffff]/g,
        character => "\\u" + character.charCodeAt(0).toString(16).padStart(4, "0")));
}

function readForwardEvidenceBytes(path: string, maximum: number): Buffer {
    const canonical = resolve(path);
    assert.equal(realpathSync(canonical), canonical, "FORWARD_EVIDENCE_FILE_PATH");
    const descriptor = openSync(canonical, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
        const stat = fstatSync(descriptor);
        assert.ok(stat.isFile() && stat.nlink === 1 && stat.size > 0 && stat.size <= maximum,
            "FORWARD_EVIDENCE_FILE_BOUNDARY");
        // Bound the actual read as well as the initial stat, including a file
        // that grows after the size check. NONBLOCK prevents a substituted FIFO
        // from hanging before the regular-file check can run.
        const bytes = Buffer.alloc(maximum + 1);
        let length = 0;
        while (length < bytes.length) {
            const count = readSync(descriptor, bytes, length, bytes.length - length, null);
            if (count === 0) break;
            length += count;
        }
        assert.ok(length > 0 && length <= maximum, "FORWARD_EVIDENCE_FILE_BOUNDARY");
        return bytes.subarray(0, length);
    } finally {
        closeSync(descriptor);
    }
}

function readForwardEvidenceFile(path: string, maximum: number): unknown {
    return JSON.parse(new TextDecoder("utf-8", {fatal: true}).decode(readForwardEvidenceBytes(path, maximum)));
}

export function verifyForwardDeliveryControllerImage(rootImage: string, executionImage: string, controllerManifest?: Uint8Array): void {
    // Validate any supplied proof even if this execution retains the root image.
    const resolved = resolveForwardControllerExecutionImage(rootImage, controllerManifest);
    assert.ok(executionImage === rootImage || controllerManifest !== undefined && executionImage === resolved,
        "FORWARD_DELIVERY_CONTROLLER_IMAGE");
}

interface ForwardRehearsalPacket {
    receipt: Record<string, unknown> & {
        schema: string; status: string; missionId: string; verifiedAt: string; expiresAt: string;
        plannedDeployment: typeof forwardCandidate.deployment;
    };
    reviewComment: number;
}

/** Local parsing proves structure and digest consistency only. Provider and
 * independent-review authentication still occur separately before success.
 */
export function readForwardDeliveryInputs(decisionFile: string, env: NodeJS.ProcessEnv = process.env) {
    const supplied = validateForwardDecisionDocument(readForwardEvidenceFile(decisionFile, 1024 * 1024));
    const manifestFile = env.PBOS_FORWARD_IMAGE_MANIFEST_FILE;
    const controllerManifest = manifestFile === undefined ? undefined : readForwardEvidenceBytes(manifestFile, 1024 * 1024);
    if (controllerManifest) resolveForwardControllerExecutionImage(supplied.decision.deployment.controllerImage, controllerManifest);
    const receiptFile = env.PBOS_FORWARD_REHEARSAL_FILE ?? join(__dirname, "../../infra/mb03/mission-001-rehearsal-receipt.json");
    assert.ok(receiptFile.trim(), "FORWARD_REHEARSAL_FILE_REQUIRED");
    const packet = readForwardEvidenceFile(receiptFile, 8 * 1024 * 1024) as ForwardRehearsalPacket;
    assert.ok(packet && typeof packet === "object" && !Array.isArray(packet) &&
        Object.keys(packet).sort().join(",") === "receipt,reviewComment", "FORWARD_REHEARSAL_PACKET");
    const receipt = packet.receipt;
    assert.ok(receipt && typeof receipt === "object" && !Array.isArray(receipt), "FORWARD_REHEARSAL_RECEIPT");
    assert.equal(receipt.schema, "pbos.mb03.disposable-rehearsal.forward.v2", "FORWARD_REHEARSAL_SCHEMA");
    assert.equal(receipt.status, "PASS", "FORWARD_REHEARSAL_STATUS");
    assert.equal(receipt.missionId, forwardCandidate.missionId, "FORWARD_REHEARSAL_MISSION");
    assert.ok(Number.isSafeInteger(packet.reviewComment) && packet.reviewComment > 0, "FORWARD_REHEARSAL_REVIEW");
    assert.ok(typeof receipt.verifiedAt === "string" && typeof receipt.expiresAt === "string" &&
        Number.isFinite(Date.parse(receipt.verifiedAt)) && Number.isFinite(Date.parse(receipt.expiresAt)) &&
        Date.parse(receipt.verifiedAt) < Date.parse(receipt.expiresAt), "FORWARD_REHEARSAL_WINDOW");
    const receiptSha256 = forwardRehearsalReceiptDigest(receipt);
    assert.equal(receiptSha256, supplied.decision.rehearsalReceiptSha256, "FORWARD_REHEARSAL_DIGEST");
    assert.equal(packet.reviewComment, supplied.decision.rehearsalReviewComment, "FORWARD_REHEARSAL_REVIEW");
    assert.deepEqual(receipt.plannedDeployment, supplied.decision.deployment, "FORWARD_REHEARSAL_DEPLOYMENT");
    const parity = verifyForwardHostParity(receipt);
    return {supplied, packet, receiptSha256, parity, controllerManifest};
}

export function verifyForwardIndependentReview(review: unknown, id: number, digest: string, kind: "rehearsal" | "parity") {
    assert.ok(review && typeof review === "object" && !Array.isArray(review), "FORWARD_INDEPENDENT_REVIEW");
    const item = review as {id?: unknown; user?: {id?: unknown; login?: unknown}; issue_url?: unknown; body?: unknown};
    assert.ok(Number.isSafeInteger(id) && id > 0 && evidenceSha256(digest), "FORWARD_INDEPENDENT_REVIEW_BINDING");
    assert.equal(item.id, id, "FORWARD_INDEPENDENT_REVIEW_ID");
    assert.equal(item.user?.id, 359396399, "FORWARD_INDEPENDENT_REVIEWER");
    assert.equal(item.user?.login, "PlaybookNoReply", "FORWARD_INDEPENDENT_REVIEWER");
    assert.equal(item.issue_url, "https://api.github.com/repos/sgwalton87/PBOS-CORE/issues/95", "FORWARD_INDEPENDENT_REVIEW_ISSUE");
    const prefix = kind === "parity" ? "Independently verified MB-03 forward parity PASS " : "Independently verified MB-03 rehearsal PASS ";
    assert.ok(typeof item.body === "string" && item.body.trim() === prefix + digest, "FORWARD_INDEPENDENT_REVIEW_DIGEST");
}

export function verifyForwardRehearsalAdmissionWindow(receipt: Pick<ForwardRehearsalPacket["receipt"], "verifiedAt" | "expiresAt">,
    executionStartedAt: number, workerIssuedAt?: number): void {
    const verifiedAt = Date.parse(receipt.verifiedAt), expiresAt = Date.parse(receipt.expiresAt);
    assert.ok(Number.isFinite(verifiedAt) && Number.isFinite(expiresAt) && Number.isFinite(executionStartedAt) &&
        verifiedAt <= executionStartedAt && executionStartedAt < expiresAt, "FORWARD_REHEARSAL_ADMISSION_WINDOW");
    if (workerIssuedAt !== undefined) assert.ok(Number.isFinite(workerIssuedAt) &&
        executionStartedAt <= workerIssuedAt && workerIssuedAt < expiresAt, "FORWARD_REHEARSAL_PROVISION_WINDOW");
}

function archive(digest: string) {
    assert.ok(evidenceSha256(digest));
    const bytes = cloud("storage", "cat", "gs://pbos-genesis-staging-mb03-execution-state/synthetic/evidence/" + digest);
    assert.equal(evidenceDigest(bytes), digest);
    return JSON.parse(bytes.toString()).value;
}

interface ClaimReceipt {
    schema: string;
    decisionSha256: string;
    parentGeneration: string;
    originalGeneration?: string;
    claimGeneration: string;
    nonce: string;
}

// Only the independent reader needs access to all generations. The worker has a
// create-only grant for the new slot and cannot change its retained predecessors.
export function verifyTerminalClaims(generation: string, result: ClaimReceipt, readObject: (uri: string) => unknown) {
    const first = generation === String(d.priorControllerGeneration);
    assert.ok(first || generation === String(d.priorControllerGeneration + 1));
    const packet = first ? historical : reviewed;
    const expectedDigest = first ? d.predecessorDecisionSha256 : policyDigest;
    assert.equal(evidenceDigest(evidenceJson(packet.decision)), expectedDigest);
    assert.equal(result.schema, first ? "pbos.mb03.terminal-successor-result.v1" : "pbos.mb03.terminal-continuation-result.v1");
    assert.equal(result.decisionSha256, expectedDigest);
    assert.match(result.nonce, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.match(result.claimGeneration, /^[1-9][0-9]*$/);
    assert.deepEqual(readObject(d.reservation + "#" + d.reservationGeneration),
        {sourceSha: d.originalSource, bindingDigest: d.reservationBinding});
    const firstSlot = d.predecessorReservation;
    if (first) {
        assert.equal(result.claimGeneration, d.predecessorGeneration);
        assert.equal(result.nonce, d.predecessorNonce);
        assert.equal(result.parentGeneration, d.reservationGeneration);
        assert.deepEqual(readObject(firstSlot + "#" + result.claimGeneration), {
            parentGeneration: d.reservationGeneration, nonce: result.nonce, decisionSha256: expectedDigest});
    } else {
        assert.equal(result.originalGeneration, d.reservationGeneration);
        assert.equal(result.parentGeneration, d.predecessorGeneration);
        assert.ok(isFreshTerminalNonce(result.nonce));
        assert.deepEqual(readObject(firstSlot + "#" + d.predecessorGeneration), {
            parentGeneration: d.reservationGeneration, nonce: d.predecessorNonce, decisionSha256: d.predecessorDecisionSha256});
        assert.deepEqual(readObject(d.reservation + ".successor-2#" + result.claimGeneration), {
            originalGeneration: d.reservationGeneration, parentGeneration: d.predecessorGeneration,
            nonce: result.nonce, decisionSha256: expectedDigest});
    }
    return expectedDigest;
}

// Engineering-only verification. This is not live delivery
// certification and grants no authority to execute.
export function verifyForwardCandidateDeliveryClaims(
    observation: unknown,
    receipt: unknown,
    nonce: string,
    claimGeneration: string,
    readObject: (uri: string) => unknown,
    external?: ExternalForwardDecision,
    reviewedDigest?: string
) {
    const c = forwardCandidate;

    if (external) {
        assert.ok(reviewedDigest,
            "FORWARD_REVIEW_DIGEST_REQUIRED");

        verifyForwardDeploymentDecision(
            external.supplied,
            external.observed,
            reviewedDigest
        );

        assert.equal(
            external.supplied.decision.nonce, nonce
        );
    }

    const decisionSha256 = external
        ? external.supplied.decisionSha256
        : forwardCandidateDigest;

    const deployment = external
        ? external.supplied.decision.deployment
        : c.deployment;

    assert.equal(c.executionAuthorized, false);
    assert.equal(c.missionId, d.missionId);
    assert.equal(c.repository, d.repository);
    assert.equal(c.originalSource, d.originalSource);
    assert.equal(c.originalGeneration, d.reservationGeneration);
    assert.equal(c.parentGeneration, d.predecessorGeneration);

    assert.deepEqual(c.publication, {
        branch: d.branch,
        path: d.path,
        candidatePublicationBase: d.candidatePublicationBase,
        expectedHeadTree: d.expectedHeadTree,
        contentSha256: d.contentSha256
    });

    assert.equal(
        evidenceDigest(evidenceJson(c)),
        forwardCandidateDigest
    );

    assert.deepEqual(observation, {
        deployment,
        publication: c.publication,
        originalSource: c.originalSource,
        missionIsolationProfile: c.missionIsolationProfile,
        executionCount: c.baselineCount,
        latestExecution: c.latestExecution,
        executionAuthorized: false
    });

    assert.deepEqual(receipt, {
        schema: "pbos.mb03.forward-candidate-receipt.v1",
        decisionSha256,
        originalGeneration: c.originalGeneration,
        predecessorGeneration: c.parentGeneration,
        parentGeneration: c.spentGeneration,
        claimGeneration,
        nonce
    });

    verifyForwardClaimReadback(
        nonce, claimGeneration, readObject, decisionSha256
    );

    return {
        status: "FORWARD_CANDIDATE_CLAIMS_VERIFIED",
        decisionSha256,
        missionExecutionAuthorized: false,
        certificationGranted: false
    };
}

// Reconstruct the forward worker policy from exact
// reviewed file contents. No worker execution or cloud write.
export function deriveForwardCandidateIsolationProfile(
    before: string,
    after: string
): string {
    const c = forwardCandidate;
    const pins = c.deployment;

    assert.equal(c.executionAuthorized, false);
    assert.equal(c.originalSource, d.originalSource);
    assert.equal(pins.playbookSource, c.originalSource);
    assert.equal(c.publication.path, d.path);
    assert.equal(c.publication.contentSha256, d.contentSha256);

    const bytes = Buffer.from(before, "utf8");
    const blob = createHash("sha1")
        .update("blob " + bytes.length)
        .update(Buffer.from([0]))
        .update(bytes)
        .digest("hex");

    assert.equal(blob, d.beforeBlob);
    assert.equal(evidenceDigest(after), c.publication.contentSha256);

    const target = {
        missionId: "MB03-MISSION-001" as const,
        before,
        after
    };

    const profile = vercelIsolationProfile({
        image: pins.workerImage,
        sourceSha: c.originalSource,
        teamId: pins.sandboxTeam,
        projectId: pins.sandboxProject,
        codexBinaryDigest: pins.codexBinary,
        model: pins.model,
        playbook: target
    }, pins.modelOrigin);

    assert.equal(profile, c.missionIsolationProfile);
    return profile;
}

// Forward candidate evidence verification only.
// Live admission and certification remain disabled.
export function verifyForwardCandidateWorkerEvidence(
    worker: ForwardWorkerEvidence,
    nonce: string,
    operatorPem: string,
    providerPem: string,
    before: string,
    after: string,
    start: number,
    end: number,
    external?: ExternalForwardDecision
) {
    const c = forwardCandidate;
    const pins = c.deployment;

    expectedForwardClaim(
        nonce,
        external?.supplied.decisionSha256
            ?? forwardCandidateDigest
    );

    assert.ok(Number.isFinite(start));
    assert.ok(Number.isFinite(end));
    assert.ok(start < end);

    assert.equal(
        ed25519PublicPemFingerprint(operatorPem),
        "44f5ac7bb1e41e9f979ca0733a3eae1b73bf4745151f1071c7dfda630da0e99a"
    );

    assert.equal(
        ed25519PublicPemFingerprint(providerPem),
        pins.providerPublicKeySha256
    );

    const isolationProfile =
        deriveForwardCandidateIsolationProfile(before, after);

    const mission = createRemotePlaybookMission(
        c.originalSource,
        "vercel-pbos-canary-01",
        "mb03-stage4-synthetic-20261125",
        nonce,
        {
            missionId: "MB03-MISSION-001",
            before,
            after
        }
    );

    const cleanup = verifyForwardCandidateWorkerLifecycle(
        worker,
        nonce,
        operatorPem,
        {
            providerId: pins.providerId,
            authorityId: pins.providerAuthorityId,
            publicKey: createPublicKey(providerPem),
            isolationProfile
        },
        mission,
        start,
        end,
        external
    );

    return {
        status: "FORWARD_CANDIDATE_WORKER_VERIFIED",
        cleanup,
        missionExecutionAuthorized: false,
        certificationGranted: false
    };
}

const MAX_CHECKPOINT_BYTES = 4 * Math.ceil(MAX_REMOTE_FILE_BYTES / 3) + 4096;

export interface ForwardCheckpointRecord extends Record<string, unknown> {
    readback_ready: boolean;
    mission_id: string;
    repository: string;
    lease_resource: string;
    owner_id: string;
    fencing_token: string;
    state_version: string;
    checkpoint_ciphertext_hex: string;
    updated_at: string;
}

interface ForwardCheckpointClaim {
    checkpointSha256: string;
    workerEvidenceSha256: string;
    checkpoint: {version: string; fenceOwner: string; fencingToken: string};
}

/** Read the durable row through the independent verifier's SELECT-only identity.
 * The CLI supplies a read-only transaction; the query also checks the server's
 * database, branch, endpoint, session identity and effective write privileges.
 */
export async function readForwardCheckpointRecord(db: NeonLeaseSql, expectedRole: string): Promise<ForwardCheckpointRecord> {
    const response = await db.query<ForwardCheckpointRecord>(`SELECT (
        current_database() = $2 AND current_user::text = $3 AND session_user::text = $3
        AND current_setting('transaction_read_only') = 'on'
        AND current_setting('neon.branch_id', true) = $4
        AND current_setting('neon.endpoint_id', true) = $5
        AND NOT EXISTS (SELECT 1 FROM pg_roles AS r
            WHERE (r.oid = current_user::regrole OR pg_has_role(current_user, r.oid, 'MEMBER'))
            AND (r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolbypassrls OR r.rolreplication))
        AND has_schema_privilege(current_user, 'pbos_runner', 'USAGE')
        AND NOT has_schema_privilege(current_user, 'pbos_runner', 'CREATE')
        AND has_table_privilege(current_user, 'pbos_runner.mission_checkpoint', 'SELECT')
        AND NOT has_table_privilege(current_user, 'pbos_runner.mission_checkpoint',
            'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
        AND NOT has_any_column_privilege(current_user, 'pbos_runner.mission_checkpoint', 'INSERT,UPDATE,REFERENCES')
    ) AS readback_ready,
        mission_id, repository, lease_resource, owner_id::text, fencing_token::text,
        state_version::text, updated_at::text,
        CASE WHEN octet_length(checkpoint_ciphertext) BETWEEN 30 AND $6
            THEN encode(checkpoint_ciphertext, 'hex') ELSE NULL END AS checkpoint_ciphertext_hex
        FROM pbos_runner.mission_checkpoint WHERE mission_id = $1`,
    [forwardCandidate.missionId, HOSTED_NEON_DATABASE, expectedRole, MISSION_NEON_BRANCH,
        MISSION_NEON_ENDPOINT, MAX_CHECKPOINT_BYTES]);
    assert.equal(response.rows.length, 1, "FORWARD_CHECKPOINT_ROW_REQUIRED");
    assert.equal(response.rows[0].readback_ready, true, "FORWARD_CHECKPOINT_READER_IDENTITY");
    return structuredClone(response.rows[0]);
}

export function requireForwardCheckpointReaderEnvironment(env: NodeJS.ProcessEnv) {
    const connection = env.PBOS_FORWARD_VERIFIER_DATABASE_URL;
    const role = env.PBOS_FORWARD_VERIFIER_NEON_ROLE;
    const keyFile = env.PBOS_FORWARD_CHECKPOINT_KEY_FILE;
    assert.ok(connection && role && keyFile, "FORWARD_CHECKPOINT_READER_REQUIRED");
    assert.match(role, /^[a-z][a-z0-9_]{0,62}$/, "FORWARD_CHECKPOINT_READER_ROLE");
    assert.ok(!["pbos_runner_owner", "pbos_mb03_staging_executor", "pbos_mb03_rehearsal_executor", "neon_service"]
        .includes(role), "FORWARD_CHECKPOINT_READER_ROLE");
    const url = new URL(connection);
    assert.ok(url.protocol === "postgresql:" && url.pathname === "/" + HOSTED_NEON_DATABASE &&
        decodeURIComponent(url.username) === role && url.password.length > 0 &&
        (url.port === "" || url.port === "5432") && !url.hash &&
        /^ep-silent-lab-ar43qcr3(?:-pooler)?\.(?:[a-z0-9-]+\.)*neon\.tech$/.test(url.hostname) &&
        url.searchParams.get("sslmode") === "require" &&
        [...url.searchParams].every(([key, value]) => ["sslmode", "channel_binding"].includes(key) &&
            value === "require" && url.searchParams.getAll(key).length === 1), "FORWARD_CHECKPOINT_ENDPOINT_PIN");
    assert.ok(isAbsolute(keyFile), "FORWARD_CHECKPOINT_KEY_PATH");
    return {connection, role, keyFile};
}

export function readForwardCheckpointKey(path: string): Buffer {
    const canonical = resolve(path);
    assert.ok(isAbsolute(path) && realpathSync(canonical) === canonical, "FORWARD_CHECKPOINT_KEY_PATH");
    const descriptor = openSync(canonical, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
        const stat = fstatSync(descriptor);
        assert.ok(stat.isFile() && stat.nlink === 1 && (stat.mode & 0o077) === 0 &&
            stat.size >= 44 && stat.size <= 46 &&
            (typeof process.getuid !== "function" || stat.uid === process.getuid()), "FORWARD_CHECKPOINT_KEY_FILE");
        const encoded = readFileSync(descriptor).toString("utf8").trim();
        const key = Buffer.from(encoded, "base64");
        assert.ok(key.length === 32 && key.toString("base64") === encoded, "FORWARD_CHECKPOINT_KEY_ENCODING");
        return key;
    } finally {
        closeSync(descriptor);
    }
}

/** Call after authenticating worker signatures. The ciphertext comes from the
 * live, pinned database reader, never a caller-provided JSON export. Hash the
 * original decrypted bytes, then bind every output field to the reviewed scope.
 */
export function verifyForwardCheckpointRecord(record: ForwardCheckpointRecord, input: {
    result: ForwardCheckpointClaim;
    worker: ForwardWorkerEvidence;
    nonce: string;
    decisionSha256: string;
    publishedContent: Uint8Array;
    key: Uint8Array;
    completedAt: number;
}) {
    const {result, worker, nonce, decisionSha256, publishedContent, key, completedAt} = input;
    const c = forwardCandidate;
    assert.equal(record.readback_ready, true, "FORWARD_CHECKPOINT_READER_IDENTITY");
    assert.equal(record.mission_id, c.missionId);
    assert.equal(record.repository, c.repository);
    assert.equal(record.lease_resource, "pbos:mission:" + c.repository + ":" + c.missionId);
    assert.match(record.owner_id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.equal(record.owner_id, worker.binding.fence, "FORWARD_CHECKPOINT_FENCE");
    assert.match(record.fencing_token, /^[1-9][0-9]{0,18}$/);
    assert.ok(BigInt(record.fencing_token) <= 9223372036854775807n);
    assert.equal(record.state_version, "1", "FORWARD_CHECKPOINT_VERSION");
    assert.deepEqual(result.checkpoint, {
        version: record.state_version, fenceOwner: record.owner_id, fencingToken: record.fencing_token
    }, "FORWARD_CHECKPOINT_RECEIPT_BINDING");
    const storedAt = Date.parse(record.updated_at);
    const disposedAt = Date.parse(worker.disposal.payload.disposedAt);
    assert.ok(Number.isFinite(storedAt) && Number.isFinite(disposedAt) && Number.isFinite(completedAt) &&
        disposedAt <= storedAt && storedAt <= completedAt, "FORWARD_CHECKPOINT_TIME");
    assert.ok(evidenceSha256(result.checkpointSha256) && evidenceSha256(result.workerEvidenceSha256) &&
        evidenceSha256(decisionSha256));
    assert.ok(typeof record.checkpoint_ciphertext_hex === "string" &&
        record.checkpoint_ciphertext_hex.length >= 60 && record.checkpoint_ciphertext_hex.length <= MAX_CHECKPOINT_BYTES * 2 &&
        record.checkpoint_ciphertext_hex.length % 2 === 0 &&
        /^[a-f0-9]+$/.test(record.checkpoint_ciphertext_hex), "FORWARD_CHECKPOINT_CIPHERTEXT");
    assert.equal(key.length, 32, "FORWARD_CHECKPOINT_KEY_ENCODING");
    const ciphertext = Buffer.from(record.checkpoint_ciphertext_hex, "hex");
    assert.equal(ciphertext[0], 1, "FORWARD_CHECKPOINT_CIPHER_VERSION");
    const decipher = createDecipheriv("aes-256-gcm", key, ciphertext.subarray(1, 13));
    decipher.setAuthTag(ciphertext.subarray(13, 29));
    const plaintext = Buffer.concat([decipher.update(ciphertext.subarray(29)), decipher.final()]);
    try {
        assert.equal(evidenceDigest(plaintext), result.checkpointSha256, "FORWARD_CHECKPOINT_DIGEST");
        const expected = {
            schema: "pbos.mb03.hosted-remote-output.v1", missionId: c.missionId, repository: c.repository,
            revision: c.originalSource, path: c.publication.path,
            contentBase64: Buffer.from(publishedContent).toString("base64"),
            remoteEvidenceDigest: result.workerEvidenceSha256, successorNonce: nonce, decisionSha256
        };
        assert.deepEqual(JSON.parse(plaintext.toString("utf8")), expected, "FORWARD_CHECKPOINT_CONTENTS");
        assert.equal(evidenceDigest(Buffer.from(publishedContent)), c.publication.contentSha256, "FORWARD_CHECKPOINT_PUBLICATION");
        assert.deepEqual(worker.manifest, [{path: expected.path, digest: c.publication.contentSha256}]);
        assert.equal(worker.binding.mission.missionId, expected.missionId);
        assert.equal(worker.binding.mission.repository, expected.repository);
        assert.equal(worker.binding.mission.sourceSha, expected.revision);
        assert.equal(worker.binding.mission.attemptId, nonce);
        assert.equal(worker.successor.payload.nonce, nonce);
        assert.equal(worker.successor.payload.scopeDigest, decisionSha256);
        return {checkpointSha256: result.checkpointSha256, ciphertextSha256: evidenceDigest(ciphertext),
            version: record.state_version, fenceOwner: record.owner_id, fencingToken: record.fencing_token,
            storedAt: record.updated_at};
    } finally {
        plaintext.fill(0);
    }
}

function independentForwardCheckpointReader(env: NodeJS.ProcessEnv) {
    const {connection, role, keyFile} = requireForwardCheckpointReaderEnvironment(env);
    const sql = neon(connection, {fullResults: true});
    const db: NeonLeaseSql = {
        async query<T extends Record<string, unknown>>(query: string, params: readonly unknown[]) {
            const [result] = await sql.transaction(tx => [tx.query(query, [...params])],
                {readOnly: true, fetchOptions: {signal: AbortSignal.timeout(15_000)}});
            return {rows: result.rows as T[]};
        }
    };
    return {read: () => readForwardCheckpointRecord(db, role), readKey: () => readForwardCheckpointKey(keyFile)};
}

interface ExecutionOutcome {
    spec: { taskCount: unknown; parallelism?: unknown; template: { spec: { maxRetries: unknown } } };
    status: { succeededCount: unknown; conditions?: readonly {type: string; status: string}[];
        failedCount?: unknown; retriedCount?: unknown; cancelledCount?: unknown; runningCount?: unknown };
}

export function verifyTerminalExecutionOutcome(job: ExecutionOutcome): void {
    const exact = (value: unknown, expected: number) => value === expected || value === String(expected);
    assert.ok(exact(job.spec.taskCount, 1) && exact(job.spec.parallelism, 1) && exact(job.spec.template.spec.maxRetries, 0));
    assert.ok(exact(job.status.succeededCount, 1));
    for (const key of ["failedCount", "retriedCount", "cancelledCount", "runningCount"] as const) {
        assert.ok(job.status[key] === undefined || exact(job.status[key], 0), `Unexpected Cloud Run ${key}.`);
    }
    assert.deepEqual(job.status.conditions?.filter(item => item.type === "Completed").map(item => item.status), ["True"]);
}

async function verifyDelivery([execution, receiptSha, image, ci, ...extra]: string[], forwardDecisionFile?: string) {
    assert.ok(!extra.length && isNewTerminalExecution(execution));
    assert.ok(evidenceSha256(receiptSha) && /^sha256:[a-f0-9]{64}$/.test(image) && /^[1-9][0-9]*$/.test(ci));
    const forward = forwardDecisionFile ? readForwardDeliveryInputs(forwardDecisionFile) : undefined;
    const checkpointReader = forward ? independentForwardCheckpointReader(process.env) : undefined;
    const job = JSON.parse(cloud("run", "jobs", "executions", "describe", execution, "--region=us-west1", "--format=json").toString());
    const labels = job.metadata.labels;
    assert.equal(job.metadata.name, execution);
    assert.equal(labels["run.googleapis.com/jobUid"], "573e3868-7259-4621-bae3-329ebbb44079");
    verifyTerminalExecutionOutcome(job);
    if (forward) assert.ok(Array.isArray(job.spec.template.spec.containers) && job.spec.template.spec.containers.length === 1,
        "FORWARD_DELIVERY_SINGLE_CONTAINER");
    const [c] = job.spec.template.spec.containers;
    const rootImage = "us-west1-docker.pkg.dev/pbos-genesis-staging/pbos-executor/mb03-playbook-controller@" + image;
    if (forward) {
        assert.equal(forward.supplied.decision.deployment.controllerImage, rootImage, "FORWARD_REVIEWED_CONTROLLER_IMAGE");
        verifyForwardDeliveryControllerImage(rootImage, c.image, forward.controllerManifest);
    } else assert.equal(c.image, rootImage);
    assert.equal(c.args.at(-1), forwardDecisionFile ? "--forward-continuation" : "--terminal-successor");
    const values = (name: string) => c.env.filter((item: {name: string}) => item.name === name).map((item: {value?: string}) => item.value);
    const result = archive(receiptSha);
    const readObject = (uri: string) => JSON.parse(cloud("storage", "cat", uri).toString());
    let external: ExternalForwardDecision | undefined;
    let expectedDigest: string;
    let nonce: string;
    let recheckForwardReviews = () => {};
    if (forward) {
        const {supplied, packet, parity, receiptSha256} = forward;
        const decision = supplied.decision;
        const p = decision.deployment;
        assert.equal(result.schema, "pbos.mb03.forward-candidate-result.v1");
        assert.equal(result.missionExecutionAuthorized, false);
        assert.equal(result.certificationGranted, false);
        assert.equal(labels["run.googleapis.com/jobGeneration"], p.jobGeneration);
        assert.equal(labels["run.googleapis.com/jobUid"], p.jobUid);
        assert.deepEqual(values("PBOS_PLAYBOOK_SOURCE_SHA"), [p.playbookSource]);
        assert.deepEqual(values("PBOS_PLAYBOOK_IMAGE"), [p.workerImage]);
        assert.deepEqual(values("PBOS_CODEX_BINARY_SHA256"), [p.codexBinary]);
        assert.deepEqual(values("PBOS_WORKER_MODEL"), [p.model]);
        assert.deepEqual(values("PBOS_MODEL_ORIGIN"), [p.modelOrigin]);
        assert.deepEqual(values("PBOS_MODEL_ADMIN_ORIGIN"), [p.modelAdminOrigin]);
        assert.deepEqual(values("PBOS_VERCEL_SANDBOX_TEAM_ID"), [p.sandboxTeam]);
        assert.deepEqual(values("PBOS_VERCEL_SANDBOX_PROJECT_ID"), [p.sandboxProject]);
        assert.deepEqual(values("PBOS_PROVIDER_PUBLIC_KEY_SHA256"), [p.providerPublicKeySha256]);
        assert.deepEqual(values("PBOS_PROVIDER_ID"), [p.providerId]);
        assert.deepEqual(values("PBOS_PROVIDER_AUTHORITY_ID"), [p.providerAuthorityId]);
        assert.equal(job.spec.template.spec.serviceAccountName, p.controllerIdentity);
        assert.equal(evidenceDigest(evidenceJson({command: c.command, args: c.args})), p.controllerEntrypoint);
        // The reviewed receipt, not a local observation supplied by the caller,
        // binds the historical pre-dispatch deployment. A completed execution
        // cannot be compared against a pre-dispatch execution count.
        verifyForwardRehearsalAdmissionWindow(packet.receipt, Date.parse(job.status.startTime));
        const reviewBindings = [
            {kind: "rehearsal" as const, id: packet.reviewComment, digest: receiptSha256},
            {kind: "parity" as const, id: parity.reviewComment, digest: forwardRehearsalReceiptDigest(parity.record)}
        ].map(binding => {
            const path = "repos/sgwalton87/PBOS-CORE/issues/comments/" + binding.id;
            const value = JSON.parse(read("gh", ["api", "--hostname", "github.com", path]).toString());
            verifyForwardIndependentReview(value, binding.id, binding.digest, binding.kind);
            return {...binding, path, value};
        });
        recheckForwardReviews = () => {
            for (const binding of reviewBindings) {
                const latest = JSON.parse(read("gh", ["api", "--hostname", "github.com", binding.path]).toString());
                verifyForwardIndependentReview(latest, binding.id, binding.digest, binding.kind);
                assert.deepEqual([latest.body, latest.updated_at], [binding.value.body, binding.value.updated_at],
                    "FORWARD_INDEPENDENT_REVIEW_CHANGED");
            }
        };
        const observed: ForwardDecisionInputs = {
            coreCommit: decision.coreCommit, deployment: packet.receipt.plannedDeployment,
            observedDeployment: packet.receipt.plannedDeployment,
            executionCount: decision.executionCount, latestExecution: decision.latestExecution,
            nonce: decision.nonce, rehearsalReceiptSha256: decision.rehearsalReceiptSha256,
            rehearsalReviewComment: packet.reviewComment
        };
        external = {supplied, observed};
        nonce = decision.nonce;
        const claims = verifyForwardCandidateDeliveryClaims({
            deployment: p, publication: forwardCandidate.publication,
            originalSource: forwardCandidate.originalSource,
            missionIsolationProfile: forwardCandidate.missionIsolationProfile,
            executionCount: decision.executionCount, latestExecution: decision.latestExecution,
            executionAuthorized: false
        }, result.claimReceipt, nonce, result.claimReceipt.claimGeneration, readObject,
        external, result.claimReceipt.decisionSha256);
        expectedDigest = claims.decisionSha256;
        // Recheck the authenticated review after the immutable reservation reads.
        recheckForwardReviews();
    } else {
        expectedDigest = verifyTerminalClaims(labels["run.googleapis.com/jobGeneration"], result, readObject);
        nonce = result.nonce;
    }
    assert.equal(result.executionName, execution);
    assert.deepEqual(values("PBOS_SUCCESSOR_OWNER_NONCE"), [nonce]);
    assert.equal(result.runId, d.runId);
    assert.equal(result.missionId, d.missionId);
    assert.ok(evidenceSha256(result.checkpointSha256));

    const {draft} = result;
    const verifyCurrentDraft = () => {
        const prs = gh("pulls?state=all&head=sgwalton87%3A" + encodeURIComponent(d.branch) + "&per_page=2");
        assert.deepEqual(prs.map((pr: {number: number}) => pr.number), [draft.number]);
        const [pr] = prs;
        assert.equal(pr.user.login, "pbos-mb03-staging-writer[bot]");
        if (forward) verifyForwardDraftProvenance(pr, result.workerEvidenceSha256);
        assert.equal(pr.head.ref, d.branch);
        assert.equal(pr.head.sha, draft.headSha);
        assert.equal(pr.head.repo.full_name, d.repository);
        assert.equal(pr.base.repo.full_name, d.repository);
        assert.equal(pr.base.ref, "main");
        assert.equal(pr.base.sha, d.candidatePublicationBase);
        assert.equal(pr.html_url, draft.url);
        assert.equal(pr.draft, true);
        assert.equal(pr.state, "open");
    };
    verifyCurrentDraft();
    assert.equal(draft.branch, d.branch);
    assert.equal(draft.baseSha, d.candidatePublicationBase);
    assert.equal(draft.fileOperation, "modified");
    assert.match(draft.headSha, /^[0-9a-f]{40}$/);
    const head = gh("git/commits/" + draft.headSha);
    assert.deepEqual(head.parents.map((p: {sha: string}) => p.sha), [d.candidatePublicationBase]);
    assert.equal(head.tree.sha, d.expectedHeadTree);
    const file = (sha: string, path: string) => {
        const record = gh("contents/" + path + "?ref=" + sha);
        assert.equal(record.encoding, "base64");
        return Buffer.from(record.content, "base64");
    };
    const before = file(d.originalSource, d.path).toString();
    const after = file(draft.headSha, d.path).toString();
    assert.equal(evidenceDigest(after), d.contentSha256);
    const target = {missionId: "MB03-MISSION-001" as const, before, after};
    const profile = vercelIsolationProfile({image: d.laterBoot.image, sourceSha: d.originalSource, teamId: d.laterBoot.teamId,
        projectId: d.laterBoot.projectId, codexBinaryDigest: "b76a027d6b210f9a8da7aaf321dd235c700f0ef7a794d4a5314b9af6c134f0f0",
        model: "gpt-4.1-mini", playbook: target}, "https://mb03-model-ingress.playbookseriesinc.org");
    const providerPem = cloud("secrets", "versions", "access", "1", "--secret=mb03-provider-public-key").toString("utf8");
    const operator = readFileSync(join(__dirname, "../../docs/reviews/mb03-staging-signer-rotation-20261130/public.pem"), "utf8");
    assert.equal(ed25519PublicPemFingerprint(providerPem), "e4a807a070776cc37dae41c597a24d88a19c5a5d77feae187d57fec37e83345d");
    assert.equal(ed25519PublicPemFingerprint(operator), "44f5ac7bb1e41e9f979ca0733a3eae1b73bf4745151f1071c7dfda630da0e99a");
    const worker = archive(result.workerEvidenceSha256);
    if (forward) verifyForwardRehearsalAdmissionWindow(forward.packet.receipt,
        Date.parse(job.status.startTime), Date.parse(worker.provision.payload.issuedAt));
    const cleanup = external
        ? verifyForwardCandidateWorkerEvidence(worker, nonce, operator, providerPem, before, after,
            Date.parse(job.status.startTime), Date.parse(job.status.completionTime), external).cleanup
        : verifySuccessorWorkerEvidence(worker, nonce, operator,
            {providerId: "vercel-pbos-canary", authorityId: "mb03-provider-e4a807a070776cc3", publicKey: createPublicKey(providerPem), isolationProfile: profile},
            createRemotePlaybookMission(d.originalSource, "vercel-pbos-canary-01", "mb03-stage4-synthetic-20261125", nonce, target),
            Date.parse(job.status.startTime), Date.parse(job.status.completionTime), expectedDigest);
    let checkpointRecord: ForwardCheckpointRecord | undefined;
    let checkpoint: ReturnType<typeof verifyForwardCheckpointRecord> | undefined;
    if (checkpointReader) {
        checkpointRecord = await checkpointReader.read();
        const key = checkpointReader.readKey();
        try {
            checkpoint = verifyForwardCheckpointRecord(checkpointRecord, {result, worker, nonce,
                decisionSha256: expectedDigest, publishedContent: Buffer.from(after, "utf8"), key,
                completedAt: Date.parse(job.status.completionTime)});
        } finally {
            key.fill(0);
        }
    }
    const policy = {baseRef: "main", workflowId: 327448423, workflowPath: ".github/workflows/ci.yml",
        workflowDigest: "d48ef5d104a49e2a50d6357214c81c8295390d747ba36890bcc8304839777215"};
    for (const sha of [d.candidatePublicationBase, draft.headSha]) assert.equal(evidenceDigest(file(sha, policy.workflowPath)), policy.workflowDigest);
    const ciEvidence = await new GitHubDisposableProposalReader().verify(d.repository, draft.number, draft.headSha,
        d.candidatePublicationBase, Number(ci), { ...policy, requiredJobs: [
            { name: "Dependency security audit", steps: ["Run actions/checkout@v5", "Dependency security audit"] },
            { name: "validate", steps: ["Check out repository", "Lint", "PBOS Audit Control", "Test", "Build"] }
        ] });
    verifyCurrentDraft();
    if (checkpointReader) assert.deepEqual(await checkpointReader.read(), checkpointRecord, "FORWARD_CHECKPOINT_CHANGED");
    recheckForwardReviews();
    return {execution, receiptSha, workerEvidenceSha256: result.workerEvidenceSha256, cleanup, draft: draft.url,
        head: draft.headSha, ciRun: ci, ciRunAttempt: ciEvidence.runAttempt,
        ...(external ? {decisionSha256: expectedDigest, checkpoint, missionExecutionAuthorized: false} : {}),
        status: external ? "FORWARD_DELIVERY_READBACK_VERIFIED" : "DELIVERY_EVIDENCE_VERIFIED", certificationGranted: false};
}

async function runDeliveryCli(args: string[]) {
    if (args[0] === "--forward-continuation") {
        assert.equal(args.length, 6, "Expected --forward-continuation DECISION EXECUTION RECEIPT IMAGE CI");
        return verifyDelivery(args.slice(2), args[1]);
    }
    return verifyDelivery(args);
}

if (require.main === module) runDeliveryCli(process.argv.slice(2)).then(result => console.log(JSON.stringify(result)))
    .catch(() => { console.error("Delivery evidence incomplete or inconsistent. Inspect the existing execution."); process.exitCode = 1; });
