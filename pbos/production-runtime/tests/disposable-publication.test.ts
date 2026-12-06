import { generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { rehearsalCheckpointMissionId, type HostedExecutionLease } from "../hosted-approved-mission";
import { rehearsalDraftAckDrill } from "../rehearsal-draft-ack-drill";
import { runProtectedMb03PlaybookCodex } from "../../tools/mb03-protected-playbook-codex";
import { GitHubAppPlaybookPrApi } from "../github-app-playbook-pr-api";
import { rehearsalBase, rehearsalRepository } from "../fenced-playbook-pr-executor";

import { evidenceDigest, evidenceJson, evidenceSignatureInput } from "../../master-builder/remote-attestation";
import { encodeRetainedEvidence } from "../../master-builder/remote-evidence-archive";
import { createRemotePlaybookMission, PLAYBOOK_REMOTE_REPOSITORY } from "../../master-builder/playbook-remote-mission";
import { REMOTE_PROVISION_DOMAIN, REMOTE_RETURN_DOMAIN, REMOTE_DISPOSAL_DOMAIN } from "../../master-builder/trusted-remote-worker";

import { branch, grant, head, output, path, provider, repo, until } from "./fixtures/disposable-publication-provider";

const lease = { resource: `pbos:mission:${rehearsalRepository}:MB03-MISSION-001`, ownerId: "fixture", fencingToken: 1n };
const sourceResource = (attemptId: string) => `pbos:mission:${PLAYBOOK_REMOTE_REPOSITORY}:${rehearsalCheckpointMissionId(attemptId)}`;

// Synthetic provider signatures over the same checkpoint and archive format produced by the hosted worker.
const attemptId = "964d9946-79c8-4185-bbdf-3594d0a735b5";
function workerResult(source = "b2c2259d67f30ca068f32cd1889542991f294e42", namespace = "mb03-rehearsal-" + attemptId) {
    const now = Date.now();
    const iso = (offset: number) => new Date(now + offset).toISOString();
    const keys = generateKeyPairSync("ed25519");
    const signed = <T>(domain: string, payload: T) => ({payload,
        signature: sign(null, evidenceSignatureInput(domain, payload), keys.privateKey).toString("hex")});
    const mission = createRemotePlaybookMission(source, "fixture-worker",
        namespace, attemptId, {missionId: "MB03-MISSION-001", before: "before", after: output.content});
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

// The issuing host checks its original worker lease. GitHub uses a separate repository row.
function runWithFixtureLeases(raw: string, until: string, destination: HostedExecutionLease,
    current: (lease: HostedExecutionLease) => Promise<boolean>, context: ReturnType<typeof workerResult>["context"],
    checkpoint: Buffer, archive: Buffer, operation: "publish" | "reconcile", request: typeof fetch) {
    if (operation === "reconcile") return GitHubAppPlaybookPrApi.publishRehearsalOutput(
        raw, until, destination, current, context, checkpoint, archive, operation, request);
    const workerLease = {...destination, resource: sourceResource(context.binding.mission.attemptId)};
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
        const source = {...lease, resource: sourceResource(context.executionAttemptNonce)};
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

    it.each(["source lost", "destination lost", "destination busy", "different store", "wrong source", "wrong attempt"] as const)(
        "refuses or stops writes when %s", async condition => {
            const {context, checkpoint, archive} = workerResult();
            const {request, writes} = provider(false);
            const attemptId = condition === "wrong attempt" ? "b185f276-bf72-4b50-88cd-d2b445e17cc5" : context.executionAttemptNonce;
            const source = {...lease, resource: condition === "wrong source" ? lease.resource : sourceResource(attemptId)};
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

    it.each(["publish", "reconcile"] as const)("rejects a signed archive for a different rehearsal namespace before GitHub %s", async operation => {
        const {context, checkpoint, archive} = workerResult(undefined, "mb03-rehearsal-11111111-1111-4111-8111-111111111111");
        const {request, writes} = provider(false);
        const transport = vi.fn(request);
        await expect(runWithFixtureLeases(grant(), until(), lease, async () => true,
            context, checkpoint, archive, operation, transport)).rejects.toThrow(/attempt or state namespace mismatch/);
        expect(transport).not.toHaveBeenCalled();
        expect(writes).toEqual([]);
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

    it("holds draft creation when the rehearsal base advances after the conditional commit", async () => {
        const {context, checkpoint, archive} = workerResult();
        const {request, writes} = provider();
        const advancedBase: typeof fetch = async (url, options) =>
            writes.includes("POST /graphql") && new URL(String(url)).pathname.endsWith("/git/ref/heads/rehearsal/v2")
                ? Response.json({ref: "refs/heads/rehearsal/v2", object: {type: "commit", sha: "d".repeat(40)}})
                : request(url, options);
        await expect(runWithFixtureLeases(grant(), until(), lease, async () => true,
            context, checkpoint, archive, "publish", advancedBase)).rejects.toThrow("rehearsal/v2 advanced");
        expect(writes).toEqual(["POST /repos/" + rehearsalRepository + "/git/refs", "POST /graphql"]);
    });

    it("checks only the signed draft destination before admission, including closed proposals", async () => {
        const drillBranch = `pbos/rehearsal/${attemptId}/ack-drill`;
        const {request} = provider();
        const inventory: typeof fetch = async (url, options) => {
            const endpoint = new URL(String(url));
            if (endpoint.pathname.endsWith("/git/matching-refs/heads/pbos")) return Response.json([]);
            if (endpoint.pathname.endsWith("/pulls")) {
                expect(endpoint.searchParams.get("state")).toBe("all");
                return Response.json(endpoint.searchParams.get("head") === "sgwalton87:" + drillBranch ? [{state: "closed"}] : []);
            }
            return request(url, options);
        };
        await expect(GitHubAppPlaybookPrApi.verifyRehearsalPublicationReadiness(grant(), until(), attemptId, inventory))
            .resolves.toBeUndefined();
        await expect(GitHubAppPlaybookPrApi.verifyRehearsalPublicationReadiness(grant(), until(), attemptId, inventory, true))
            .rejects.toThrow("already exists");
    });

    it.each(["accepted", "missing request ID", "no original response", "wrong original head"] as const)(
        "retains evidence only for a matched GitHub create and real publisher read-back: %s", async outcome => {
            const {request, writes} = provider(outcome === "no original response", `pbos/rehearsal/${attemptId}/ack-drill`);
            const {context, checkpoint, archive} = workerResult();
            const github: typeof fetch = async (url, init) => {
                const response = await request(url, init);
                if (init?.method !== "POST" || !String(url).endsWith("/pulls")) return response;
                if (outcome === "wrong original head") {
                    const pr = await response.json() as {head: {sha: string}};
                    pr.head.sha = "e".repeat(40);
                    return Response.json(pr, {status: 201, headers: {"x-github-request-id": "TEST:123"}});
                }
                if (outcome === "accepted") response.headers.set("x-github-request-id", "TEST:123");
                return response;
            };
            const drill = rehearsalDraftAckDrill(github, context.writerBotId, attemptId);
            const drillContext = { ...context, ackDrill: true };
            const draft = await runWithFixtureLeases(grant(), until(), lease, async () => true,
                drillContext, checkpoint, archive, "publish", drill.transport);
            if (outcome === "accepted") {
                expect(drill.evidence(draft)).toEqual({createAttempts: 1, withheld: {number: 7, head, requestId: "TEST:123"}, recovered: draft});
                await expect(drill.transport("https://api.github.com/repos/" + rehearsalRepository + "/pulls",
                    {method: "POST"})).rejects.toThrow("second draft");
                expect(() => drill.evidence(draft)).toThrow();
            } else {
                expect(() => drill.evidence(draft)).toThrow();
            }
            expect(writes.filter(w => w.endsWith("/pulls"))).toHaveLength(1);
        });

    it("refuses the drill on the signed mission, recovery and read-only paths before contacting a provider", async () => {
        for (const mode of [false, "terminal-successor", "recover-plan-ready", "verify-rehearsal-bindings", true] as const) {
            await expect(runProtectedMb03PlaybookCodex({PBOS_REHEARSAL_DRAFT_ACK_DRILL: "withhold-one-create-response"}, mode))
                .rejects.toThrow("requires the disposable rehearsal");
        }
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

    it.each(["main moves", "head moves", "draft disappears", "draft changes"] as const)(
        "refuses read-only reconciliation when %s during the draft content read", async drift => {
            const { request, writes } = provider(false);
            const { context, checkpoint, archive } = workerResult();
            await runWithFixtureLeases(grant(), until(), lease, async () => true,
                context, checkpoint, archive, "publish", request);
            const originalWrites = [...writes];
            let contentRead = false;
            const changed: typeof fetch = async (url, options) => {
                const endpoint = new URL(String(url)).pathname;
                if (contentRead) {
                    if (drift === "main moves" && endpoint.endsWith("/git/ref/heads/rehearsal/v2") ||
                        drift === "head moves" && endpoint.endsWith("/git/ref/heads/" + branch)) {
                        return Response.json({ref: endpoint.endsWith("/rehearsal/v2") ? "refs/heads/rehearsal/v2" : "refs/heads/" + branch,
                            object: {type: "commit", sha: "d".repeat(40)}});
                    }
                    if (drift === "draft disappears" && endpoint.endsWith("/pulls")) return Response.json([]);
                    if (drift === "draft changes" && endpoint.endsWith("/pulls")) {
                        const drafts = await (await request(url, options)).json();
                        if (!Array.isArray(drafts) || drafts.length !== 1) throw Error("Expected one fixture draft");
                        const [draft] = drafts;
                        return Response.json([{...draft, number: 8, html_url: `https://github.com/${rehearsalRepository}/pull/8`}]);
                    }
                }
                if (endpoint.endsWith("/contents/" + path)) contentRead = true;
                return request(url, options);
            };
            await expect(runWithFixtureLeases(grant(), until(), lease, async () => true,
                context, checkpoint, archive, "reconcile", changed)).rejects.toThrow(/draft changed during reconciliation/);
            expect(writes).toEqual(originalWrites);
        });

    it.each([
        ["provider rejection", () => new Response(null, {status: 422}), "GitHub App API POST 422"],
        ["unexpected success status", () => new Response(null, {status: 202}), "GitHub App API POST 202"],
        ["malformed response", () => new Response("{", {status: 201}), "Invalid GitHub draft creation response"],
        ["null response", () => Response.json(null, {status: 201}), "Untrusted GitHub PR response"],
        ["conflicting draft identity", () => Response.json({number: 8}, {status: 201}), "Untrusted GitHub PR response"]
    ] as const)("keeps a %s distinct from a lost acknowledgment even when a matching draft is visible", async (_, reply, reason) => {
        const {request, writes} = provider(false);
        const {context, checkpoint, archive} = workerResult();
        const createResponse: typeof fetch = async (url, init) => {
            const response = await request(url, init);
            return init?.method === "POST" && new URL(String(url)).pathname.endsWith("/pulls") ? reply() : response;
        };
        const run = (mode: "publish" | "reconcile") => runWithFixtureLeases(
            grant(), until(), lease, async () => true, context, checkpoint, archive, mode, createResponse);
        await expect(run("publish")).rejects.toThrow(reason);
        const draft = await run("reconcile");
        expect(draft.number).toBe(7);
        expect(draft.creationAcknowledgment).toBeUndefined();
        expect(writes).toEqual(["POST /repos/" + rehearsalRepository + "/git/refs", "POST /graphql",
            "POST /repos/" + rehearsalRepository + "/pulls"]);
    });

    it("recovers once when the create response stream fails after the 201 headers", async () => {
        const {request, writes} = provider(false);
        const {context, checkpoint, archive} = workerResult();
        const interrupted: typeof fetch = async (url, init) => {
            const response = await request(url, init);
            if (init?.method !== "POST" || !new URL(String(url)).pathname.endsWith("/pulls")) return response;
            const stream = new ReadableStream({start(controller) { controller.error(new Error("fixture stream interrupted")); }});
            return new Response(stream, {status: 201});
        };
        const draft = await runWithFixtureLeases(grant(), until(), lease, async () => true,
            context, checkpoint, archive, "publish", interrupted);
        expect(draft).toMatchObject({number: 7, headSha: head, creationAcknowledgment: "RECOVERED_BY_READ_BACK"});
        expect(writes.filter(entry => entry.endsWith("/pulls"))).toHaveLength(1);
    });

    it("returns one exact draft after losing the create response and never writes during reconciliation", async () => {
        const {request,writes} = provider();
        const {context, checkpoint, archive} = workerResult();
        const call = (op: "publish" | "reconcile", fields = context) =>
            runWithFixtureLeases(grant(),until(),lease,async () => true,fields,checkpoint,archive,op,request);
        await expect(call("reconcile")).rejects.toThrow(/absent/);
        expect(writes).toEqual([]);
        const draft = await call("publish");
        expect(draft).toMatchObject({number:7, headSha:head, baseSha:rehearsalBase,
            creationAcknowledgment: "RECOVERED_BY_READ_BACK"});
        const original = [...writes];
        expect(original).toEqual(["POST /repos/" + rehearsalRepository + "/git/refs", "POST /graphql",
            "POST /repos/" + rehearsalRepository + "/pulls"]);
        await expect(call("reconcile")).resolves.toMatchObject({number:7, headSha:head, baseSha:rehearsalBase});
        await expect(call("reconcile",{...context,writerBotId:456})).rejects.toThrow(/identity/);
        await expect(call("reconcile",{...context,execution:output.execution + "2"})).rejects.toThrow(/identity/);
        expect(writes).toEqual(original);
    });

    it.each([
        ["draft absent", "lost create acknowledgment"],
        ["different writer", "Disposable draft evidence or repository identity mismatch"],
        ["different commit", "Existing draft PR head differs from the verified edit"],
        ["lease lost", "Fenced lease lost"]
    ] as const)("holds publication after the lost create response when %s", async (scenario, reason) => {
        const { request, writes } = provider();
        const { context, checkpoint, archive } = workerResult();
        const pullRequestWrite = "POST /repos/" + rehearsalRepository + "/pulls";
        const draftWritten = () => writes.includes(pullRequestWrite);
        const readsAfterWrite: string[] = [];
        const replacementHead = "d".repeat(40);
        const readBack: typeof fetch = async (url, init) => {
            if (!draftWritten() || (init?.method ?? "GET") !== "GET") return request(url, init);
            const path = new URL(String(url)).pathname;
            readsAfterWrite.push(path);
            if (path.endsWith("/pulls")) {
                if (scenario === "draft absent") return Response.json([]);
                const drafts = await (await request(url, init)).json();
                if (!Array.isArray(drafts) || drafts.length !== 1) throw Error("Expected one fixture draft");
                const [draft] = drafts;
                if (scenario === "different writer") return Response.json([{ ...draft, user: { ...draft.user, id: 456 } }]);
                if (scenario === "different commit") return Response.json([{ ...draft, head: { ...draft.head, sha: replacementHead } }]);
            }
            if (scenario === "different commit") {
                if (path.endsWith("/git/ref/heads/" + branch)) return Response.json({ref: "refs/heads/" + branch, object: {type: "commit", sha: replacementHead}});
                if (path.endsWith("/commits/" + replacementHead)) {
                    const commit = await (await request(String(url).replace(replacementHead, head), init)).json() as Record<string, unknown>;
                    return Response.json({ ...commit, sha: replacementHead });
                }
            }
            return request(url, init);
        };
        const current = async () => scenario !== "lease lost" || !draftWritten();
        await expect(runWithFixtureLeases(grant(), until(), lease, current, context,
            checkpoint, archive, "publish", readBack)).rejects.toThrow(reason);
        expect(writes).toEqual(["POST /repos/" + rehearsalRepository + "/git/refs", "POST /graphql", pullRequestWrite]);
        if (scenario === "lease lost") expect(readsAfterWrite).toEqual([]);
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

    it("holds before writing if a former proposal for this head was retargeted away from the pinned base", async () => {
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
        await expect(attempt({...context, executionAttemptNonce: "other"})).rejects.toThrow(/attempt or state namespace mismatch/);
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
