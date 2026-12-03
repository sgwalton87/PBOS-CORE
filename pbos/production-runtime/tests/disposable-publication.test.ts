import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { HostedExecutionLease } from "../hosted-approved-mission";
import { GitHubAppPlaybookPrApi } from "../github-app-playbook-pr-api";
import { rehearsalBase, rehearsalRepository } from "../fenced-playbook-pr-executor";

import { evidenceDigest, evidenceJson, evidenceSignatureInput } from "../../master-builder/remote-attestation";
import { encodeRetainedEvidence } from "../../master-builder/remote-evidence-archive";
import { createRemotePlaybookMission } from "../../master-builder/playbook-remote-mission";
import { REMOTE_PROVISION_DOMAIN, REMOTE_RETURN_DOMAIN, REMOTE_DISPOSAL_DOMAIN } from "../../master-builder/trusted-remote-worker";

const repo = { full_name: rehearsalRepository, id: 1481857849 };
const branch = "pbos/mission-MB03-MISSION-001";
const path = "docs/pbos-missions/MB03-MISSION-001.md";
const head = "c".repeat(40);
const until = () => new Date(Date.now() + 60_000).toISOString();
const output = {
    content: "# Disposable MB-03 worker edit verified\n",
    execution: "projects/pbos-genesis-staging/locations/us-west1/jobs/pbos-mb03-playbook-rehearsal/executions/pbos-mb03-playbook-rehearsal-fixture",
    writerBotId: 123
};
const blob = createHash("sha1").update(`blob ${Buffer.byteLength(output.content)}\0${output.content}`).digest("hex");
const grant = () => JSON.stringify({ token: "fixture", expires_at: new Date(Date.now() + 120_000).toISOString(),
    repositories: [repo], permissions: { contents: "write", pull_requests: "write", metadata: "read" } });
const lease = { resource: `pbos:mission:${rehearsalRepository}:MB03-MISSION-001`, ownerId: "fixture", fencingToken: 1n };

// Synthetic provider signatures over the same checkpoint and archive format produced by the hosted worker.
function workerResult(source = "b2c2259d67f30ca068f32cd1889542991f294e42") {
    const now = Date.now();
    const iso = (offset: number) => new Date(now + offset).toISOString();
    const keys = generateKeyPairSync("ed25519");
    const signed = <T>(domain: string, payload: T) => ({payload,
        signature: sign(null, evidenceSignatureInput(domain, payload), keys.privateKey).toString("hex")});
    const mission = createRemotePlaybookMission(source, "fixture-worker",
        "fixture-state", "964d9946-79c8-4185-bbdf-3594d0a735b5", {missionId: "MB03-MISSION-001", before: "before", after: output.content});
    const binding = {mission, authorityId: "fixture-authority", deadline: iso(60_000), fence: lease.ownerId, approvalDigest: "c".repeat(64)};
    const trust = {authorityId: binding.authorityId, publicKey: keys.publicKey, providerId: "fixture-provider", isolationProfile: "fixture-profile"};
    const identity = {sandboxId: "fixture-sandbox", providerId: trust.providerId, bindingDigest: evidenceDigest(evidenceJson(binding))};
    const manifest = [{path, digest: evidenceDigest(output.content)}];
    const evidence = {schema: "pbos.mb03.hosted-remote-worker.v1", binding, manifest,
        provision: signed(REMOTE_PROVISION_DOMAIN, {...identity, isolationProfile: trust.isolationProfile, issuedAt: iso(-6000),
            expiresAt: iso(50000), credentialExpiresAt: iso(45000)}),
        receipt: signed(REMOTE_RETURN_DOMAIN, {...identity, completedAt: iso(-3000), status: "SUCCEEDED", outputsDigest: evidenceDigest(evidenceJson(manifest))}),
        disposal: signed(REMOTE_DISPOSAL_DOMAIN, {...identity, disposedAt: iso(-2000), status: "STOPPED_AND_REVOKED"})};
    const archive = encodeRetainedEvidence(evidence, 90);
    const record = {schema: "pbos.mb03.hosted-remote-output.v1", missionId: mission.missionId, repository: mission.repository,
        revision: mission.sourceSha, path, contentBase64: Buffer.from(output.content).toString("base64"), remoteEvidenceDigest: evidenceDigest(archive)};
    const checkpoint = Buffer.from(JSON.stringify(record));
    const context = {binding, trust, execution: output.execution, executionStartedAt: now - 8000, executionAttemptNonce: mission.attemptId,
        writerBotId: output.writerBotId, checkpointSha256: evidenceDigest(checkpoint)};
    return {record, evidence, archive, checkpoint, context};
}

