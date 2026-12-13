import { afterEach, describe, expect, it, vi } from "vitest";
import { createPublicKey, generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import candidate from "../infra/mb03/mission-001-forward-candidate.json";
import { forwardDecisions, verifyForwardDecisions } from "../pbos/production-runtime/mission001-a1-decisions";
import { a1SigningBytes, requireA1Trust, requireStorageTrust, verifyA1Signature } from "../pbos/master-builder/storage-handoff";
import trust from "../pbos/master-builder/mb03-storage-trust.json";
import * as claims from "../pbos/production-runtime/mission-forward-claim";
import * as coordinator from "../pbos/production-runtime/hosted-forward-continuation";
import { constructForwardDeploymentDecision } from "../pbos/production-runtime/mission-forward-decision";
import { hostedApprovalSigningBytes } from "../pbos/production-runtime/hosted-signed-mission-approval";
import { ed25519PublicPemFingerprint, evidenceDigest, evidenceJson } from "../pbos/master-builder/remote-attestation";
import { recoveryKeyFingerprint } from "../pbos/tools/mb03-sign-mission";
import { preflightProtectedForward, assertProtectedForwardDurableLineage, dispatchProtectedForwardContinuation, readProtectedForwardInputs, runProtectedMb03PlaybookCodex }
    from "../pbos/tools/mb03-protected-playbook-codex";

const directories: string[] = [];
afterEach(() => {
    vi.restoreAllMocks();
    for (const directory of directories.splice(0)) rmSync(directory, {recursive: true, force: true});
});

function receiptFixture() {
    const hash = (v: unknown) => evidenceDigest(evidenceJson(v));
    const controllerIdentity = {mission:"pbos-mb03-a1-controller@pbos-genesis-staging.iam.gserviceaccount.com",
        rehearsal:candidate.deployment.controllerIdentity};
    const mission = {isolationPolicy: candidate.missionIsolationProfile, controllerIdentity:controllerIdentity.mission};
    const rehearsal = {isolationPolicy: "b".repeat(64), controllerIdentity:controllerIdentity.rehearsal};
    const isolationPolicy = {mission: mission.isolationPolicy, rehearsal: rehearsal.isolationPolicy};
    const execution = "pbos-mb03-playbook-rehearsal-fixture";
    return {reviewComment: 123, receipt: {
        schema: "pbos.mb03.disposable-rehearsal.forward.v2", status: "PASS", missionId: candidate.missionId,
        execution, verifiedAt: new Date(Date.now()-5000).toISOString(), expiresAt: new Date(Date.now()+60000).toISOString(),
        plannedDeployment: structuredClone(candidate.deployment), missionContract: mission, observedContract: rehearsal,
        forwardParity: {reviewComment: 456, record: {schema: "pbos.mb03.scope-aware-parity.v1",
            missionExecutionAuthorized: false, missionContractSha256: hash(mission), rehearsalContractSha256: hash(rehearsal),
            isolationProfiles: isolationPolicy, differences: {isolationPolicy, controllerIdentity}}},
        workerShutdownProof: {archive: {value: {provision: {payload: {isolationProfile: rehearsal.isolationPolicy}}}}},
        checks: Object.fromEntries(["workerEdit", "brokerStream", "exactDiff", "draftPublication", "exactHeadCI",
            "workerShutdown", "credentialRetirement", "independentExecutionReceipt"].map(name =>
                [name, {execution, evidenceSha256: "c".repeat(64)}]))
    }};
}

// The reviewed registry can be empty or populated. These tests always inject synthetic roots.
const fixtureTrust: {a1Keys: Partial<ReturnType<typeof requireA1Trust>>; revoked: string[]} = trust;
function trustedFixture(validatorOwner = "github:368415379") {
    const entry = (owner: string, char: string) => ({owner, publicKey: char.repeat(64),
        validFrom: new Date(Date.now()-60_000).toISOString(), validUntil: new Date(Date.now()+60_000).toISOString()});
    vi.spyOn(fixtureTrust, "a1Keys", "get").mockReturnValue({
        reviewer:entry("github:359396399","a"), validator:entry(validatorOwner,"b")
    });
}

function fixture(packet?: ReturnType<typeof receiptFixture>, legacy = false) {
    const directory = realpathSync(mkdtempSync(join(tmpdir(), "mb03-forward-controller-")));
    directories.push(directory);
    const keys = generateKeyPairSync("ed25519");
    const key = keys.publicKey.export({type: "spki", format: "pem"}).toString();
    const nonce = "8b72d9a3-5b00-48f9-9893-677baf225252";
    const deployment = {...structuredClone(candidate.deployment),
        controllerImage: "us-west1-docker.pkg.dev/pbos-genesis-staging/pbos-executor/mb03-playbook-controller@sha256:" + "a".repeat(64),
        controllerEntrypoint: "b".repeat(64), jobGeneration: "54",
        controllerIdentity: "pbos-mb03-a1-controller@pbos-genesis-staging.iam.gserviceaccount.com", jobSpecSha256: "c".repeat(64)};
    if (packet) packet.receipt.plannedDeployment = structuredClone(deployment);
    const observed = {coreCommit: "d".repeat(40), deployment, observedDeployment: structuredClone(deployment),
        executionCount: candidate.baselineCount, latestExecution: candidate.latestExecution, nonce,
        rehearsalReceiptSha256: packet ? evidenceDigest(evidenceJson(packet.receipt)) : "e".repeat(64), rehearsalReviewComment: 123};
    const supplied = constructForwardDeploymentDecision(observed);
    const payload = {schema: "pbos.hosted-forward-continuation.v1" as const, missionId: candidate.missionId,
        repository: candidate.repository, commit: candidate.originalSource, operatorId: "viveca-walton",
        scopeDigest: supplied.decisionSha256, issuedAt: new Date(Date.now() - 1000).toISOString(),
        expiresAt: new Date(Date.now() + 120_000).toISOString(), nonce};
    const bound = legacy ? payload : {...payload,a1BoundarySha256:"1".repeat(64),a1ManifestSha256:"2".repeat(64)};
    const approval = {payload:bound, gateAComment:101, ownerComment:202, signatureBase64: sign(null, hostedApprovalSigningBytes(bound), keys.privateKey).toString("base64")};
    const decisionFile = join(directory, "decision.json"), rehearsalFile = join(directory, "rehearsal.json");
    writeFileSync(decisionFile, JSON.stringify(supplied), {mode: 0o600});
    // Input parsing is separate from provider authentication. The real observer
    // must reject this intentionally incomplete packet before any dispatch.
    writeFileSync(rehearsalFile, JSON.stringify(packet ?? {unverifiedFixture: true}), {mode: 0o600});
    const env = {CLOUD_RUN_JOB: "pbos-mb03-playbook-codex", CLOUD_RUN_EXECUTION: "pbos-mb03-playbook-codex-fixture",
        PBOS_EXPECTED_RUNTIME_SERVICE_ACCOUNT: deployment.controllerIdentity,
        CLOUD_RUN_TASK_COUNT: "1", CLOUD_RUN_TASK_ATTEMPT: "0", CLOUD_RUN_TASK_INDEX: "0",
        PBOS_APPROVAL_PUBLIC_KEY_SHA256: recoveryKeyFingerprint, PBOS_APPROVAL_PUBLIC_KEY_FILE: "/var/lib/pbos-private/operator-public.pem",
        PBOS_MISSION_EXECUTION_APPROVED: "true", PBOS_RECOVERY_APPROVAL_JSON: JSON.stringify(approval), PBOS_SUCCESSOR_OWNER_NONCE: nonce,
        PBOS_FORWARD_DECISION_FILE: decisionFile, PBOS_FORWARD_REHEARSAL_FILE: rehearsalFile,
        PBOS_FORWARD_IMAGE_BUILD_RUN_ID: "123", PBOS_FORWARD_GITHUB_READ_TOKEN: "fixture-read-token"};
    vi.spyOn(claims, "assertForwardCustodianKey").mockImplementation(() => {});
    return {key, nonce, supplied, observed, approval, env};
}

describe("protected forward controller boundary", () => {
    it("rejects a missing mission approval before reading credentials", async () => {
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
        expect(query.mock.calls[0][0]).toContain("count(DISTINCT nonce)");
        expect(query.mock.calls[0][1][1]).toBe(candidate.missionId);
    });

    it("checks all three spent parents including gj87g and an empty checkpoint slot", async () => {
        const query = vi.fn().mockResolvedValue({rows: [{consumed: true, clear: true}]});
        await expect(assertProtectedForwardDurableLineage({query})).resolves.toBeUndefined();
        expect(query.mock.calls[0][1]).toContain(candidate.spentNonce);
        expect(query.mock.calls[0][0]).toMatch(/count\(DISTINCT nonce\).*?= 3 AS consumed/is);
    });

    it("binds the #139 public SPKI fingerprints to their roles and one 30-day A1 window", () => {
        const expected = {
            validator: "5b61e9e2bef9da86d31acbd93ab2ccc26fbdbad508219d8353d5090a23cfbc0b",
            reviewer: "9bdfee6045aea3c3010a40ce346ae679fe7900997c926148450f8d954bc5333a"
        };
        const {validFrom, validUntil} = trust.a1Keys.validator;
        const start = Date.parse(validFrom), end = Date.parse(validUntil);
        expect(end - start).toBe(30 * 86_400_000);
        for (const role of ["validator", "reviewer"] as const) {
            const key = trust.a1Keys[role];
            expect(key).toMatchObject({validFrom, validUntil});
            const x = Buffer.from(key.publicKey, "hex").toString("base64url");
            const pem = createPublicKey({format:"jwk", key:{kty:"OKP", crv:"Ed25519", x}})
                .export({format:"pem", type:"spki"}).toString();
            expect(ed25519PublicPemFingerprint(pem)).toBe(expected[role]);
        }
        const clock = vi.spyOn(Date, "now").mockReturnValue(start);
        // A revocation-only release must be able to ship immediately.
        if (Object.values(trust.a1Keys).some(k => fixtureTrust.revoked.includes(k.publicKey))) {
            expect(requireA1Trust).toThrow("STORAGE_HANDOFF_TRUST");
            return;
        }
        clock.mockReturnValue(start - 1);
        expect(requireA1Trust).toThrow("KEY_WINDOW");
        clock.mockReturnValue(start);
        expect(requireA1Trust()).toEqual(trust.a1Keys);
        expect(requireStorageTrust).toThrow("STORAGE_HANDOFF_TRUST");
        clock.mockReturnValue(end - 1);
        expect(requireA1Trust).not.toThrow();
        const revoked = vi.spyOn(fixtureTrust, "revoked", "get");
        for (const key of Object.values(trust.a1Keys)) {
            revoked.mockReturnValue([key.publicKey]);
            expect(requireA1Trust).toThrow("STORAGE_HANDOFF_TRUST");
        }
        revoked.mockRestore();
        clock.mockReturnValue(end);
        expect(requireA1Trust).toThrow("KEY_WINDOW");
    });

    it("does not grant legacy storage trust through A1 enrollment or vice versa", () => {
        trustedFixture();
        const keys = requireA1Trust();
        vi.spyOn(trust, "keys", "get").mockReturnValue({});
        expect(requireStorageTrust).toThrow("STORAGE_HANDOFF_TRUST");
        vi.spyOn(trust, "keys", "get").mockReturnValue(keys);
        vi.spyOn(fixtureTrust, "a1Keys", "get").mockReturnValue({});
        expect(requireStorageTrust).not.toThrow();
        expect(requireA1Trust).toThrow("STORAGE_HANDOFF_TRUST");
    });

    it("checks the A1 signer, time window and revocation even with a valid legacy pair", () => {
        trustedFixture();
        const keys = requireA1Trust();
        const now = Date.now(), payload = {attempt:"synthetic"};
        const signer = generateKeyPairSync("ed25519");
        const publicKey = Buffer.from(signer.publicKey.export({format:"jwk"}).x!, "base64url").toString("hex");
        const signature = sign(null, a1SigningBytes("reviewer", payload), signer.privateKey).toString("hex");
        const verify = () => verifyA1Signature("reviewer", payload, signature, now);
        vi.spyOn(trust, "keys", "get").mockReturnValue(keys);
        const reviewer = {...keys.reviewer, publicKey};
        const a1 = vi.spyOn(fixtureTrust, "a1Keys", "get").mockReturnValue({...keys, reviewer});
        expect(verify).not.toThrow();
        expect(() => verifyA1Signature("reviewer", payload, signature, now-120_000)).toThrow("KEY_WINDOW");
        a1.mockReturnValue({...keys, reviewer:{...reviewer, validUntil:new Date(now).toISOString()}});
        expect(verify).toThrow("KEY_WINDOW");
        a1.mockReturnValue({...keys, reviewer});
        vi.spyOn(fixtureTrust, "revoked", "get").mockReturnValue([publicKey]);
        expect(verify).toThrow("STORAGE_HANDOFF_TRUST");
        expect(requireStorageTrust).not.toThrow();
    });

    it("refuses an unrelated validator even when the key owners differ", () => {
        const f = fixture(receiptFixture());
        trustedFixture("github:294628948");
        expect(() => preflightProtectedForward(f.env, () => f.key)).toThrow("STORAGE_HANDOFF_VALIDATOR_OWNER");
    });

    it("requires signed packet and exact receipt on the non-retry controller before staging", () => {
        const packet = receiptFixture(), f = fixture(packet);
        trustedFixture();
        const read = () => f.key;
        expect(preflightProtectedForward(f.env, read).nonce).toBe(f.nonce);
        for (const overrides of [{PBOS_MISSION_EXECUTION_APPROVED: "false"}, {CLOUD_RUN_TASK_ATTEMPT: "1"},
            {CLOUD_RUN_TASK_INDEX: "1"}, {CLOUD_RUN_TASK_COUNT: "2"}, {CLOUD_RUN_EXECUTION: candidate.latestExecution},
            {PBOS_REHEARSAL_STORAGE_ID: f.nonce}, {PBOS_EXPECTED_RUNTIME_SERVICE_ACCOUNT: "wrong"},
            {PBOS_EXPECTED_RUNTIME_SERVICE_ACCOUNT: candidate.deployment.controllerIdentity}])
            expect(() => preflightProtectedForward({...f.env, ...overrides}, read)).toThrow();
        for (const change of [{reviewComment: 222}, {receipt: {...packet.receipt, status: "FAIL"}},
            {receipt: {...packet.receipt, execution: "different"}}, {receipt: {...packet.receipt, extra: true}},
            {receipt: {...packet.receipt, expiresAt: new Date(0).toISOString()}}]) {
            writeFileSync(f.env.PBOS_FORWARD_REHEARSAL_FILE, JSON.stringify({...packet, ...change}));
            expect(() => preflightProtectedForward(f.env, read)).toThrow();
        }
        expect(() => claims.assertForwardExecutionAuthorized(f.nonce, f.supplied.decisionSha256)).toThrow();
    });

    it("rejects legacy, untrusted and tampered A1 bindings before staging", () => {
        const legacy = fixture(receiptFixture(), true);
        expect(() => preflightProtectedForward(legacy.env, () => legacy.key)).toThrow("A1_ISSUER_FORWARD_DECISIONS");
        const f = fixture(receiptFixture());
        vi.spyOn(fixtureTrust, "a1Keys", "get").mockReturnValue({});
        expect(() => preflightProtectedForward(f.env, () => f.key)).toThrow("STORAGE_HANDOFF_TRUST");
        for (const field of ["a1ManifestSha256", "a1BoundarySha256"]) {
            const altered = {...f.approval, payload: {...f.approval.payload,[field]:"3".repeat(64)}};
            const env = {...f.env, PBOS_RECOVERY_APPROVAL_JSON:JSON.stringify(altered)};
            expect(() => preflightProtectedForward(env, () => f.key)).toThrow("FORWARD_CONTROLLER_AUTHORITY");
        }
    });

    it.each(["match","wrong reviewer","wrong issue","engineering only","edited","old executive","wrong signature","wrong boundary"])(
        "checks independent A1 decisions through the issuer reader (%s)",async scenario=>{
            const f = fixture(receiptFixture());
            const {gate,executive}=forwardDecisions(f.approval);
            const request:typeof fetch = async (url, init) => {
                expect(init?.method).toBe("GET");
                const id=Number(String(url).split("/").pop());
                const isGate=id===101;
                const issue=isGate && scenario!=="wrong issue"?95:324;
                const created=new Date(Date.now()-(isGate?8000:scenario==="old executive"?5000:0)).toISOString();
                const repo="sgwalton87/PBOS-CORE";
                return Response.json({id,user:{type:"User",id:isGate && scenario!=="wrong reviewer"?359396399:294628948},
                    created_at:created,updated_at:scenario==="edited"?"edited":created,
                    issue_url:"https://api.github.com/repos/"+repo+"/issues/"+issue,
                    html_url:"https://github.com/"+repo+"/issues/"+issue+"#issuecomment-"+id,
                    body:isGate ? scenario==="engineering only"?"I accept the amended engineering scope":
                        scenario==="wrong boundary"?gate.replace("1".repeat(64),"b".repeat(64)):gate :
                        scenario==="wrong signature"?executive+" changed":executive});
            };
            const result=verifyForwardDecisions(f.approval,"fixture",request);
            if (scenario==="match") await expect(result).resolves.toBeUndefined();
            else await expect(result).rejects.toThrow("A1_ISSUER");
        });

    it("limits authority to the verified nonce, decision, execution and lifetime, including detached work", async () => {
        const f = fixture(), name = f.env.CLOUD_RUN_EXECUTION, digest = f.supplied.decisionSha256;
        const observed = claims.expectedForwardObservation(f.observed.deployment);
        const input = {composition: {adapters: {admission: {trustedPublicKeyPem: f.key}}}, approval: f.approval,
            ownerNonce: f.nonce, supplied: f.supplied, executionName: name,
            observe: async () => ({inputs: f.observed, observation: observed})
        } as unknown as Parameters<typeof dispatchProtectedForwardContinuation>[0];
        const check = () => claims.assertForwardExecutionAuthorized(f.nonce, digest, name);
        let release!: () => void;
        const barrier = new Promise<void>(resolve => {release = resolve;});
        let detached!: Promise<void>;
        const execute = vi.spyOn(coordinator, "executeForwardCandidate").mockImplementation(async () => {
            check();
            expect(() => claims.assertForwardExecutionAuthorized("other", digest, name)).toThrow();
            expect(() => claims.assertForwardExecutionAuthorized(f.nonce, "other", name)).toThrow();
            expect(() => claims.assertForwardExecutionAuthorized(f.nonce, digest, "other")).toThrow();
            expect(() => claims.assertForwardExecutionAuthorized()).toThrow();
            detached = barrier.then(check);
            const clock = vi.spyOn(Date, "now").mockReturnValue(Date.parse(f.approval.payload.expiresAt));
            try { expect(check).toThrow("FORWARD_EXECUTION_NOT_AUTHORIZED"); } finally { clock.mockRestore(); }
            return {} as never;
        });
        await dispatchProtectedForwardContinuation(input);
        expect(check).toThrow();
        release();
        await expect(detached).rejects.toThrow("FORWARD_EXECUTION_NOT_AUTHORIZED");
        await expect(dispatchProtectedForwardContinuation({...input, executionName: candidate.latestExecution})).rejects.toThrow();
        await expect(dispatchProtectedForwardContinuation({...input, ownerNonce: "other"})).rejects.toThrow();
        await expect(dispatchProtectedForwardContinuation({...input, observe: async () => ({
            inputs: f.observed, observation: {...observed, executionCount: 0}
        })})).rejects.toThrow("FORWARD_EXECUTION_OBSERVATION");
        expect(execute).toHaveBeenCalledOnce();
    });

    it("authenticates a fresh observation each time the coordinator asks", async () => {
        const f = fixture();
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
        const execute = vi.spyOn(coordinator, "executeForwardCandidate").mockResolvedValue({} as never);
        f.observed.executionCount++;
        await expect(dispatchProtectedForwardContinuation({
            composition: {adapters: {admission: {trustedPublicKeyPem: f.key}}}, approval: f.approval,
            ownerNonce: f.nonce, supplied: f.supplied, executionName: "pbos-mb03-playbook-codex-fixture",
            observe: async () => ({inputs: f.observed, observation: {}})
        } as unknown as Parameters<typeof dispatchProtectedForwardContinuation>[0])).rejects.toThrow();
        expect(execute).not.toHaveBeenCalled();
    });
});
