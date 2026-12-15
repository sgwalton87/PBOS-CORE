/** GitHub App installation-token transport for the existing bounded PR adapter.
 * Installation token must be provisioned by the authenticated host; never stored in code.
 * No merge, workflow dispatch, or arbitrary repository writes are exposed.
 */
import type { FencedPrInput, GithubDraftReference, GitHubPrApi } from "./fenced-playbook-pr-executor";
import { matchesPublicationBranch, MissingDraftAcknowledgment, createFencedRehearsalPr, rehearsalBase, rehearsalInputBlob, rehearsalRepository } from "./fenced-playbook-pr-executor";
import { withRehearsalPublisherFence, type HostedExecutionLease, type RehearsalWorkerFence } from "./hosted-approved-mission";
import { verifyRehearsalWorkerOutput, type RehearsalPublicationContext } from "./rehearsal-worker-output";
import { rehearsalRepositoryId } from "./fenced-playbook-pr-executor";
import { rehearsalBranch, rehearsalFixture } from "./rehearsal-destination";
import forward from "../../infra/mb03/mission-001-forward-candidate.json";
import { evidenceDigest } from "../master-builder/remote-attestation";
import { oneShotMutations } from "../master-builder/one-shot-fetch.cjs";
const platformId = 1273877600;
const platformWriter = 362845364;
type Json = Record<string,unknown>;
const rehearsalPath = "docs/pbos-missions/MB03-MISSION-001.md";
export class GitHubAppPlaybookPrApi implements GitHubPrApi {
  private repository: FencedPrInput["repository"] = "sgwalton87/playbook-platform";
  private forward?: { body?: string; branchSent?: boolean; branchConfirmed?: boolean; commitSent?: boolean; head?: string };
  private fixtureBranch?: string;
  private rehearsalDraft?: { body: string; writerBotId: number };
  constructor(private readonly token: string, private readonly request: typeof fetch = fetch) {
    if (!token.trim()) throw new Error("Missing GitHub App installation token.");
  }
  /** The protected binding contains the provider's token issuance response. Keep it out of logs.
   * Confirm live installation repository selection before the controller touches the interrupted state. */
  static async fromRecoveryWriterGrant(raw: string, requiredUntil: string, request: typeof fetch = fetch) {
    return this.fromGrant(raw, requiredUntil, "sgwalton87/playbook-platform", platformId, request);
  }

  /** Exactly one Platform branch, one conditional edit and one draft. Never promote a rehearsal writer. */
  static async fromForwardWriterGrant(raw: string, requiredUntil: string, request: typeof fetch = oneShotMutations) {
    const client = await this.fromRecoveryWriterGrant(raw, requiredUntil, request);
    const repo = await client.api("GET", client.repo(forward.repository));
    if (repo.id !== platformId || repo.full_name !== forward.repository || repo.default_branch !== "main" ||
        repo.archived !== false || repo.disabled !== false || repo.has_pull_requests !== true)
      throw Error("FORWARD_REPOSITORY_CHANGED");
    client.forward = {};
    return client;
  }

  /** Verify the writer and the exact unused fixture destination before consuming approval. */
  static async verifyRehearsalPublicationReadiness(raw: string, requiredUntil: string, attempt: string, request: typeof fetch = fetch, ackDrill = false): Promise<void> {
    const client = await this.fromGrant(raw, requiredUntil, rehearsalRepository, rehearsalRepositoryId, request);
    client.fixtureBranch = rehearsalBranch(attempt, ackDrill);
    await client.verifyRehearsalRepositorySettings();
    if (await client.getBranchSha(rehearsalRepository, rehearsalFixture.baseRef) !== rehearsalBase ||
        await client.getTrackedFileBlob(rehearsalRepository, rehearsalBase, rehearsalPath) !== rehearsalInputBlob) {
      throw Error("Disposable rehearsal base or reviewed input changed.");
    }
    if (!await client.publicationSlotIsEmpty(rehearsalRepository, client.fixtureBranch)) {
      throw Error("Disposable rehearsal branch or proposal already exists or could not be verified.");
    }
  }

