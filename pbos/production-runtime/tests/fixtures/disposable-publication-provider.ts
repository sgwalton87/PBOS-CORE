import { createHash } from "node:crypto";
import { expect } from "vitest";
import { rehearsalBase, rehearsalRepository } from "../../fenced-playbook-pr-executor";

export const repo = { private: true, full_name: rehearsalRepository, id: 1481857849 };
export const branch = "pbos/rehearsal/964d9946-79c8-4185-bbdf-3594d0a735b5/full";
export const path = "docs/pbos-missions/MB03-MISSION-001.md";
export const head = "c".repeat(40);
export const until = () => new Date(Date.now() + 60_000).toISOString();
export const output = {
    content: "# Disposable MB-03 worker edit verified\n",
    execution: "projects/pbos-genesis-staging/locations/us-west1/jobs/pbos-mb03-playbook-rehearsal/executions/pbos-mb03-playbook-rehearsal-fixture",
    writerBotId: 123
};
export const blob = createHash("sha1").update(`blob ${Buffer.byteLength(output.content)}\0${output.content}`).digest("hex");
export const grant = () => JSON.stringify({ token: "fixture", expires_at: new Date(Date.now() + 120_000).toISOString(),
    repositories: [repo], permissions: { contents: "write", pull_requests: "write", metadata: "read" } });

export function provider(loseCreateResponse = true, targetBranch: string = branch) {
    let tip: string | undefined;
    let body: string | undefined;
    const writes: string[] = [];
    const draft = () => ({number: 7, html_url: `https://github.com/${rehearsalRepository}/pull/7`,
        head: {ref: targetBranch, sha: head, repo}, base: {ref: "rehearsal/v2", sha: rehearsalBase, repo},
        draft: true, state: "open", body, user: {type: "Bot", id: 123}});
    const request: typeof fetch = async (url, options) => {
        const u = new URL(String(url));
        expect(u.origin).toBe("https://api.github.com");
        const method = options?.method ?? "GET";
        const input = options?.body && JSON.parse(String(options.body));
        if (method !== "GET") writes.push(method + " " + u.pathname);
        if (u.pathname === "/installation/repositories") return Response.json({ total_count: 1, repositories: [repo] });
        if (u.pathname === "/graphql") {
            const commit = input.variables.input;
            expect(commit.branch).toEqual({repositoryNameWithOwner: rehearsalRepository, branchName: targetBranch});
            expect(commit.expectedHeadOid).toBe(tip);
            expect(commit.fileChanges.additions).toEqual([{path, contents: Buffer.from(output.content).toString("base64")}]);
            tip = head;
            return Response.json({data: {createCommitOnBranch: {commit: {oid: head}}}});
        }
        const root = "/repos/" + rehearsalRepository;
        if (u.pathname === root && method === "GET") return Response.json({...repo,
            archived: false, disabled: false, default_branch: "main", has_pull_requests: true});
        expect(u.pathname.startsWith(root + "/")).toBe(true);
        const api = u.pathname.slice(root.length);
        if (api === "/git/ref/heads/rehearsal/v2") return Response.json({ref: "refs/heads/rehearsal/v2", object: {type: "commit", sha: rehearsalBase}});
        if (api === "/git/ref/heads/" + targetBranch) return tip ? Response.json({ref: "refs/heads/" + targetBranch, object: {type: "commit", sha: tip}}) : new Response(null,{status: 404});
        if (api.startsWith("/git/trees/")) return Response.json({truncated: false, tree: [{
            path, type: "blob", mode: "100644", sha: api.endsWith(rehearsalBase) ? "7e046b0a3b1526a8a683eef2e3a9991c40325094" : blob
        }]});
        if (api === "/git/commits/" + head) return Response.json({sha: head, tree: {sha: "389fa7d0549ea9f4786b10b8042d97b4e2024b2c"}});
        if (api === "/commits/" + head) return Response.json({sha: head, parents: [{sha: rehearsalBase}],
            files: [{filename: path, sha: blob, status: "modified"}]});
        if (api === "/contents/" + path) return Response.json({encoding: "base64",content: Buffer.from(output.content).toString("base64")});
        if (api === "/git/refs" && method === "POST") {
            expect(input).toEqual({ref: "refs/heads/" + targetBranch, sha: rehearsalBase});
            tip = rehearsalBase;
            return Response.json({});
        }
        if (api === "/pulls" && method === "POST") {
            expect(input).toMatchObject({head: targetBranch, base: "rehearsal/v2", draft: true});
            body = input.body;
            if (loseCreateResponse) throw Error("fixture lost create acknowledgment");
            return Response.json(draft(), {status: 201});
        }
        if (api === "/pulls" && method === "GET") {
            expect(u.searchParams.get("state")).toBe("all");
            expect(u.searchParams.get("head")).toBe("sgwalton87:" + targetBranch);
            return Response.json(body ? [draft()] : []);
        }
        throw Error("Unexpected fixture operation " + method + " " + api);
    };
    return {request, writes};
}
