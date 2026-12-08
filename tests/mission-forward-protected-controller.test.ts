import { afterEach, describe, expect, it, vi } from "vitest";
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import candidate from "../infra/mb03/mission-001-forward-candidate.json";
import * as claims from "../pbos/production-runtime/mission-forward-claim";
import * as coordinator from "../pbos/production-runtime/hosted-forward-continuation";
import { constructForwardDeploymentDecision } from "../pbos/production-runtime/mission-forward-decision";
import { hostedApprovalSigningBytes } from "../pbos/production-runtime/hosted-signed-mission-approval";
import { assertProtectedForwardDurableLineage, dispatchProtectedForwardContinuation, readProtectedForwardInputs, runProtectedMb03PlaybookCodex }
    from "../pbos/tools/mb03-protected-playbook-codex";

const directories: string[] = [];
afterEach(() => {
    vi.restoreAllMocks();
    for (const directory of directories.splice(0)) rmSync(directory, {recursive: true, force: true});
});

function fixture() {
    const directory = realpathSync(mkdtempSync(join(tmpdir(), "mb03-forward-controller-")));
    directories.push(directory);
    const keys = generateKeyPairSync("ed25519");
    const key = keys.publicKey.export({type: "spki", format: "pem"}).toString();
    const nonce = "8b72d9a3-5b00-48f9-9893-677baf225252";
    const deployment = {...structuredClone(candidate.deployment),
        controllerImage: "us-west1-docker.pkg.dev/pbos-genesis-staging/pbos-executor/mb03-playbook-controller@sha256:" + "a".repeat(64),
        controllerEntrypoint: "b".repeat(64), jobGeneration: "50", jobSpecSha256: "c".repeat(64)};
    const observed = {coreCommit: "d".repeat(40), deployment, observedDeployment: structuredClone(deployment),
        executionCount: candidate.baselineCount, latestExecution: candidate.latestExecution, nonce,
        rehearsalReceiptSha256: "e".repeat(64), rehearsalReviewComment: 123};
    const supplied = constructForwardDeploymentDecision(observed);
    const payload = {schema: "pbos.hosted-forward-continuation.v1" as const, missionId: candidate.missionId,
        repository: candidate.repository, commit: candidate.originalSource, operatorId: "viveca-walton",
        scopeDigest: supplied.decisionSha256, issuedAt: new Date(Date.now() - 1000).toISOString(),
        expiresAt: new Date(Date.now() + 120_000).toISOString(), nonce};
    const approval = {payload, signatureBase64: sign(null, hostedApprovalSigningBytes(payload), keys.privateKey).toString("base64")};
    const decisionFile = join(directory, "decision.json"), rehearsalFile = join(directory, "rehearsal.json");
    writeFileSync(decisionFile, JSON.stringify(supplied), {mode: 0o600});
    // Input parsing is separate from provider authentication. The real observer
    // must reject this intentionally incomplete packet before any dispatch.
    writeFileSync(rehearsalFile, JSON.stringify({unverifiedFixture: true}), {mode: 0o600});
    const env = {PBOS_RECOVERY_APPROVAL_JSON: JSON.stringify(approval), PBOS_SUCCESSOR_OWNER_NONCE: nonce,
        PBOS_FORWARD_DECISION_FILE: decisionFile, PBOS_FORWARD_REHEARSAL_FILE: rehearsalFile,
        PBOS_FORWARD_IMAGE_BUILD_RUN_ID: "123", PBOS_FORWARD_GITHUB_READ_TOKEN: "fixture-read-token"};
    vi.spyOn(claims, "assertForwardCustodianKey").mockImplementation(() => {});
    return {key, nonce, supplied, observed, approval, env};
}

