import { describe,it,expect,vi } from "vitest";
import { GitHubAppPlaybookPrApi } from "../pbos/production-runtime/github-app-playbook-pr-api";
import { rehearsalBase, rehearsalInputBlob } from "../pbos/production-runtime/fenced-playbook-pr-executor";
describe("GitHub App Playbook transport",()=>{
 it("checks the protected writer issuance scope and the token's live repository selection before use",async()=>{
  const until=new Date(Date.now()+60000).toISOString();
  const repo={id:1273877600,full_name:"sgwalton87/playbook-platform"};
  const grant={token:"fixture-token",expires_at:until,repositories:[repo],
    permissions:{contents:"write",metadata:"read",pull_requests:"write"}};
  const http=vi.fn(async()=>Response.json({total_count:1,repositories:[repo]}));
  const open=(values:unknown)=>GitHubAppPlaybookPrApi.fromRecoveryWriterGrant(JSON.stringify(values),until,http);
  for (const invalid of [{token:""}, {expires_at:new Date(0).toISOString()}, {repositories:[repo,repo]},
    {repositories:[{...repo,id:1}]}, {permissions:{...grant.permissions,pull_requests:"read"}},
    {permissions:{...grant.permissions,workflows:"write"}}]) {
    await expect(open({...grant,...invalid})).rejects.toThrow("RECOVERY_WRITER_GRANT");
  }
  expect(http).not.toHaveBeenCalled();
  http.mockResolvedValueOnce(Response.json({total_count:2,repositories:[repo]}));
  await expect(open(grant)).rejects.toThrow("RECOVERY_WRITER_REPOSITORY");
  http.mockResolvedValueOnce(new Response(null,{status:401}));
  await expect(open(grant)).rejects.toThrow("401");
  await expect(open(grant)).resolves.toBeInstanceOf(GitHubAppPlaybookPrApi);
  expect(http).toHaveBeenCalledWith("https://api.github.com/installation/repositories?per_page=2",
    expect.objectContaining({method:"GET",redirect:"error"}));
 });
 it("uses installation auth and opens a draft PR only in Playbook",async()=>{
  const fetcher=vi.fn(async (_url:string,opts:RequestInit)=>new Response(JSON.stringify({html_url:"https://github.com/sgwalton87/playbook-platform/pull/42",number:42}),{status:201}));
  const api=new GitHubAppPlaybookPrApi("test-installation-token",fetcher as unknown as typeof fetch);
  expect(await api.createPullRequest("sgwalton87/playbook-platform","pbos/mission-smoke1","main","Smoke","Evidence")).toEqual({url:"https://github.com/sgwalton87/playbook-platform/pull/42",number:42});
  expect(fetcher).toHaveBeenCalledOnce();
  const [url,options]=fetcher.mock.calls[0] as [string,RequestInit];
  expect(url).toContain("/repos/sgwalton87/playbook-platform/pulls");
  expect((options.headers as Record<string,string>).Authorization).toBe("Bearer test-installation-token");
  expect(JSON.parse(options.body as string).draft).toBe(true);
 });
 it("rejects wrong repository without network access",async()=>{
  const fetcher=vi.fn();
  const api=new GitHubAppPlaybookPrApi("test-installation-token",fetcher as unknown as typeof fetch);
  await expect(api.createPullRequest("other/repo","pbos/mission-smoke1","main","Smoke","Evidence")).rejects.toThrow("allowlisted");
  expect(fetcher).not.toHaveBeenCalled();
 });
 it("reads only the bounded mission file and validates its base64 encoding",async()=>{
  const content="exact signed content";
  const fetcher=vi.fn(async(_url:string,_options?:RequestInit)=>new Response(JSON.stringify({encoding:"base64",content:Buffer.from(content).toString("base64")}),{status:200}));
  const api=new GitHubAppPlaybookPrApi("test-installation-token",fetcher as unknown as typeof fetch);
  await expect(api.getFileContent("sgwalton87/playbook-platform","pbos/mission-smoke1","docs/pbos-missions/smoke1.md")).resolves.toBe(content);
  expect(fetcher.mock.calls[0][0]).toContain("/contents/docs/pbos-missions/smoke1.md?ref=pbos%2Fmission-smoke1");
 });
 it("rejects missing installation token",()=>expect(()=>new GitHubAppPlaybookPrApi("")).toThrow("token"));
});