  /** The fixture client is never returned. This operation accepts only the reviewed test bytes.
   * A subsequent call may adopt a draft only for the same recorded execution and worker receipt. */
  static async publishRehearsalOutput(raw: string, requiredUntil: string, authority: HostedExecutionLease | RehearsalWorkerFence,
    current: (lease: HostedExecutionLease) => Promise<boolean>, context: RehearsalPublicationContext,
    checkpoint: Buffer, workerArchive: Buffer, operation: "publish" | "reconcile", request: typeof fetch = fetch) {
    const { execution, writerBotId } = context;
    if ((operation !== "publish" && operation !== "reconcile") ||
        !Number.isSafeInteger(writerBotId) || writerBotId < 1 ||
        !/^projects\/(?:pbos-genesis-staging|211508256780)\/locations\/us-west1\/jobs\/pbos-mb03-playbook-rehearsal\/executions\/pbos-mb03-playbook-rehearsal-[a-z0-9]+$/.test(execution)) {
      throw Error("Disposable publication evidence identity invalid.");
    }
    // A later lease holder can inspect the original draft, but only the worker's owner can publish it.
    if (operation === "reconcile" && "workerLease" in authority) {
      throw Error("Reconciliation requires the disposable repository lease.");
    }
    if (operation === "publish" && (!("workerLease" in authority) || context.binding.fence !== authority.workerLease.ownerId)) {
      throw Error("Disposable worker and publisher lease owners differ.");
    }
    const output = verifyRehearsalWorkerOutput(context, checkpoint, workerArchive);
    const deadline = Date.parse(requiredUntil);
    if (!(deadline > Date.now())) throw Error("RECOVERY_WRITER_GRANT");
    const body = `Disposable rehearsal execution ${execution}\nWorker evidence SHA-256 ${output.workerEvidenceSha256}`;
    const publish = async (lease: HostedExecutionLease, isCurrent: typeof current) => {
      const guard = async (fence: HostedExecutionLease) => await isCurrent(fence) && Date.now() < deadline;
      if (!await guard(lease)) throw Error("Fenced lease lost or publication authority expired.");
      const client = await this.fromGrant(raw, requiredUntil, rehearsalRepository, rehearsalRepositoryId, request);
      if (operation === "publish") await client.verifyRehearsalRepositorySettings();
      client.fixtureBranch = rehearsalBranch(context.executionAttemptNonce, context.ackDrill);
      client.rehearsalDraft = { body, writerBotId };
      const draft = await createFencedRehearsalPr(client, lease, guard, {
        repository: rehearsalRepository, baseSha: rehearsalBase, missionId: "MB03-MISSION-001",
        rehearsal: {attempt: context.executionAttemptNonce, ackDrill: context.ackDrill === true},
        branch: client.fixtureBranch, path: rehearsalPath,
        content: output.content, title: "Review disposable Mission 001 edit", body
      }, operation);
      if (!await guard(lease)) throw Error("Disposable publication authority expired or lost; reconcile the draft.");
      return draft;
    };
    if ("workerLease" in authority) {
      return withRehearsalPublisherFence(authority, context.executionAttemptNonce, current, publish);
    }
    return publish(authority, current);
  }

  private async verifyRehearsalRepositorySettings(): Promise<void> {
    const settings = await this.api("GET", this.repo(rehearsalRepository));
    if (settings?.id !== rehearsalRepositoryId || settings.full_name !== rehearsalRepository || settings.private !== true) {
      throw Error("Disposable rehearsal repository identity or visibility changed.");
    }
    if (settings.archived !== false) throw Error("Disposable rehearsal repository is archived or archive status is unknown.");
    if (settings.disabled !== false) throw Error("Disposable rehearsal repository is disabled or its status is unknown.");
    if (settings.default_branch !== "main") throw Error("Disposable rehearsal default branch differs from the reviewed main branch.");
    if (settings.has_pull_requests !== true) throw Error("Disposable rehearsal pull requests are disabled or availability is unknown.");
  }

