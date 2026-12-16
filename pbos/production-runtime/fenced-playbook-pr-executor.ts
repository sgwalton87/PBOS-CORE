/**
 * MB04 bounded GitHub PR side-effect adapter.
 * The host supplies a scoped GitHub App installation API and the real Neon fence.
 * Never merges, deploys, pushes to main, or creates more than one file/PR.
 * GitHub itself does not support fencing tokens: stale workers are checked before
 * each call and must be prevented from concurrent mutation by the lease service.
 */
import { rehearsalBranch, rehearsalFixture } from "./rehearsal-destination";
import { createHash } from "node:crypto";
import type { HostedExecutionLease } from "./hosted-approved-mission";

export interface GithubDraftReference {
  readonly url: string;
  readonly number: number;
  readonly headSha?: string;
  readonly baseSha?: string;
}

export class MissingDraftAcknowledgment extends Error {
  constructor() { super("Draft: lost create acknowledgment."); }
}

export interface GitHubPrApi {
  getBranchSha(repository: string, branch: string): Promise<string>;
  getFileContent(repository: string, branch: string, path: string): Promise<string>;
  createBranch(repository: string, branch: string, fromSha: string): Promise<void>;
  getTrackedFileBlob(repository: string, revision: string, path: string): Promise<string>;
  assertSingleTrackedEdit(input: FencedPrInput, revision: string, outputBlob: string): Promise<void>;
  updateTrackedFile(input: FencedPrInput): Promise<string>;
  createFile(repository: string, branch: string, path: string, content: string, message: string): Promise<void>;
  createPullRequest(repository: string, branch: string, base: string, title: string, body: string): Promise<GithubDraftReference>;
  findPullRequest(repository: string, branch: string, base: string): Promise<GithubDraftReference|null>;
}
export interface FencedPrResult extends GithubDraftReference {
  readonly branch: string;
  readonly fileOperation: "added" | "modified";
  readonly creationAcknowledgment?: "RECOVERED_BY_READ_BACK";
}
export const rehearsalRepository = "sgwalton87/mb03-staging-rehearsal";
export const rehearsalRepositoryId = rehearsalFixture.repositoryId;
export const rehearsalBase = rehearsalFixture.baseSha;
export const rehearsalInputBlob = "7e046b0a3b1526a8a683eef2e3a9991c40325094";
export interface FencedPrInput {
  readonly rehearsal?: {attempt: string; ackDrill: boolean};
  readonly repository: "sgwalton87/playbook-platform" | typeof rehearsalRepository;
  readonly baseSha: string;
  readonly missionId: string;
  readonly branch: string;
  readonly path: string;
  readonly content: string;
  readonly title: string;
  readonly body: string;
}
export async function createFencedPlaybookPr(
  api: GitHubPrApi,
  lease: HostedExecutionLease,
  assertLease: (lease: HostedExecutionLease) => Promise<boolean>,
  input: FencedPrInput,
  successor?: { verifyHeadTree: (head: string) => Promise<void> }
): Promise<FencedPrResult> {
  if (input.repository !== "sgwalton87/playbook-platform") throw Error("Bounded Playbook PR repository invalid.");
  return publish(api, lease, assertLease, input, successor);
}

/** Test-only destination, base, input and output. The same fenced GitHub operations
 * run below for both destinations. Authority and evidence are supplied by the host. */
export function createFencedRehearsalPr(api: GitHubPrApi, lease: HostedExecutionLease,
  assertLease: (lease: HostedExecutionLease) => Promise<boolean>, input: FencedPrInput, operation: "publish" | "reconcile") {
  if ((operation !== "publish" && operation !== "reconcile") || input.repository !== rehearsalRepository || input.baseSha !== rehearsalBase ||
      input.missionId !== "MB03-MISSION-001" || input.content !== "# Disposable MB-03 worker edit verified\n") {
    throw Error("Disposable rehearsal publication scope mismatch.");
  }
  return publish(api, lease, assertLease, input, undefined, operation === "reconcile");
}

export function matchesPublicationBranch(input: FencedPrInput): boolean {
  if (input.repository === rehearsalRepository) {
    return input.rehearsal !== undefined && input.branch === rehearsalBranch(input.rehearsal.attempt, input.rehearsal.ackDrill);
  }
  return input.branch === `pbos/mission-${input.missionId}`;
}