describe("disposable rehearsal publication preflight", () => {
  const repo = {private: true, id: 1481857849, full_name: "sgwalton87/mb03-staging-rehearsal"};
  const attempt = "964d9946-79c8-4185-bbdf-3594d0a735b5";
  const missionRepo = {id: 1273877600, full_name: "sgwalton87/playbook-platform"};
  const approvedUntil = () => new Date(Date.now() + 60_000).toISOString();
  const grant = (expiresAt: string) => ({token: "fixture-rehearsal-writer", expires_at: expiresAt,
    repositories: [repo], permissions: {contents: "write", pull_requests: "write", metadata: "read"}});

  it.each([
    ["ready", undefined], ["sibling ref", undefined], ["parent exists", "branch or proposal"], ["occupied second page", "branch or proposal"],
    ["child exists", "branch or proposal"], ["archived", "archived"], ["disabled", "disabled"],
    ["PRs off", "pull requests"], ["missing PR setting", "pull requests"], ["default moved", "default branch"],
    ["wrong full repository", "repository identity"], ["public fixture", "REHEARSAL_WRITER_VISIBILITY"],
    ["wrong ref", "ref identity"], ["noncommit ref", "ref identity"], ["unrelated inventory", "branch or proposal"],
    ["base moved", "base or reviewed input"], ["input changed", "base or reviewed input"],
    ["branch exists", "branch or proposal"], ["closed draft exists", "branch or proposal"], ["invalid refs", "branch or proposal"]
  ] as const)("checks the exact fixture by GET before returning readiness when %s", async (scenario, error) => {
    const until = approvedUntil();
    const root = "/repos/" + repo.full_name;
    const branch = `pbos/rehearsal/${attempt}/full`;
    const request = vi.fn<typeof fetch>(async input => {
      const url = new URL(String(input));
      if (url.pathname === "/installation/repositories") return Response.json({total_count: 1, repositories: [{...repo, private: scenario !== "public fixture"}]});
      if (url.pathname === root) return Response.json({...repo, id: scenario === "wrong full repository" ? 1 : repo.id,
        archived: scenario === "archived", disabled: scenario === "disabled", default_branch: scenario === "default moved" ? "trunk" : "main",
        has_pull_requests: scenario === "missing PR setting" ? undefined : scenario !== "PRs off"});
      if (url.pathname === root + "/git/ref/heads/rehearsal/v2") {
        return Response.json({ref: scenario === "wrong ref" ? "refs/heads/other" : "refs/heads/rehearsal/v2",
          object: {type: scenario === "noncommit ref" ? "tag" : "commit", sha: scenario === "base moved" ? "a".repeat(40) : rehearsalBase}});
      }
      if (url.pathname === root + "/git/trees/" + rehearsalBase) {
        return Response.json({truncated: false, tree: [{path: "docs/pbos-missions/MB03-MISSION-001.md",
          type: "blob", mode: "100644", sha: scenario === "input changed" ? "b".repeat(40) : rehearsalInputBlob}]});
      }
      if (url.pathname === root + "/git/matching-refs/heads/pbos") {
        if (scenario === "occupied second page") {
          if (url.searchParams.get("page") === "1") return Response.json([
            {ref: "refs/heads/pbos/mission-MB03-MISSION-001", object: {type: "commit", sha: rehearsalBase}}
          ], {headers: {Link: '<https://api.github.com>; rel="next"'}});
          return Response.json([{ref: "refs/heads/" + branch, object: {type: "commit", sha: rehearsalBase}}]);
        }
        if (scenario === "parent exists" || scenario === "child exists") {
          const name = scenario === "parent exists" ? "pbos" : branch + "/preview";
          return Response.json([{ref: "refs/heads/" + name, object: {type: "commit", sha: rehearsalBase}}]);
        }
        if (scenario === "unrelated inventory") return Response.json([{ref: "refs/heads/unrelated"}]);
        if (scenario === "sibling ref") return Response.json([{ref: "refs/heads/" + branch + "-notes", object: {type: "commit", sha: rehearsalBase}}]);
        if (scenario === "invalid refs") return Response.json({});
        return Response.json(scenario === "branch exists" ? [{ref: "refs/heads/" + branch}] : []);
      }
      expect(url.pathname).toBe(root + "/pulls");
      expect(url.searchParams.get("state")).toBe("all");
      expect(url.searchParams.get("head")).toBe("sgwalton87:" + branch);
      return Response.json(scenario === "closed draft exists" ? [{number: 7, state: "closed"}] : []);
    });
    const result = GitHubAppPlaybookPrApi.verifyRehearsalPublicationReadiness(JSON.stringify(grant(until)), until, attempt, request);
    if (error) await expect(result).rejects.toThrow(error);
    else await expect(result).resolves.toBeUndefined();
    expect(request).toHaveBeenNthCalledWith(1, "https://api.github.com/installation/repositories?per_page=2",
      expect.objectContaining({method: "GET", redirect: "error", body: undefined,
        headers: expect.objectContaining({Authorization: "Bearer fixture-rehearsal-writer"})}));
    expect(request.mock.calls).toHaveLength(scenario === "public fixture" ? 1 :
      ["archived", "disabled", "PRs off", "missing PR setting", "default moved", "wrong full repository"].includes(scenario) ? 2 :
      ["base moved", "wrong ref", "noncommit ref"].includes(scenario) ? 3 : scenario === "input changed" ? 4 :
      ["parent exists", "child exists", "unrelated inventory", "branch exists", "invalid refs"].includes(scenario) ? 5 : 6);
    for (const [, init] of request.mock.calls) expect(init).toMatchObject({method: "GET", body: undefined});
  });

  it("rejects malformed, expired and live-Mission grants before calling GitHub", async () => {
    const until = approvedUntil();
    const request = vi.fn<typeof fetch>();
    for (const raw of ["{", JSON.stringify(grant(new Date(0).toISOString())),
      JSON.stringify({...grant(until), repositories: [missionRepo]})]) {
      await expect(GitHubAppPlaybookPrApi.verifyRehearsalPublicationReadiness(raw, until, attempt, request))
        .rejects.toThrow("RECOVERY_WRITER_GRANT");
    }
    expect(request).not.toHaveBeenCalled();
  });

  it("rejects a rehearsal grant whose live installation can access the Mission repository", async () => {
    const until = approvedUntil();
    const request = vi.fn<typeof fetch>(async () => Response.json({total_count: 1, repositories: [missionRepo]}));
    await expect(GitHubAppPlaybookPrApi.verifyRehearsalPublicationReadiness(JSON.stringify(grant(until)), until, attempt, request))
      .rejects.toThrow("RECOVERY_WRITER_REPOSITORY");
    expect(request).toHaveBeenCalledOnce();
  });
});