function provider(loseCreateResponse = true) {
    let tip: string | undefined;
    let body: string | undefined;
    const writes: string[] = [];
    const draft = () => ({number: 7, html_url: `https://github.com/${rehearsalRepository}/pull/7`,
        head: {ref: branch, sha: head, repo}, base: {ref: "main", sha: rehearsalBase, repo},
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
        if (api === "/git/commits/" + head) return Response.json({sha: head, tree: {sha: "02f46083edff6ae70e76b913b5f8b41cc6aaf7e8"}});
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
            if (loseCreateResponse) throw Error("fixture lost create acknowledgment");
            return Response.json(draft(), {status: 201});
        }
        if (api === "/pulls" && method === "GET") {
            expect(u.searchParams.get("state")).toBe("all");
            return Response.json(body ? [draft()] : []);
        }
        throw Error("Unexpected fixture operation " + method + " " + api);
    };
    return {request, writes};
}

// The issuing host checks its original worker lease. GitHub uses a separate repository row.
function runWithFixtureLeases(raw: string, until: string, destination: HostedExecutionLease,
    current: (lease: HostedExecutionLease) => Promise<boolean>, context: ReturnType<typeof workerResult>["context"],
    checkpoint: Buffer, archive: Buffer, operation: "publish" | "reconcile", request: typeof fetch) {
    if (operation === "reconcile") return GitHubAppPlaybookPrApi.publishRehearsalOutput(
        raw, until, destination, current, context, checkpoint, archive, operation, request);
    const workerLease = {...destination, resource: "pbos:mission:sgwalton87/playbook-platform:MB03-MISSION-001"};
    return GitHubAppPlaybookPrApi.publishRehearsalOutput(raw, until, {
        workerLease, publisherLeases: {
            acquireFencedLease: async () => destination, assertFencedLease: current,
            renewFencedLease: current, releaseFencedLease: async () => {}
        }
    }, current, context, checkpoint, archive, operation, request);
}

