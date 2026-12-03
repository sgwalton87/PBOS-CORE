import { describe, expect, it } from "vitest";
import { GitHubDisposableProposalReader } from "../independent-disposable-verifier";

const repository = "fixture/pbos";
const head = "a".repeat(40);
const base = "b".repeat(40);
const policy = { baseRef: "main", workflowId: 42, workflowPath: ".github/workflows/ci.yml",
    workflowDigest: "f".repeat(64), jobName: "verify" };
const run = { id: 88, workflow_id: 42, path: policy.workflowPath, run_attempt: 1, head_sha: head,
    repository: { full_name: repository }, event: "workflow_dispatch", status: "completed", conclusion: "success" };
const job = { id: 300, run_id: 88, run_attempt: 1, head_sha: head, name: "verify", status: "completed", conclusion: "success" };
const pr = { number: 7, html_url: "https://github.com/fixture/pbos/pull/7", state: "open", draft: true,
    head: { sha: head, repo: run.repository }, base: { sha: base, ref: "main", repo: run.repository } };

function verify(pages = [{ total_count: 1, jobs: [job] }], first = run, last = first) {
    let runReads = 0;
    const reader = new GitHubDisposableProposalReader({ async run(bin, args) {
        expect(bin).toBe("gh");
        expect(args[0]).toBe("api");
        expect(args).not.toContain("--method");
        const endpoint = args.at(-1);
        let value;
        if (endpoint?.endsWith("/runs/88")) value = runReads++ === 0 ? first : last;
        else if (endpoint?.includes("/attempts/1/jobs")) value = args.includes("--paginate") ? pages : pages[0];
        else if (endpoint?.endsWith("/pulls/7")) value = pr;
        else throw new Error("Unexpected provider request");
        return { stdout: JSON.stringify(value), stderr: "" };
    } });
    return reader.verify(repository, 7, head, base, 88, policy);
}

describe("independent exact-head CI read-back", () => {
    it("rejects duplicate required checks across pages and incomplete inventories", async () => {
        const pages = [{ total_count: 2, jobs: [job] }, { total_count: 2, jobs: [{ ...job, id: 301 }] }];
        await expect(verify(pages)).rejects.toThrow(/uniquely/);
        await expect(verify(pages.slice(0, 1))).rejects.toThrow(/inventory/);
        await expect(verify([pages[0], pages[0]])).rejects.toThrow(/inventory/);
        await expect(verify([pages[0], { total_count: 2, jobs: [{ ...job, id: 301, name: "lint" }] }]))
            .resolves.toMatchObject({ runAttempt: 1, proposalSha: head });
    });

    it("rejects a green job from a different run, attempt or commit", async () => {
        for (const drift of [{ run_id: 89 }, { run_attempt: 2 }, { head_sha: base }]) {
            await expect(verify([{ total_count: 1, jobs: [{ ...job, ...drift }] }])).rejects.toThrow(/job identity/);
        }
    });

    it("holds on queued, failed, timed-out or superseded CI", async () => {
        await expect(verify(undefined, { ...run, status: "queued" })).rejects.toThrow(/queued/);
        for (const conclusion of ["failure", "timed_out", "cancelled"]) {
            await expect(verify(undefined, { ...run, conclusion })).rejects.toThrow(conclusion);
        }
        await expect(verify(undefined, run, { ...run, run_attempt: 2 })).rejects.toThrow(/changed/);
    });
});
