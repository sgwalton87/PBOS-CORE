import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { GitHubAppPlaybookPrApi } from "../github-app-playbook-pr-api";
import { rehearsalBase, rehearsalRepository } from "../fenced-playbook-pr-executor";

const repo = { full_name: rehearsalRepository, id: 1481857849 };
const branch = "pbos/mission-MB03-MISSION-001";
const path = "docs/pbos-missions/MB03-MISSION-001.md";
const head = "c".repeat(40);
const until = () => new Date(Date.now() + 60_000).toISOString();
const output = {
    content: "# Disposable MB-03 worker edit verified\n",
    execution: "projects/pbos-genesis-staging/locations/us-west1/jobs/test-job/executions/test-job-fixture",
    workerEvidenceSha256: "8".repeat(64), writerBotId: 123
};
const blob = createHash("sha1").update(`blob ${Buffer.byteLength(output.content)}\0${output.content}`).digest("hex");
const grant = () => JSON.stringify({ token: "fixture", expires_at: new Date(Date.now() + 120_000).toISOString(),
    repositories: [repo], permissions: { contents: "write", pull_requests: "write", metadata: "read" } });
const lease = { resource: `pbos:mission:${rehearsalRepository}:MB03-MISSION-001`, ownerId: "fixture", fencingToken: 1n };

function provider() {
    let tip: string | undefined;
    let body: string | undefined;
    const writes: string[] = [];
    const request: typeof fetch = async (url, options) => {
        const u = new URL(String(url));
        expect(u.origin).toBe("https://api.github.com");
        const method = options?.method ?? "GET";
        const input = options?.body && JSON.parse(String(options.body));
        if (method !== "GET") writes.push(method + " " + u.pathname);
        if (u.pathname === "/installation/repositories") return Response.json({ total_count: 1, repositories: [repo] });
        if (u.pathname === "/graphql") {
            const commit = input.variables.input;
            expect(commit.branch).toEqual({repositoryNameWithOwner: rehearsalRepository, branchName: branch});
            expect(commit.expectedHeadOid).toBe(tip);
            expect(commit.fileChanges.additions).toEqual([{path, contents: Buffer.from(output.content).toString("base64")}]);
            tip = head;
            return Response.json({data: {createCommitOnBranch: {commit: {oid: head}}}});
        }
        const root = "/repos/" + rehearsalRepository;
        expect(u.pathname.startsWith(root + "/")).toBe(true);
        const api = u.pathname.slice(root.length);
        if (api === "/git/ref/heads/main") return Response.json({object: {sha: rehearsalBase}});
        if (api === "/git/ref/heads/" + branch) return tip ? Response.json({object: {sha: tip}}) : new Response(null,{status: 404});
        if (api.startsWith("/git/trees/")) return Response.json({truncated: false, tree: [{
            path, type: "blob", mode: "100644", sha: api.endsWith(rehearsalBase) ? "7e046b0a3b1526a8a683eef2e3a9991c40325094" : blob
        }]});
        if (api === "/commits/" + head) return Response.json({sha: head, parents: [{sha: rehearsalBase}],
            files: [{filename: path, sha: blob, status: "modified"}]});
        if (api === "/contents/" + path) return Response.json({encoding: "base64",content: Buffer.from(output.content).toString("base64")});
        if (api === "/git/refs" && method === "POST") {
            expect(input).toEqual({ref: "refs/heads/" + branch, sha: rehearsalBase});
            tip = rehearsalBase;
            return Response.json({});
        }
        if (api === "/pulls" && method === "POST") {
            expect(input).toMatchObject({head: branch, base: "main", draft: true});
            body = input.body;
            throw Error("fixture lost create acknowledgment");
        }
        if (api === "/pulls" && method === "GET") {
            expect(u.searchParams.get("state")).toBe("all");
            return Response.json(body ? [{number: 7, html_url: `https://github.com/${rehearsalRepository}/pull/7`,
                head: {ref: branch, sha: head, repo}, base: {ref:"main",sha:rehearsalBase,repo},
                draft:true, state:"open", body, user: {type: "Bot", id: 123}}] : []);
        }
        throw Error("Unexpected fixture operation " + method + " " + api);
    };
    return {request, writes};
}

describe("isolated Mission 001 publication", () => {
    it("reads back one exact draft after losing the create response and never writes during reconciliation", async () => {
        const {request,writes} = provider();
        const call = (op: "publish" | "reconcile", fields = output) =>
            GitHubAppPlaybookPrApi.publishRehearsalOutput(grant(),until(),lease,async () => true,fields,op,request);
        await expect(call("reconcile")).rejects.toThrow(/absent/);
        expect(writes).toEqual([]);
        await expect(call("publish")).rejects.toThrow("lost create acknowledgment");
        const original = [...writes];
        expect(original).toEqual(["POST /repos/" + rehearsalRepository + "/git/refs", "POST /graphql",
            "POST /repos/" + rehearsalRepository + "/pulls"]);
        await expect(call("reconcile")).resolves.toMatchObject({number:7, headSha:head, baseSha:rehearsalBase});
        await expect(call("reconcile",{...output,writerBotId:456})).rejects.toThrow(/identity/);
        await expect(call("reconcile",{...output,workerEvidenceSha256:"9".repeat(64)})).rejects.toThrow(/identity/);
        expect(writes).toEqual(original);
    });

    it("keeps the mission and fixture grants separate and refuses a stale lease or different output", async () => {
        const { request,writes } = provider();
        const real = JSON.parse(grant());
        real.repositories = [{id:1273877600, full_name:"sgwalton87/playbook-platform"}];
        await expect(GitHubAppPlaybookPrApi.fromRecoveryWriterGrant(grant(),until(),request)).rejects.toThrow("RECOVERY_WRITER_GRANT");
        await expect(GitHubAppPlaybookPrApi.publishRehearsalOutput(JSON.stringify(real),until(),lease,async()=>true,output,"publish",request))
            .rejects.toThrow("RECOVERY_WRITER_GRANT");
        await expect(GitHubAppPlaybookPrApi.publishRehearsalOutput(grant(),until(),lease,async()=>false,output,"publish",request))
            .rejects.toThrow(/lease lost/);
        await expect(GitHubAppPlaybookPrApi.publishRehearsalOutput(grant(),until(),lease,async()=>true,
            {...output,content:"unexpected"},"publish",request)).rejects.toThrow(/scope mismatch/);
        expect(writes).toEqual([]);
    });
});