describe("Mission 001 tracked-document safeguards", () => {
  const missionId = "MB03-MISSION-001";
  const input = {
    repository: "sgwalton87/playbook-platform" as const, baseSha: "a".repeat(40),
    branch: "pbos/mission-" + missionId, path: "docs/pbos-missions/" + missionId + ".md",
    missionId, content: "reviewed bytes", title: "Fixture", body: "Test"
  };
  const head = "b".repeat(40);
  const blob = "c".repeat(40);
  const entry = {path: input.path, type: "blob", mode: "100644", sha: blob};

  it.each([
    {truncated: true, tree: [entry]},
    {truncated: false, tree: [{...entry, mode: "120000"}]},
    {truncated: false, tree: []}
  ])("requires a regular file in a complete tree", async tree => {
    const api = new GitHubAppPlaybookPrApi("fixture", async () => Response.json(tree));
    await expect(api.getTrackedFileBlob(input.repository, head, input.path)).rejects.toThrow();
  });

  it("rejects a moved branch even when GitHub returns HTTP success", async () => {
    const transport = vi.fn(async () => Response.json({errors: [{type: "STALE_DATA"}]}));
    const api = new GitHubAppPlaybookPrApi("fixture", transport);
    await expect(api.updateTrackedFile(input)).rejects.toThrow("conditional tracked-file commit");
    expect(transport).toHaveBeenCalledOnce();
  });

  it("rejects unrelated changes on a head with the correct target bytes", async () => {
    const api = new GitHubAppPlaybookPrApi("fixture", async url =>
      Response.json(String(url).includes("/git/trees/") ? {truncated: false, tree: [entry]} :
        {sha: head, parents: [{sha: input.baseSha}], files: [
          {filename: input.path, status: "modified", sha: blob},
          {filename: "unreviewed", status: "added", sha: "d".repeat(40)}
        ]}));
    await expect(api.assertSingleTrackedEdit(input, head, blob)).rejects.toThrow("only the approved edit");
  });

  it("accounts for a closed mission proposal even after it was retargeted", async () => {
    const prior = {html_url: "https://github.com/" + input.repository + "/pull/7", number: 7,
      state: "closed", draft: true, head: {ref: input.branch, sha: head, repo: {full_name: input.repository}},
      base: {ref: "archived", sha: input.baseSha, repo: {full_name: input.repository}}};
    const api = new GitHubAppPlaybookPrApi("fixture", async url => {
      const query = new URL(String(url)).searchParams;
      expect(query.get("head")).toBe("sgwalton87:" + input.branch);
      return Response.json(query.has("base") || query.get("state") !== "all" ? [] : [prior]);
    });
    await expect(api.findPullRequest(input.repository, input.branch, "main")).rejects.toThrow("draft PR lineage");
  });

  it.each([{state: "open", draft: false}, {state: "closed", draft: true}])(
    "refuses to replace a mission PR in state $state with draft=$draft", async status => {
      const repo = {full_name: input.repository};
      const api = new GitHubAppPlaybookPrApi("fixture", async url => {
        expect(new URL(String(url)).searchParams.get("state")).toBe("all");
        return Response.json([{
          html_url: "https://github.com/" + input.repository + "/pull/1", number: 1, ...status,
          head: {ref: input.branch, sha: head, repo}, base: {ref: "main", sha: input.baseSha, repo}
        }]);
      });
      await expect(api.findPullRequest(input.repository, input.branch, "main")).rejects.toThrow("draft PR lineage");
    });
});