  private static async fromGrant(raw: string, requiredUntil: string, repository: FencedPrInput["repository"],
    repositoryId: number, request: typeof fetch) {
    if (!raw || Buffer.byteLength(raw) > 65536) throw Error("RECOVERY_WRITER_GRANT");
    let grant;
    try { grant = JSON.parse(raw); } catch { throw Error("RECOVERY_WRITER_GRANT"); }
    const repo = (r: Json) => r?.id === repositoryId && r.full_name === repository;
    const until = Date.parse(requiredUntil);
    const expiry = Date.parse(grant?.expires_at);
    const permissions = grant?.permissions;
    if (!Number.isFinite(until) || until <= Date.now() || !Number.isFinite(expiry) || expiry < until ||
        typeof grant?.token !== "string" || !grant.token.trim() || /\s/.test(grant.token) ||
        permissions?.contents !== "write" || permissions?.pull_requests !== "write" || permissions?.metadata !== "read" ||
        Object.keys(permissions).length !== 3 || !Array.isArray(grant.repositories) ||
        grant.repositories.length !== 1 || !repo(grant.repositories[0])) throw Error("RECOVERY_WRITER_GRANT");
    const client = new GitHubAppPlaybookPrApi(grant.token, request);
    client.repository = repository;
    const live = await client.api("GET", "/installation/repositories?per_page=2");
    if (live.total_count !== 1 || !Array.isArray(live.repositories) ||
        live.repositories.length !== 1 || !repo(live.repositories[0])) throw Error("RECOVERY_WRITER_REPOSITORY");
    if (repository === rehearsalRepository && live.repositories[0].private !== true) {
      throw Error("REHEARSAL_WRITER_VISIBILITY");
    }
    return client;
  }
  private send(method: string, path: string, body?: Json): Promise<Response> {
    return this.request(`https://api.github.com${path}`,{
      method,redirect:"error",headers:{"Authorization":`Bearer ${this.token}`,"Accept":"application/vnd.github+json",
        "X-GitHub-Api-Version":"2022-11-28","Content-Type":"application/json"},
      body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(15000)
    });
  }
  private async api(method: string, path: string, body?: Json): Promise<Json> {
    const response = await this.send(method, path, body);
    if (!response.ok) {
      if(response.status===404 && path.includes("/git/ref/heads/")) throw new Error("GITHUB_BRANCH_NOT_FOUND");
      throw new Error(`GitHub App API ${method} ${response.status}`);
    }
    return response.status===204?{}:await response.json() as Json;
  }
  private repo(repository:string):string {
    if(repository!==this.repository)throw new Error("GitHub App repository not allowlisted.");
    return "/repos/" + this.repository;
  }
  async readPinnedProposalSource(path: string, sha: string): Promise<string> {
    if (!/^[a-f0-9]{40}$/.test(sha) ||
        !/^(package\.json|\.github\/workflows\/(ci|platform-qa)\.yml|docs\/PPS\/(manifest\.json|PPS-\d{3,4}_[A-Za-z0-9_]+\.md))$/.test(path)) {
      throw new Error("Pinned proposal source is not allowlisted.");
    }
    const j = await this.api("GET", `${this.repo("sgwalton87/playbook-platform")}/contents/${path}?ref=${sha}`);
    if (j.type !== "file" || j.path !== path || j.encoding !== "base64" ||
        typeof j.content !== "string" || j.content.length > 360000) throw new Error("Invalid pinned proposal source response.");
    const content = j.content.replace(/\s/g, "");
    const bytes = Buffer.from(content, "base64");
    if (bytes.toString("base64") !== content) throw new Error("Invalid pinned proposal source encoding.");
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  }
  private allowedProposal(branch: string): boolean {
    if (this.forward) return branch === forward.publication.branch;
    return this.repository === rehearsalRepository ? this.fixtureBranch !== undefined && branch === this.fixtureBranch : /^pbos\/mission-[a-zA-Z0-9_-]{1,90}$/.test(branch);
  }
  private get baseRef(): string {
    return this.repository === rehearsalRepository ? rehearsalFixture.baseRef : "main";
  }
  async getBranchSha(repository:string,branch:string):Promise<string> {
    if(branch !== this.baseRef && !this.allowedProposal(branch))throw new Error("GitHub branch not allowlisted.");
    const j=await this.api("GET",`${this.repo(repository)}/git/ref/heads/${branch}`);
    const target = j.object as Json | undefined;
    if (j.ref !== "refs/heads/" + branch || target?.type !== "commit") throw Error("GitHub ref identity mismatch.");
    const sha = target.sha;
    if(typeof sha!=="string"||!/^[a-f0-9]{40}$/i.test(sha))throw new Error("GitHub ref SHA invalid.");
    return sha;
  }
  /** The interrupted source stays pinned. A different reviewed draft base must
   * be its direct child with an identical complete Git tree. */
  async assertRecoveryPublicationBase(repository: string, source: string, publicationBase: string): Promise<void> {
    if (![source, publicationBase].every(sha => /^[a-f0-9]{40}$/.test(sha)) ||
        await this.getBranchSha(repository, "main") !== publicationBase) throw Error("RECOVERY_PUBLICATION_BASE");
    if (source === publicationBase) return;
    const commit = (sha: string) => this.api("GET", this.repo(repository) + "/git/commits/" + sha);
    const [old, current] = await Promise.all([commit(source), commit(publicationBase)]);
    const tree = (old.tree as Json | undefined)?.sha;
    if (old.sha !== source || current.sha !== publicationBase || typeof tree !== "string" ||
        !/^[a-f0-9]{40}$/.test(tree) || (current.tree as Json | undefined)?.sha !== tree ||
        !Array.isArray(current.parents) || !current.parents.some(parent => parent?.sha === source)) {
      throw Error("RECOVERY_PUBLICATION_LINEAGE");
    }
  }
  async getFileContent(repository:string,branch:string,path:string):Promise<string> {
    if(!this.allowedProposal(branch)||
      !/^docs\/pbos-missions\/[a-zA-Z0-9_-]+\.md$/.test(path))throw new Error("GitHub file read is not allowlisted.");
    const j=await this.api("GET",`${this.repo(repository)}/contents/${path}?ref=${encodeURIComponent(branch)}`);
    if(j.encoding!=="base64"||typeof j.content!=="string"||j.content.length>30000)throw new Error("GitHub file response invalid.");
    const compact=j.content.replace(/\s/g,"");
    const decoded=Buffer.from(compact,"base64");
    if(decoded.toString("base64")!==compact)throw new Error("GitHub file response encoding invalid.");
    return decoded.toString("utf8");
  }
  async createBranch(repository:string,branch:string,fromSha:string):Promise<void> {
    if(!this.allowedProposal(branch) || (repository === rehearsalRepository && fromSha !== rehearsalBase) || !/^[a-f0-9]{40}$/i.test(fromSha))throw new Error("Branch mutation invalid.");
    if (this.forward) {
      if (fromSha !== forward.publication.candidatePublicationBase || this.forward.branchSent)
        throw Error("FORWARD_BRANCH_SCOPE");
      this.forward.branchSent = true;
    }
    const ref = await this.api("POST",`${this.repo(repository)}/git/refs`,{ref:`refs/heads/${branch}`,sha:fromSha});
    if (this.forward) {
      const target = ref.object as Json | undefined;
      if (ref.ref !== "refs/heads/" + branch || target?.type !== "commit" || target.sha !== fromSha)
        throw Error("FORWARD_BRANCH_UNCONFIRMED");
      this.forward.branchConfirmed = true;
    }
  }
  async assertCommitTree(repository: string, revision: string, expectedTree: string) {
    if (!/^[a-f0-9]{40}$/.test(revision) || !/^[a-f0-9]{40}$/.test(expectedTree)) throw Error("SUCCESSOR_TREE_PIN");
    const commit = await this.api("GET", this.repo(repository) + "/git/commits/" + revision);
    if (commit.sha !== revision || (commit.tree as Json | undefined)?.sha !== expectedTree) throw Error("SUCCESSOR_TREE_DRIFT");
  }