describe("isolated Mission 001 publication", () => {
    it("publishes from the checkpoint owner's live source fence with a separately acquired destination lease", async () => {
        const {context, checkpoint, archive} = workerResult();
        const {request, writes} = provider(false);
        const source = {...lease, resource: "pbos:mission:sgwalton87/playbook-platform:MB03-MISSION-001"};
        const destination = {...lease, fencingToken: 7n};
        const store = {
            acquireFencedLease: vi.fn(async (resource: string, owner: string) => {
                expect([resource, owner]).toEqual([lease.resource, source.ownerId]);
                return destination;
            }),
            assertFencedLease: vi.fn(async (candidate: HostedExecutionLease) => candidate === source || candidate === destination),
            renewFencedLease: vi.fn(async (candidate: HostedExecutionLease) => candidate === destination),
            releaseFencedLease: vi.fn(async () => {})
        };
        const current = vi.fn(async (candidate: HostedExecutionLease) => candidate === source);
        const result = await GitHubAppPlaybookPrApi.publishRehearsalOutput(grant(), until(),
            {workerLease: source, publisherLeases: store}, current, context, checkpoint, archive, "publish", request);
        expect(result.number).toBe(7);
        expect(writes).toHaveLength(3);
        expect(current).toHaveBeenCalledWith(source);
        expect(store.assertFencedLease).toHaveBeenCalledWith(destination);
        expect(store.releaseFencedLease).toHaveBeenCalledExactlyOnceWith(destination);
    });

    it.each(["source lost", "destination lost", "destination busy", "different store", "wrong source"] as const)(
        "refuses or stops writes when %s", async condition => {
            const {context, checkpoint, archive} = workerResult();
            const {request, writes} = provider(false);
            const source = {...lease, resource: condition === "wrong source" ? lease.resource :
                "pbos:mission:sgwalton87/playbook-platform:MB03-MISSION-001"};
            const current = async (candidate: HostedExecutionLease) => candidate === source &&
                !(condition === "source lost" && writes.length > 0);
            const store = {
                acquireFencedLease: vi.fn(async () => condition === "destination busy" ? null : lease),
                assertFencedLease: async (candidate: HostedExecutionLease) => candidate === source
                    ? condition !== "different store"
                    : candidate === lease && !(condition === "destination lost" && writes.length > 0),
                renewFencedLease: async () => true,
                releaseFencedLease: vi.fn(async () => {})
            };
            await expect(GitHubAppPlaybookPrApi.publishRehearsalOutput(grant(), until(),
                {workerLease: source, publisherLeases: store}, current, context, checkpoint, archive, "publish", request))
                .rejects.toThrow(/lease/i);
            const lostAfterCreate = condition === "source lost" || condition === "destination lost";
            expect(writes).toEqual(lostAfterCreate ? ["POST /repos/" + rehearsalRepository + "/git/refs"] : []);
            expect(store.releaseFencedLease).toHaveBeenCalledTimes(lostAfterCreate ? 1 : 0);
            expect(store.acquireFencedLease).toHaveBeenCalledTimes(lostAfterCreate || condition === "destination busy" ? 1 : 0);
        });

    it("refuses new publication using only the destination fence", async () => {
        const {context, checkpoint, archive} = workerResult();
        const request = vi.fn(async () => { throw Error("unexpected GitHub call"); });
        await expect(GitHubAppPlaybookPrApi.publishRehearsalOutput(grant(), until(), lease, async () => true,
            context, checkpoint, archive, "publish", request)).rejects.toThrow(/lease owners/);
        expect(request).not.toHaveBeenCalled();
    });

    it("rejects signed worker evidence from another Playbook commit before any GitHub request", async () => {
        const {context, checkpoint, archive} = workerResult("a".repeat(40));
        const request = vi.fn(async () => { throw Error("unexpected GitHub request"); });
        await expect(runWithFixtureLeases(grant(), until(), lease, async () => true,
            context, checkpoint, archive, "publish", request)).rejects.toThrow(/source revision/);
        expect(request).not.toHaveBeenCalled();
    });

    it.each(["publish", "reconcile"] as const)("rejects a readiness-job execution before GitHub %s", async operation => {
        const {context, checkpoint, archive} = workerResult();
        const execution = context.execution.replaceAll("playbook-rehearsal", "playbook-readiness");
        const request = vi.fn(async () => { throw Error("unexpected GitHub request"); });
        await expect(runWithFixtureLeases(grant(), until(), lease, async () => true,
            {...context, execution}, checkpoint, archive, operation, request)).rejects.toThrow(/evidence identity/);
        expect(request).not.toHaveBeenCalled();
    });

    it("stops before draft creation if the complete Git tree differs from the verified output", async () => {
        const {context, checkpoint, archive} = workerResult();
        const {request, writes} = provider();
        const changedTree: typeof fetch = async (url, options) =>
            new URL(String(url)).pathname.endsWith("/git/commits/" + head)
                ? Response.json({sha: head, tree: {sha: "d".repeat(40)}})
                : request(url, options);
        await expect(runWithFixtureLeases(grant(), until(), lease, async () => true,
            context, checkpoint, archive, "publish", changedTree)).rejects.toThrow(/TREE_DRIFT/);
        expect(writes).toEqual(["POST /repos/" + rehearsalRepository + "/git/refs", "POST /graphql"]);
    });

    it("holds draft creation when main advances after the conditional commit", async () => {
        const {context, checkpoint, archive} = workerResult();
        const {request, writes} = provider();
        const advancedBase: typeof fetch = async (url, options) =>
            writes.includes("POST /graphql") && new URL(String(url)).pathname.endsWith("/git/ref/heads/main")
                ? Response.json({object: {sha: "d".repeat(40)}})
                : request(url, options);
        await expect(runWithFixtureLeases(grant(), until(), lease, async () => true,
            context, checkpoint, archive, "publish", advancedBase)).rejects.toThrow(/main advanced/);
        expect(writes).toEqual(["POST /repos/" + rehearsalRepository + "/git/refs", "POST /graphql"]);
    });

    it("returns the acknowledged draft and reads back the same head without a second write", async () => {
        const {request, writes} = provider(false);
        const {context, checkpoint, archive} = workerResult();
        const run = (operation: "publish" | "reconcile") => runWithFixtureLeases(
            grant(), until(), lease, async () => true, context, checkpoint, archive, operation, request);
        const first = await run("publish");
        expect(first).toMatchObject({number: 7, headSha: head, baseSha: rehearsalBase});
        expect(await run("reconcile")).toEqual(first);
        expect(writes).toEqual(["POST /repos/" + rehearsalRepository + "/git/refs", "POST /graphql",
            "POST /repos/" + rehearsalRepository + "/pulls"]);
    });

    it("reads back one exact draft after losing the create response and never writes during reconciliation", async () => {
        const {request,writes} = provider();
        const {context, checkpoint, archive} = workerResult();
        const call = (op: "publish" | "reconcile", fields = context) =>
            runWithFixtureLeases(grant(),until(),lease,async () => true,fields,checkpoint,archive,op,request);
        await expect(call("reconcile")).rejects.toThrow(/absent/);
        expect(writes).toEqual([]);
        await expect(call("publish")).rejects.toThrow("lost create acknowledgment");
        const original = [...writes];
        expect(original).toEqual(["POST /repos/" + rehearsalRepository + "/git/refs", "POST /graphql",
            "POST /repos/" + rehearsalRepository + "/pulls"]);
        await expect(call("reconcile")).resolves.toMatchObject({number:7, headSha:head, baseSha:rehearsalBase});
        await expect(call("reconcile",{...context,writerBotId:456})).rejects.toThrow(/identity/);
        await expect(call("reconcile",{...context,execution:output.execution + "2"})).rejects.toThrow(/identity/);
        expect(writes).toEqual(original);
    });

    it("keeps the mission and fixture grants separate and refuses a stale lease or different output", async () => {
        const { request,writes } = provider();
        const {context, checkpoint, archive} = workerResult();
        const real = JSON.parse(grant());
        real.repositories = [{id:1273877600, full_name:"sgwalton87/playbook-platform"}];
        await expect(GitHubAppPlaybookPrApi.fromRecoveryWriterGrant(grant(),until(),request)).rejects.toThrow("RECOVERY_WRITER_GRANT");
        await expect(runWithFixtureLeases(JSON.stringify(real),until(),lease,async()=>true,context,checkpoint,archive,"publish",request))
            .rejects.toThrow("RECOVERY_WRITER_GRANT");
        await expect(runWithFixtureLeases(grant(),until(),lease,async()=>false,context,checkpoint,archive,"publish",request))
            .rejects.toThrow(/lease lost/);
        expect(writes).toEqual([]);
    });

    it("holds before writing if a former proposal for this head was retargeted away from main", async () => {
        const { context, checkpoint, archive } = workerResult();
        const { request, writes } = provider();
        const inspect: typeof fetch = async (url, options) => {
            const u = new URL(String(url));
            if (u.pathname.endsWith("/pulls") && (options?.method ?? "GET") === "GET" && !u.searchParams.has("base")) {
                return Response.json([{number: 7, html_url: `https://github.com/${rehearsalRepository}/pull/7`,
                    state: "closed", draft: true, head: {ref: branch, sha: head, repo},
                    base: {ref: "elsewhere", sha: rehearsalBase, repo}, user: {type: "Bot", id: 123},
                    body: `Disposable rehearsal execution ${context.execution}\nWorker evidence SHA-256 ${evidenceDigest(archive)}`}]);
            }
            return request(url, options);
        };
        await expect(runWithFixtureLeases(grant(), until(), lease, async () => true,
            context, checkpoint, archive, "publish", inspect)).rejects.toThrow(/draft PR lineage/);
        expect(writes).toEqual([]);
    });

    it("blocks publication under another lease owner before contacting GitHub", async () => {
        const {context, checkpoint, archive} = workerResult();
        let calls = 0;
        const anotherLease = {...lease, ownerId: "replacement-owner", fencingToken: 2n};
        const forbidden = async () => { calls++; throw Error("unexpected GitHub call"); };
        await expect(runWithFixtureLeases(grant(), until(), anotherLease, async () => true,
            context, checkpoint, archive, "publish", forbidden)).rejects.toThrow("worker and publisher lease owners differ");
        expect(calls).toBe(0);
    });

    it("stops after branch creation when authority is revoked and reconciles the partial result read-only", async () => {
        const {context, checkpoint, archive} = workerResult();
        const {request, writes} = provider();
        const publish = () => runWithFixtureLeases(grant(), until(), lease,
            async () => writes.length === 0, context, checkpoint, archive, "publish", request);
        await expect(publish()).rejects.toThrow(/lease lost/);
        const branchWrite = ["POST /repos/" + rehearsalRepository + "/git/refs"];
        expect(writes).toEqual(branchWrite);
        const replacement = {...lease, ownerId: "reconciliation-owner", fencingToken: 2n};
        await expect(runWithFixtureLeases(grant(), until(), replacement, async () => true,
            context, checkpoint, archive, "reconcile", request)).rejects.toThrow(/draft absent/);
        expect(writes).toEqual(branchWrite);
    });

    it("checks the worker signatures, exact bytes and admitted attempt before opening a GitHub connection", async () => {
        const {context, checkpoint, archive, evidence, record} = workerResult();
        let calls = 0;
        const forbidden = async () => { calls++; throw Error("unexpected network call"); };
        const attempt = (ctx = context, bytes = checkpoint, stored = archive) =>
            runWithFixtureLeases(grant(), until(), lease, async () => true, ctx, bytes, stored, "publish", forbidden);
        await expect(attempt({...context, executionAttemptNonce: "other"})).rejects.toThrow(/binding/);
        await expect(attempt({...context, binding: {...context.binding, fence: "different"}})).rejects.toThrow(/lease owners differ/);
        await expect(attempt({...context, executionStartedAt: Date.now() + 1000})).rejects.toThrow(/window/);
        await expect(attempt(context, Buffer.from("{}"))).rejects.toThrow(/checkpoint digest/);
        await expect(attempt(context, checkpoint, Buffer.from("{}"))).rejects.toThrow(/archive/);
        const wrongBytes = Buffer.from(JSON.stringify({...record, contentBase64: "AA=="}));
        await expect(attempt({...context, checkpointSha256: evidenceDigest(wrongBytes)}, wrongBytes)).rejects.toThrow(/scope mismatch/);
        for (const stage of ["provision", "receipt", "disposal"] as const) {
            const altered = encodeRetainedEvidence({...evidence, [stage]: {...evidence[stage], signature: "0".repeat(128)}}, 90);
            const other = Buffer.from(JSON.stringify({...record, remoteEvidenceDigest: evidenceDigest(altered)}));
            await expect(attempt({...context, checkpointSha256: evidenceDigest(other)}, other, altered)).rejects.toThrow(/signature/);
        }
        expect(calls).toBe(0);
    });
});