describe("protected forward controller boundary", () => {
    it("retains the live stop before reading any environment or credential", async () => {
        const env = new Proxy({}, {get() {throw Error("Environment accessed before authority");}});
        await expect(runProtectedMb03PlaybookCodex(env, "forward-continuation"))
            .rejects.toThrow("FORWARD_EXECUTION_NOT_AUTHORIZED");
        await expect(dispatchProtectedForwardContinuation(undefined as never))
            .rejects.toThrow("FORWARD_EXECUTION_NOT_AUTHORIZED");
    });

    it("reads the exact signed external packet without claiming it is an observation", () => {
        const f = fixture();
        const parsed = readProtectedForwardInputs(f.env, f.key);
        expect(parsed.supplied).toEqual(f.supplied);
        expect(parsed.rehearsalPacket).toEqual({unverifiedFixture: true});
        expect(parsed.nonce).toBe(f.nonce);
    });

    it.each(["signature", "decision", "nonce", "schema"])("rejects altered %s before a reader is constructed", changed => {
        const f = fixture();
        if (changed === "signature") f.approval.signatureBase64 = Buffer.alloc(64).toString("base64");
        if (changed === "schema") (f.approval.payload as {schema: string}).schema = "pbos.hosted-terminal-successor.v1";
        if (changed === "nonce") f.env.PBOS_SUCCESSOR_OWNER_NONCE = "22222222-2222-4222-8222-222222222222";
        if (changed === "decision") {
            f.supplied.decision.deployment.jobGeneration = "51";
            writeFileSync(f.env.PBOS_FORWARD_DECISION_FILE, JSON.stringify(f.supplied));
        }
        f.env.PBOS_RECOVERY_APPROVAL_JSON = JSON.stringify(f.approval);
        expect(() => readProtectedForwardInputs(f.env, f.key)).toThrow("FORWARD_CONTROLLER_AUTHORITY");
    });

    it("requires a separate provider-read credential and image source reference", () => {
        const f = fixture();
        for (const field of ["PBOS_FORWARD_GITHUB_READ_TOKEN", "PBOS_FORWARD_IMAGE_BUILD_RUN_ID"] as const)
            expect(() => readProtectedForwardInputs({...f.env, [field]: ""}, f.key)).toThrow("FORWARD_CONTROLLER_INPUTS");
    });

    it.each([
        [{consumed: false, clear: true}],
        [{consumed: true, clear: false}],
        [],
        [{consumed: true, clear: true}, {consumed: true, clear: true}]
    ])("rejects missing historical nonce consumption or an existing checkpoint", async (...rows) => {
        const query = vi.fn().mockResolvedValue({rows});
        await expect(assertProtectedForwardDurableLineage({query})).rejects.toThrow("FORWARD_NEON_LINEAGE");
        expect(query.mock.calls[0][0]).toContain("count(nonce)");
        expect(query.mock.calls[0][1][1]).toBe(candidate.missionId);
    });

    it("accepts only the two known consumed parents and an empty checkpoint slot", async () => {
        const query = vi.fn().mockResolvedValue({rows: [{consumed: true, clear: true}]});
        await expect(assertProtectedForwardDurableLineage({query})).resolves.toBeUndefined();
    });

    it("authenticates a fresh observation each time the coordinator asks", async () => {
        const f = fixture();
        vi.spyOn(claims, "assertForwardExecutionAuthorized").mockImplementation(() => {});
        const execute = vi.spyOn(coordinator, "executeForwardCandidate").mockResolvedValue({} as never);
        const observe = vi.fn(async () => ({inputs: structuredClone(f.observed), observation: claims.expectedForwardObservation(f.observed.deployment)}));
        const input = {composition: {adapters: {admission: {trustedPublicKeyPem: f.key}}}, approval: f.approval,
            ownerNonce: f.nonce, github: {}, journal: {readMission001ForwardReservation: vi.fn()},
            supplied: f.supplied, observe, executionName: "pbos-mb03-playbook-codex-fixture"};
        await dispatchProtectedForwardContinuation(input as unknown as Parameters<typeof dispatchProtectedForwardContinuation>[0]);
        expect(execute).toHaveBeenCalledOnce();
        const reobserve = execute.mock.calls[0][5];
        await expect(reobserve()).resolves.toEqual(claims.expectedForwardObservation(f.observed.deployment));
        f.observed.observedDeployment.jobGeneration = "51";
        await expect(reobserve()).rejects.toThrow("FORWARD_DEPLOYMENT_DRIFT");
        expect(observe).toHaveBeenCalledTimes(3);
    });

    it("does not call the coordinator when independent observations disagree", async () => {
        const f = fixture();
        vi.spyOn(claims, "assertForwardExecutionAuthorized").mockImplementation(() => {});
        const execute = vi.spyOn(coordinator, "executeForwardCandidate").mockResolvedValue({} as never);
        f.observed.executionCount++;
        await expect(dispatchProtectedForwardContinuation({
            composition: {adapters: {admission: {trustedPublicKeyPem: f.key}}}, approval: f.approval,
            ownerNonce: f.nonce, supplied: f.supplied,
            observe: async () => ({inputs: f.observed, observation: {}})
        } as unknown as Parameters<typeof dispatchProtectedForwardContinuation>[0])).rejects.toThrow();
        expect(execute).not.toHaveBeenCalled();
    });
});