  async assertUnpublished(repository: string, branch: string) {
    if (branch !== "pbos/mission-MB03-MISSION-001") throw Error("SUCCESSOR_BRANCH_SCOPE");
    if (!await this.publicationSlotIsEmpty(repository, branch)) throw Error("SUCCESSOR_PUBLICATION_EXISTS_OR_UNKNOWN");
  }

  private async publicationSlotIsEmpty(repository: string, branch: string): Promise<boolean> {
    const repo = this.repo(repository);
    // The exact target, its parent, and its children all prevent Git from creating this branch.
    const target = "refs/heads/" + branch;
    let page = 1;
    let more: boolean;
    do {
      const response = await this.send("GET", repo + "/git/matching-refs/heads/pbos?per_page=100&page=" + page);
      if (!response.ok) throw Error(`GitHub ref inventory GET ${response.status}`);
      const refs = await response.json();
      if (!Array.isArray(refs) || !refs.every(ref => typeof ref?.ref === "string" && ref.ref.startsWith("refs/heads/pbos")
          && ref.ref !== target && !target.startsWith(ref.ref + "/") && !ref.ref.startsWith(target + "/")
          && ref.object?.type === "commit" && typeof ref.object.sha === "string"
          && /^[a-f0-9]{40}$/.test(ref.object.sha))) return false;
      more = (response.headers.get("link") ?? "").includes('rel="next"');
      if (more && refs.length === 0) return false;
      page++;
    } while (more);
    const prs = await this.api("GET", repo + "/pulls?state=all&head=sgwalton87%3A" + encodeURIComponent(branch) + "&per_page=1");
    return Array.isArray(prs) && prs.length === 0;
  }