async function publish(api: GitHubPrApi, lease: HostedExecutionLease,
  assertLease: (lease: HostedExecutionLease) => Promise<boolean>, input: FencedPrInput,
  successor?: { verifyHeadTree: (head: string) => Promise<void> }, reconcileOnly = false): Promise<FencedPrResult> {
  if (!/^[a-f0-9]{40}$/i.test(input.baseSha) ||
      !/^[a-zA-Z0-9_-]{1,90}$/.test(input.missionId) ||
      !matchesPublicationBranch(input) ||
      !/^docs\/pbos-missions\/[a-zA-Z0-9_-]+\.md$/.test(input.path) ||
      input.path !== `docs/pbos-missions/${input.missionId}.md` ||
      input.content.length < 1 || input.content.length > 20000 ||
      !input.title.trim() || !input.body.trim() ||
      lease.resource !== `pbos:mission:${input.repository}:${input.missionId}` ||
      lease.fencingToken < 1n) {
    throw new Error("Bounded Playbook PR mission lineage or payload invalid.");
  }
  const fence = async () => {
    if (!(await assertLease(lease))) throw new Error("Fenced lease lost: refusing GitHub mutation.");
  };
  await fence();
  const baseRef = input.repository === rehearsalRepository ? rehearsalFixture.baseRef : "main";
  const base = await api.getBranchSha(input.repository,baseRef);
  if (base !== input.baseSha) throw new Error(`Playbook ${baseRef} advanced: mission requires new signed approval.`);
  const tracked = /^MB03-MISSION-(001|002)$/.test(input.missionId);
  const bytes = Buffer.from(input.content, "utf8");
  const outputBlob = createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
  await fence();
  const previousBlob = tracked ? await api.getTrackedFileBlob(input.repository, base, input.path) : undefined;
  if (input.repository === rehearsalRepository && previousBlob !== rehearsalInputBlob) {
    throw Error("Disposable rehearsal input blob changed.");
  }
  if (tracked && previousBlob === outputBlob) throw new Error("Tracked mission proposes no change.");
  const verifyHead = async () => {
    const head = await api.getBranchSha(input.repository, input.branch);
    await api.assertSingleTrackedEdit(input, head, outputBlob);
    return head;
  };
  const verifyExistingDraft = async (existing: GithubDraftReference, expectedHead?: string): Promise<FencedPrResult> => {
    await fence();
    if (tracked) {
      const head = await verifyHead();
      if (existing.headSha !== head || existing.baseSha !== base || (expectedHead !== undefined && head !== expectedHead)) {
        throw new Error("Existing draft PR head differs from the verified edit.");
      }
    }
    const content = await api.getFileContent(input.repository,input.branch,input.path);
    if (content !== input.content) throw new Error("Existing mission PR content differs from the signed payload.");
    if (tracked) {
      await fence();
      const [currentBase, currentHead, currentDraft] = await Promise.all([
        api.getBranchSha(input.repository, baseRef),
        api.getBranchSha(input.repository, input.branch),
        api.findPullRequest(input.repository, input.branch, baseRef)
      ]);
      if (currentBase !== base || currentHead !== existing.headSha || !currentDraft ||
          currentDraft.number !== existing.number || currentDraft.url !== existing.url ||
          currentDraft.baseSha !== base || currentDraft.headSha !== currentHead) {
        throw new Error("Mission draft changed during reconciliation.");
      }
      await fence();
    }
    return {...existing, branch: input.branch, fileOperation: tracked ? "modified" : "added"};
  };
  await fence();
  const existing = await api.findPullRequest(input.repository,input.branch,baseRef);
  if (existing) {
    if (successor) throw Error("SUCCESSOR_EXISTING_PR");
    return verifyExistingDraft(existing);
  }
  await fence();
  if (reconcileOnly) throw Error("Disposable draft absent during read-only reconciliation.");
  // An existing branch without a PR is NOT reused: unknown content could be overwritten.
  let branchExists = false;
  try { await api.getBranchSha(input.repository,input.branch); branchExists=true; }
  catch (error) {
    if (!(error instanceof Error) || error.message !== "GITHUB_BRANCH_NOT_FOUND") throw error;
  }
  if (branchExists) throw new Error("Mission branch already exists without a PR; manual reconciliation required.");
  await fence();
  await api.createBranch(input.repository,input.branch,input.baseSha);
  await fence();
  let writtenHead: string | undefined;
  if (tracked) {
    writtenHead = await api.updateTrackedFile(input);
  } else {
    await api.createFile(input.repository,input.branch,input.path,input.content,
      `docs(pbos): record bounded mission ${input.missionId}`);
  }
  await fence();
  const verifiedHead = tracked ? await verifyHead() : undefined;
  if (tracked && verifiedHead !== writtenHead) throw new Error("Mission branch moved after conditional commit.");
  if (successor && verifiedHead) await successor.verifyHeadTree(verifiedHead);
  if (tracked && await api.getBranchSha(input.repository, baseRef) !== base) {
    throw new Error(`Playbook ${baseRef} advanced before draft creation; reconcile the existing branch.`);
  }
  await fence();
  let pr: GithubDraftReference;
  try {
    pr = await api.createPullRequest(input.repository,input.branch,baseRef,input.title,input.body);
  } catch (error) {
    const forward = successor && input.repository === "sgwalton87/playbook-platform" &&
      input.missionId === "MB03-MISSION-001" && verifiedHead;
    if ((!forward && input.repository !== rehearsalRepository) || !(error instanceof MissingDraftAcknowledgment)) throw error;
    // Only a missing response from this submission permits adoption. Never repeat the POST.
    await fence();
    const observed = await api.findPullRequest(input.repository,input.branch,baseRef);
    if (!observed) throw error;
    return { ...await verifyExistingDraft(observed, verifiedHead), creationAcknowledgment: "RECOVERED_BY_READ_BACK" };
  }
  if (successor) await fence();
  if (!Number.isSafeInteger(pr.number) || pr.number < 1 || pr.url !== `https://github.com/${input.repository}/pull/${pr.number}`) {
    throw new Error("GitHub returned untrusted Playbook PR URL.");
  }
  if (tracked && (pr.headSha !== verifiedHead || pr.baseSha !== base)) throw new Error("New draft PR head differs from the verified edit.");
  return {...pr, branch: input.branch, fileOperation: tracked ? "modified" : "added"};
}
