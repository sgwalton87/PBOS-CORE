
import {
    verifyForwardDeploymentDecision,
    verifyAuthenticatedForwardDecision,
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
import { createHash, createPublicKey, type KeyObject } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import historical from "../../infra/mb03/mission-001-terminal-review.json";
import reviewed from "../../infra/mb03/mission-001-continuation-review.json";
import { GitHubDisposableProposalReader } from "../master-builder/independent-disposable-verifier";
import { ed25519PublicPemFingerprint, evidenceDigest, evidenceJson, evidenceSha256 } from "../master-builder/remote-attestation";
import { verifyProvision, verifyRemoteReturn, verifyRemoteDisposal } from "../master-builder/trusted-remote-worker";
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
    const job = JSON.parse(cloud("run", "jobs", "executions", "describe", execution, "--region=us-west1", "--format=json").toString());
    const labels = job.metadata.labels;
    assert.equal(job.metadata.name, execution);
    assert.equal(labels["run.googleapis.com/jobUid"], "573e3868-7259-4621-bae3-329ebbb44079");
    verifyTerminalExecutionOutcome(job);
    const [c] = job.spec.template.spec.containers;
    assert.equal(c.image, "us-west1-docker.pkg.dev/pbos-genesis-staging/pbos-executor/mb03-playbook-controller@" + image);
    assert.equal(c.args.at(-1), forwardDecisionFile ? "--forward-continuation" : "--terminal-successor");
    const values = (name: string) => c.env.filter((item: {name: string}) => item.name === name).map((item: {value?: string}) => item.value);
    const result = archive(receiptSha);
    const readObject = (uri: string) => JSON.parse(cloud("storage", "cat", uri).toString());
    let external: ExternalForwardDecision | undefined;
    let expectedDigest: string;
    let nonce: string;
    if (forwardDecisionFile) {
        const supplied = JSON.parse(readFileSync(forwardDecisionFile, "utf8")) as ExternalForwardDecision["supplied"];
        const decision = supplied.decision;
        const p = decision.deployment;
        assert.equal(result.schema, "pbos.mb03.forward-candidate-result.v1");
        assert.equal(result.missionExecutionAuthorized, false);
        assert.equal(result.certificationGranted, false);
        assert.equal(p.controllerImage, c.image);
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
        const packet = JSON.parse(readFileSync(join(__dirname, "../../infra/mb03/mission-001-rehearsal-receipt.json"), "utf8"));
        assert.equal(packet.receipt.schema, "pbos.mb03.disposable-rehearsal.forward.v2");
        assert.equal(packet.receipt.status, "PASS");
        assert.equal(evidenceDigest(evidenceJson(packet.receipt)), decision.rehearsalReceiptSha256);
        assert.equal(packet.reviewComment, decision.rehearsalReviewComment);
        assert.deepEqual(packet.receipt.plannedDeployment, p);
        const reviewPath = "repos/sgwalton87/PBOS-CORE/issues/comments/" + packet.reviewComment;
        const review = JSON.parse(read("gh", ["api", "--hostname", "github.com", reviewPath]).toString());
        assert.equal(review.id, packet.reviewComment);
        assert.equal(review.user.id, 359396399);
        assert.equal(review.issue_url, "https://api.github.com/repos/sgwalton87/PBOS-CORE/issues/95");
        assert.equal(review.body.trim(), "Independently verified MB-03 rehearsal PASS " + decision.rehearsalReceiptSha256);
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
        const latest = JSON.parse(read("gh", ["api", "--hostname", "github.com", reviewPath]).toString());
        assert.equal(latest.id, review.id);
        assert.equal(latest.user.id, review.user.id);
        assert.equal(latest.issue_url, review.issue_url);
        assert.equal(latest.body, review.body);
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
    const cleanup = external
        ? verifyForwardCandidateWorkerEvidence(worker, nonce, operator, providerPem, before, after,
            Date.parse(job.status.startTime), Date.parse(job.status.completionTime), external).cleanup
        : verifySuccessorWorkerEvidence(worker, nonce, operator,
            {providerId: "vercel-pbos-canary", authorityId: "mb03-provider-e4a807a070776cc3", publicKey: createPublicKey(providerPem), isolationProfile: profile},
            createRemotePlaybookMission(d.originalSource, "vercel-pbos-canary-01", "mb03-stage4-synthetic-20261125", nonce, target),
            Date.parse(job.status.startTime), Date.parse(job.status.completionTime), expectedDigest);
    const policy = {baseRef: "main", workflowId: 327448423, workflowPath: ".github/workflows/ci.yml",
        workflowDigest: "d48ef5d104a49e2a50d6357214c81c8295390d747ba36890bcc8304839777215"};
    for (const sha of [d.candidatePublicationBase, draft.headSha]) assert.equal(evidenceDigest(file(sha, policy.workflowPath)), policy.workflowDigest);
    const ciEvidence = await new GitHubDisposableProposalReader().verify(d.repository, draft.number, draft.headSha,
        d.candidatePublicationBase, Number(ci), { ...policy, requiredJobs: [
            { name: "Dependency security audit", steps: ["Run actions/checkout@v5", "Dependency security audit"] },
            { name: "validate", steps: ["Check out repository", "Lint", "PBOS Audit Control", "Test", "Build"] }
        ] });
    verifyCurrentDraft();
    return {execution, receiptSha, workerEvidenceSha256: result.workerEvidenceSha256, cleanup, draft: draft.url,
        head: draft.headSha, ciRun: ci, ciRunAttempt: ciEvidence.runAttempt,
        ...(external ? {decisionSha256: expectedDigest, missionExecutionAuthorized: false} : {}),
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