  async getTrackedFileBlob(repository: string, revision: string, path: string): Promise<string> {
    if (!/^[a-f0-9]{40}$/.test(revision) || !/^docs\/pbos-missions\/MB03-MISSION-(001|002)\.md$/.test(path)) {
      throw new Error("Tracked mission tree lookup is outside its allowed scope.");
    }
    const result = await this.api("GET", `${this.repo(repository)}/git/trees/${revision}?recursive=1`);
    if (result.truncated !== false || !Array.isArray(result.tree)) throw new Error("Incomplete mission Git tree.");
    const matching = result.tree.filter(entry => entry?.path === path);
    const entry = matching[0];
    if (matching.length !== 1 || entry.type !== "blob" || entry.mode !== "100644" ||
        typeof entry.sha !== "string" || !/^[a-f0-9]{40}$/.test(entry.sha)) {
      throw new Error("Expected exactly one tracked regular mission document.");
    }
    return entry.sha;
  }
  async assertSingleTrackedEdit(input: FencedPrInput, head: string, outputBlob: string): Promise<void> {
    if (await this.getTrackedFileBlob(input.repository, head, input.path) !== outputBlob) {
      throw new Error("Mission head has different file bytes.");
    }
    const commit = await this.api("GET", `${this.repo(input.repository)}/commits/${head}?per_page=2`);
    if (commit.sha !== head || !Array.isArray(commit.parents) || commit.parents.length !== 1 ||
        commit.parents[0]?.sha !== input.baseSha || !Array.isArray(commit.files) || commit.files.length !== 1 ||
        commit.files[0]?.filename !== input.path || commit.files[0]?.status !== "modified" ||
        commit.files[0]?.sha !== outputBlob) {
      throw new Error("Mission head must contain only the approved edit directly on the pinned base.");
    }
    if (input.repository === rehearsalRepository) {
      // This tree is reconstructed from the pinned fixture base and the one approved edit.
      await this.assertCommitTree(input.repository, head, rehearsalFixture.outputTree);
    }
  }
  async updateTrackedFile(input: FencedPrInput): Promise<string> {
    this.repo(input.repository);
    if (!this.allowedProposal(input.branch) || !/^MB03-MISSION-(001|002)$/.test(input.missionId) || !matchesPublicationBranch(input) ||
        input.path !== `docs/pbos-missions/${input.missionId}.md` || !/^[a-f0-9]{40}$/.test(input.baseSha)) {
      throw new Error("Tracked mission commit is outside the allowed scope.");
    }
    if (this.forward) {
      if (!this.forward.branchConfirmed || this.forward.commitSent || input.missionId !== forward.missionId ||
          input.path !== forward.publication.path || input.baseSha !== forward.publication.candidatePublicationBase ||
          evidenceDigest(Buffer.from(input.content)) !== forward.publication.contentSha256)
        throw Error("FORWARD_EDIT_SCOPE");
      this.forward.commitSent = true;
    }
    // The Contents API's blob precondition cannot fence a concurrent change to a
    // different path on this branch. GitHub checks expectedHeadOid atomically.
    const result = await this.api("POST", "/graphql", {
      query: "mutation($input: CreateCommitOnBranchInput!) { createCommitOnBranch(input: $input) { commit { oid } } }",
      variables: { input: {
        branch: { repositoryNameWithOwner: input.repository, branchName: input.branch },
        expectedHeadOid: input.baseSha,
        message: { headline: `docs(pbos): record bounded mission ${input.missionId}` },
        fileChanges: { additions: [{ path: input.path, contents: Buffer.from(input.content).toString("base64") }] }
      } }
    });
    const data = result.data as { createCommitOnBranch?: {commit?: {oid?: string}} } | undefined;
    const head = data?.createCommitOnBranch?.commit?.oid;
    if (result.errors || typeof head !== "string" || !/^[a-f0-9]{40}$/.test(head)) {
      throw new Error("GitHub did not confirm a conditional tracked-file commit.");
    }
    if (this.forward) this.forward.head = head;
    return head;
  }
  async createFile(repository:string,branch:string,path:string,content:string,message:string):Promise<void> {
    if(this.forward || repository === rehearsalRepository || !this.allowedProposal(branch)||
      !/^docs\/pbos-missions\/[a-zA-Z0-9_-]+\.md$/.test(path))throw new Error("File mutation invalid.");
    await this.api("PUT",`${this.repo(repository)}/contents/${path}`,{
      branch,message,content:Buffer.from(content,"utf8").toString("base64")
    });
  }
  async findPullRequest(repository:string,branch:string,base:string):Promise<GithubDraftReference|null> {
    if(base!==this.baseRef||!this.allowedProposal(branch))throw new Error("PR lookup invalid.");
    const state = /^pbos\/mission-MB03-MISSION-(001|002)$/.test(branch) || repository === rehearsalRepository ? "all" : "open";
    // A closed or retargeted tracked proposal still accounts for this mission branch.
    const query = new URLSearchParams({state, head: "sgwalton87:" + branch, per_page: "2"});
    if (state === "open") query.set("base", base);
    const response=await this.request(`https://api.github.com${this.repo(repository)}/pulls?${query}`,{
      redirect:"error",headers:{"Authorization":`Bearer ${this.token}`,"Accept":"application/vnd.github+json","X-GitHub-Api-Version":"2022-11-28"},signal:AbortSignal.timeout(15000)});
    if(!response.ok)throw new Error(`GitHub PR lookup failed ${response.status}`);
    const list=await response.json() as Json[];
    if(!Array.isArray(list))throw new Error("Invalid GitHub PR lookup response.");
    if(list.length>1)throw new Error("Multiple matching PRs require reconciliation.");
    if(!list.length)return null;
    return this.validPr(list[0], repository, branch);
  }
  async createPullRequest(repository:string,branch:string,base:string,title:string,body:string):Promise<GithubDraftReference> {
    if(base!==this.baseRef||!this.allowedProposal(branch))throw new Error("PR mutation invalid.");
    const path = this.repo(repository) + "/pulls";
    const payload = {head: branch, base, title, body, draft: true};
    if (this.forward) {
      if (!this.forward.head || this.forward.body || title !== "Review " + forward.missionId + " bounded change" ||
          !/^Forward candidate evidence: (?!0{64})[0-9a-f]{64}$/.test(body)) throw Error("FORWARD_DRAFT_SCOPE");
      // Burn the single POST before I/O, including on a lost acknowledgment.
      this.forward.body = body;
    }
    const j = this.forward || repository === rehearsalRepository
      ? await this.readDraftCreateResponse(path, payload)
      : await this.api("POST", path, payload);
    const created = this.validPr(j, repository, branch);
    if (this.forward) {
      const observed = await this.findPullRequest(repository, branch, base);
      if (!observed || created.number !== observed.number) throw Error("FORWARD_DRAFT_UNCONFIRMED");
    }
    return created;
  }
  private async readDraftCreateResponse(path: string, payload: Json): Promise<Json> {
    let response: Response;
    try {
      response = await this.send("POST", path, payload);
    } catch {
      throw new MissingDraftAcknowledgment();
    }
    if (response.status !== 201) throw Error(`GitHub App API POST ${response.status}`);
    let body: string;
    try {
      body = await response.text();
    } catch {
      throw new MissingDraftAcknowledgment();
    }
    try {
      return JSON.parse(body) as Json;
    } catch {
      throw Error("Invalid GitHub draft creation response.");
    }
  }
  private validPr(j:Json, repository:string, branch:string):GithubDraftReference{
    if (!j || typeof j !== "object") throw new Error("Untrusted GitHub PR response.");
    const url=j.html_url,number=j.number;
    if(typeof url!=="string"||url!==`https://github.com/${this.repository}/pull/${number}`||
      typeof number!=="number"||!Number.isSafeInteger(number)||number<1)throw new Error("Untrusted GitHub PR response.");
    if (/^pbos\/mission-MB03-MISSION-(001|002)$/.test(branch) || repository === rehearsalRepository) {
      const head = j.head as Json | undefined;
      const base = j.base as Json | undefined;
      if (this.forward) {
        const user = j.user as Json | undefined;
        if (!this.forward.body || j.body !== this.forward.body || user?.type !== "Bot" ||
            head?.sha !== this.forward.head || base?.sha !== forward.publication.candidatePublicationBase ||
            user.id !== platformWriter || user.login !== "pbos-mb03-staging-writer[bot]" ||
            (head?.repo as Json | undefined)?.id !== platformId || (base?.repo as Json | undefined)?.id !== platformId)
          throw Error("FORWARD_DRAFT_PROVENANCE");
      }
      if (this.repository === rehearsalRepository && (!this.rehearsalDraft || j.body !== this.rehearsalDraft.body ||
          (j.user as Json | undefined)?.id !== this.rehearsalDraft.writerBotId || (j.user as Json | undefined)?.type !== "Bot" ||
          (head?.repo as Json | undefined)?.id !== rehearsalRepositoryId || (base?.repo as Json | undefined)?.id !== rehearsalRepositoryId)) {
        throw Error("Disposable draft evidence or repository identity mismatch.");
      }
      if (url !== `https://github.com/${repository}/pull/${number}` || j.state !== "open" || j.draft !== true ||
          head?.ref !== branch || typeof head.sha !== "string" || !/^[a-f0-9]{40}$/.test(head.sha) ||
          (head.repo as Json | undefined)?.full_name !== repository ||
          base?.ref !== this.baseRef || typeof base.sha !== "string" || !/^[a-f0-9]{40}$/.test(base.sha) ||
          (base.repo as Json | undefined)?.full_name !== repository) {
        throw new Error("Untrusted mission draft PR lineage.");
      }
      return {url,number,headSha:head.sha,baseSha:base.sha};
    }
    return {url,number};
  }
}
