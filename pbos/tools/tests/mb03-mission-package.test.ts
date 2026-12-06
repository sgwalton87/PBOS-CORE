import { createHash, createPublicKey, generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createRemotePlaybookMission } from "../../master-builder/playbook-remote-mission";
import { hostedApprovalSigningBytes, hostedMissionScopeDigest, hostedRehearsalScopeDigest, type SignedHostedMissionApproval } from "../../production-runtime/hosted-signed-mission-approval";
import * as attestation from "../../master-builder/remote-attestation";
import * as history from "../../production-runtime/hosted-plan-ready-inspection";
import { recoveryPreview } from "../mb03-sign-mission";
import type { ProductionRun } from "../../production-runtime/contracts";
import { buildProtectedRehearsalFile, inspectOriginalRecoveryPackage, MB03_PROTECTED_PACKAGE_BINDINGS, previewProtectedRehearsalApproval,
    validateProtectedPlaybookMissionFile, validateProtectedRehearsalFile, type ProtectedPlaybookMissionFile } from "../mb03-mission-package";

function fixture() {
    const keys = generateKeyPairSync("ed25519");
    const missionId = "MB03-MISSION-001" as const;
    const repository = "sgwalton87/playbook-platform";
    const commit = "a".repeat(40);
    const nonce = "11111111-1111-4111-8111-111111111111";
    const before = "# Before\n";
    const after = "# Approved output\n";
    const scope = {
        branch: "pbos/mission-MB03-MISSION-001",
        path: "docs/pbos-missions/MB03-MISSION-001.md",
        contentSha256: createHash("sha256").update(after).digest("hex")
    };
    // The fixture's scope digest is structural; the production builder uses the
    // reviewed mission digest constants and validates proposal bytes separately.
    const payload = {
        schema: "pbos.hosted-mission-approval.v1" as const, missionId, repository,
        commit, operatorId: "viveca-walton", scopeDigest: hostedMissionScopeDigest(scope),
        issuedAt: new Date(Date.now() - 1000).toISOString(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(), nonce
    };
    const canonical = JSON.stringify([payload.schema, payload.missionId, payload.repository,
        payload.commit, payload.operatorId, payload.scopeDigest, payload.issuedAt, payload.expiresAt, payload.nonce]);
    const approval: SignedHostedMissionApproval = {
        payload, signatureBase64: sign(null, Buffer.from(canonical), keys.privateKey).toString("base64")
    };
    const target = { missionId, before, after };
    const mission = createRemotePlaybookMission(commit, MB03_PROTECTED_PACKAGE_BINDINGS.workerId,
        MB03_PROTECTED_PACKAGE_BINDINGS.stateNamespace, nonce, target);
    const request = {
        systemId: MB03_PROTECTED_PACKAGE_BINDINGS.systemId,
        actorId: payload.operatorId,
        authorizationArtifactId: `hosted-approval:${nonce}`,
        repository, branch: scope.branch, commit,
        approvedMissionIds: [missionId], maximumMissions: 1, autonomousContinuation: false,
        triggerSource: "CLI" as const,
        buildChannel: {
            channelId: MB03_PROTECTED_PACKAGE_BINDINGS.channelId,
            systemId: MB03_PROTECTED_PACKAGE_BINDINGS.systemId,
            operatingSystemId: MB03_PROTECTED_PACKAGE_BINDINGS.operatingSystemId,
            connectorId: MB03_PROTECTED_PACKAGE_BINDINGS.connectorId,
            repository, domainRegistrationIds: [MB03_PROTECTED_PACKAGE_BINDINGS.domainRegistrationId]
        }
    };
    const packageFile = { request, approval, mission, scope, target } as ProtectedPlaybookMissionFile;
    return { keys, packageFile };
}

describe("MB-03 complete mission package", () => {
    it("accepts a structurally complete package and verifies its signature", () => {
        const { keys, packageFile } = fixture();
        expect(() => validateProtectedPlaybookMissionFile(packageFile,
            keys.publicKey.export({ type: "spki", format: "pem" }).toString())).not.toThrow();
    });

    it("rejects an approval envelope without request, mission, scope, and target", () => {
        const { packageFile } = fixture();
        expect(() => validateProtectedPlaybookMissionFile({ approval: packageFile.approval } as unknown as ProtectedPlaybookMissionFile))
            .toThrow();
    });

    it("rejects content or branch changes without consuming a signature", () => {
        const { packageFile } = fixture();
        expect(() => validateProtectedPlaybookMissionFile({
            ...packageFile, scope: { ...packageFile.scope, branch: "main" }
        })).toThrow("signed scope");
        expect(() => validateProtectedPlaybookMissionFile({
            ...packageFile, target: { ...packageFile.target, after: "# altered\n" }
        })).toThrow("signed scope");
    });

    it("rejects an expired or cross-mission signature", () => {
        const { keys, packageFile } = fixture();
        const publicPem = keys.publicKey.export({ type: "spki", format: "pem" }).toString();
        expect(() => validateProtectedPlaybookMissionFile(packageFile, publicPem, new Date(Date.now() + 120_000)))
            .toThrow("signature");
        expect(() => validateProtectedPlaybookMissionFile({
            ...packageFile,
            approval: { ...packageFile.approval, payload: { ...packageFile.approval.payload, missionId: "MB03-MISSION-002" } }
        })).toThrow("signed scope");
    });
});

describe("MB-03 disposable rehearsal package", () => {
    function rehearsalFixture() {
        const keys = generateKeyPairSync("ed25519");
        const before = readFileSync(join(__dirname, "../../production-runtime/tests/fixtures/mission-001-reviewed-input.md"), "utf8");
        const after = "# Disposable MB-03 worker edit verified\n";
        const scope = { branch: "pbos/mission-MB03-MISSION-001", path: "docs/pbos-missions/MB03-MISSION-001.md",
            contentSha256: createHash("sha256").update(after).digest("hex") };
        const storageId = "11111111-1111-4111-8111-111111111111";
        const writerBotId = 123;
        const publicKeyPem = keys.publicKey.export({ type: "spki", format: "pem" }).toString();
        const now = new Date("2026-12-03T16:00:00Z");
        const payload = { schema: "pbos.hosted-disposable-rehearsal.v1" as const,
            missionId: "MB03-MISSION-001", repository: "sgwalton87/playbook-platform",
            commit: "b2c2259d67f30ca068f32cd1889542991f294e42", operatorId: "rehearsal-custodian",
            scopeDigest: hostedRehearsalScopeDigest(scope, `mb03-rehearsal-${storageId}`, writerBotId),
            issuedAt: now.toISOString(), expiresAt: new Date(now.getTime() + 60_000).toISOString(), nonce: storageId };
        const approval = { payload, signatureBase64: sign(null, hostedApprovalSigningBytes(payload), keys.privateKey).toString("base64") };
        return { approval, before, after, keys, now, bindings: { storageId, writerBotId, publicKeyPem } };
    }

    it("assembles the exact controller package from reviewed bytes and an independently signed fixture approval", () => {
        const { approval, before, after, bindings, now } = rehearsalFixture();
        expect(createHash("sha256").update(before).digest("hex")).toBe("7a4316190afbdb6b3a6113c1962e6c31f688bd0498a64e006415acde8ab78d9f");
        const file = buildProtectedRehearsalFile(approval, before, bindings, now);
        expect(file).toMatchObject({ approval, target: { missionId: "MB03-MISSION-001", before, after },
            mission: { sourceSha: approval.payload.commit, workerId: "vercel-pbos-canary-01", attemptId: bindings.storageId,
                stateNamespace: `mb03-rehearsal-${bindings.storageId}`, environment: "DISPOSABLE" },
            request: { actorId: approval.payload.operatorId, authorizationArtifactId: `hosted-approval:${bindings.storageId}`,
                triggerSource: "CLI", approvedMissionIds: ["MB03-MISSION-001"], maximumMissions: 1, autonomousContinuation: false } });
        expect(() => validateProtectedRehearsalFile(JSON.parse(JSON.stringify(file)), bindings, now)).not.toThrow();
    });

    it("previews deterministic unsigned bytes accepted by the rehearsal packager after independent signing", () => {
        const { before, approval, keys, bindings, now } = rehearsalFixture();
        const preview = previewProtectedRehearsalApproval(approval.payload.operatorId, bindings, now);
        expect(preview).toEqual(previewProtectedRehearsalApproval(approval.payload.operatorId, bindings, now));
        expect(preview).toMatchObject({ status: "REHEARSAL_APPROVAL_PREVIEW", job: "pbos-mb03-playbook-rehearsal",
            publicationRepository: "sgwalton87/mb03-staging-rehearsal", stateNamespace: `mb03-rehearsal-${bindings.storageId}`,
            writerBotId: bindings.writerBotId, rehearsalExecutionAuthorized: false, missionExecutionAuthorized: false,
            testPublicKeySha256: createHash("sha256").update(keys.publicKey.export({ type: "spki", format: "der" })).digest("hex"),
            payload: { ...approval.payload, expiresAt: new Date(now.getTime() + 15 * 60_000).toISOString() } });
        expect(preview).not.toHaveProperty("signatureBase64");
        const bytes = Buffer.from(preview.signingBytesBase64, "base64");
        expect(bytes).toEqual(hostedApprovalSigningBytes(preview.payload));
        const signed = { payload: preview.payload, signatureBase64: sign(null, bytes, keys.privateKey).toString("base64") };
        expect(buildProtectedRehearsalFile(signed, before, bindings, now).approval).toEqual(signed);
        expect(() => buildProtectedRehearsalFile(signed, before, { ...bindings, writerBotId: bindings.writerBotId + 1 }, now))
            .toThrow("signature or lineage");
    });

    it("accepts a rewrapped Ed25519 public PEM without changing its fingerprint or package", () => {
        const { before, approval, bindings, now } = rehearsalFixture();
        const [header, base64, footer] = bindings.publicKeyPem.trim().split("\n");
        const publicKeyPem = [header, base64.slice(0, 48), base64.slice(48), footer, ""].join("\r\n");
        const rewrapped = { ...bindings, publicKeyPem };
        expect(previewProtectedRehearsalApproval(approval.payload.operatorId, rewrapped, now))
            .toEqual(previewProtectedRehearsalApproval(approval.payload.operatorId, bindings, now));
        expect(buildProtectedRehearsalFile(approval, before, rewrapped, now))
            .toEqual(buildProtectedRehearsalFile(approval, before, bindings, now));
    });

    it("requires a single well-formed Ed25519 public key", () => {
        const { approval, bindings, now } = rehearsalFixture();
        const otherAlgorithm = generateKeyPairSync("x25519").publicKey.export({ type: "spki", format: "pem" }).toString();
        const malformed = bindings.publicKeyPem.replace(/\n[A-Za-z0-9+/=]+\n/, "\nAA==\n");
        const invalid = [malformed, otherAlgorithm, "unexpected prefix\n" + bindings.publicKeyPem,
            bindings.publicKeyPem + "unexpected suffix\n",
            bindings.publicKeyPem + "-----BEGIN PRIVATE KEY-----\nAA==\n-----END PRIVATE KEY-----\n"];
        for (const publicKeyPem of invalid) {
            expect(() => previewProtectedRehearsalApproval(approval.payload.operatorId, { ...bindings, publicKeyPem }, now))
                .toThrow("distinct test public key");
        }
    });

    it("rejects the former fixed-branch signature for a new publication", () => {
        const { approval, before, bindings, keys, now } = rehearsalFixture();
        const preview = previewProtectedRehearsalApproval(approval.payload.operatorId, bindings, now);
        expect(preview).toMatchObject({publicationBaseRef: "rehearsal/v2",
            publicationBaseSha: "9647a8695ab46878040b839a2216612bd1625d1c",
            publicationBranch: `pbos/rehearsal/${bindings.storageId}/full`});
        const priorDigest = createHash("sha256").update(JSON.stringify([
            preview.job, preview.publicationRepository, preview.stateNamespace, bindings.writerBotId,
            hostedMissionScopeDigest(preview.scope)
        ])).digest("hex");
        const payload = {...approval.payload, scopeDigest: priorDigest};
        const historical = {payload, signatureBase64: sign(null, hostedApprovalSigningBytes(payload), keys.privateKey).toString("base64")};
        expect(() => buildProtectedRehearsalFile(historical, before, bindings, now)).toThrow("signature or lineage");
    });

    it("binds a drill signature to its separate draft branch in both directions", () => {
        const { approval, before, bindings, now, keys } = rehearsalFixture();
        const drillBindings = { ...bindings, ackDrill: true };
        const preview = previewProtectedRehearsalApproval(approval.payload.operatorId, drillBindings, now);
        expect(preview.publicationBranch).toBe(`pbos/rehearsal/${bindings.storageId}/ack-drill`);
        const signed = { payload: preview.payload, signatureBase64: sign(null, Buffer.from(preview.signingBytesBase64, "base64"), keys.privateKey).toString("base64") };
        expect(buildProtectedRehearsalFile(signed, before, drillBindings, now).approval).toEqual(signed);
        expect(() => buildProtectedRehearsalFile(signed, before, bindings, now)).toThrow("signature or lineage");
        expect(() => buildProtectedRehearsalFile(approval, before, drillBindings, now)).toThrow("signature or lineage");
    });

    it.each(["preview", "build"])("rejects the pinned staging provider fingerprint during %s", operation => {
        const { approval, before, bindings, now } = rehearsalFixture();
        const manifest = readFileSync(join(__dirname, "../../../infra/mb03/job.signed-mission.review-only.yaml"), "utf8");
        const match = /name: PBOS_PROVIDER_PUBLIC_KEY_SHA256\s+value: ([a-f0-9]{64})/.exec(manifest);
        expect(match).not.toBeNull();
        // Substitute only the candidate's computed fingerprint; all keys and signatures are test fixtures.
        const fingerprint = vi.spyOn(attestation, "ed25519PublicPemFingerprint").mockReturnValueOnce(match![1]);
        try {
            expect(() => operation === "preview" ? previewProtectedRehearsalApproval("test-operator", bindings, now)
                : buildProtectedRehearsalFile(approval, before, bindings, now)).toThrow("staging provider");
        } finally {
            fingerprint.mockRestore();
        }
    });

    it("refuses Mission signing keys, non-rehearsal storage names, and invalid writer identities before preview", () => {
        const { keys, bindings, now } = rehearsalFixture();
        const currentMissionKey = readFileSync(join(__dirname, "../../../docs/reviews/mb03-staging-signer-rotation-20261130/public.pem"), "utf8");
        const historicalMissionKey = history.originalPlanReadyPublicKey(history.interruptedPlan, "");
        const privateKey = keys.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
        for (const publicKeyPem of [currentMissionKey, historicalMissionKey, privateKey]) {
            expect(() => previewProtectedRehearsalApproval("test-operator", { ...bindings, publicKeyPem }, now))
                .toThrow("distinct test public key");
        }
        for (const changed of [{ ...bindings, storageId: MB03_PROTECTED_PACKAGE_BINDINGS.stateNamespace }, { ...bindings, writerBotId: 0 }]) {
            expect(() => previewProtectedRehearsalApproval("test-operator", changed, now)).toThrow("rehearsal storage UUID");
        }
        expect(() => previewProtectedRehearsalApproval(" ", bindings, now)).toThrow("test operator");
    });

    it.each([" ", " rehearsal-custodian", "rehearsal-custodian "])(
        "rejects a signed rehearsal package with a noncanonical operator ID %j", operatorId => {
            const { approval, before, keys, bindings, now } = rehearsalFixture();
            expect(() => previewProtectedRehearsalApproval(operatorId, bindings, now)).toThrow("test operator");
            const payload = { ...approval.payload, operatorId };
            const signed = { payload, signatureBase64: sign(null, hostedApprovalSigningBytes(payload), keys.privateKey).toString("base64") };
            expect(() => buildProtectedRehearsalFile(signed, before, bindings, now)).toThrow("test operator");
        });

    it("rejects Mission approval, known Mission keys, wrong writer or expired authority", () => {
        const { approval, before, keys, bindings, now } = rehearsalFixture();
        const build = (candidate = approval, options = bindings, at = now) => buildProtectedRehearsalFile(candidate, before, options, at);
        const missionPayload = { ...approval.payload, schema: "pbos.hosted-mission-approval.v1" as const };
        const missionApproval = { payload: missionPayload,
            signatureBase64: sign(null, hostedApprovalSigningBytes(missionPayload), keys.privateKey).toString("base64") };
        expect(() => build(missionApproval as unknown as typeof approval)).toThrow("signature or lineage");
        expect(() => build(approval, { ...bindings, writerBotId: bindings.writerBotId + 1 })).toThrow("signature or lineage");
        expect(() => build(approval, bindings, new Date(now.getTime() + 60_000))).toThrow("signature or lineage");
        const currentMissionKey = readFileSync(join(__dirname, "../../../docs/reviews/mb03-staging-signer-rotation-20261130/public.pem"), "utf8");
        const privatePem = keys.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
        for (const publicKeyPem of [currentMissionKey, history.originalPlanReadyPublicKey(history.interruptedPlan, ""), privatePem]) {
            expect(() => build(approval, { ...bindings, publicKeyPem })).toThrow("distinct test public key");
        }
    });

    it("rejects drift in the source preimage, fixture contents, worker or isolated nonce", () => {
        const { approval, before, bindings, now } = rehearsalFixture();
        const file = buildProtectedRehearsalFile(approval, before, bindings, now);
        expect(() => buildProtectedRehearsalFile(approval, before + "changed", bindings, now)).toThrow("reviewed scope");
        expect(() => buildProtectedRehearsalFile(approval, before, { ...bindings, storageId: "22222222-2222-4222-8222-222222222222" }, now))
            .toThrow("reviewed scope");
        for (const changed of [{ ...file, target: { ...file.target, after: "# Altered\n" } },
            { ...file, mission: { ...file.mission, sourceSha: "a".repeat(40) } },
            { ...file, mission: { ...file.mission, workerId: "other-worker" } },
            { ...file, request: { ...file.request, maximumMissions: 2 } }]) {
            expect(() => validateProtectedRehearsalFile(changed, bindings, now)).toThrow("reviewed scope");
        }
    });
});

describe("read-only recovery package inspection", () => {
    function inspection() {
        const { keys, packageFile } = fixture();
        const { approval, scope, target } = packageFile;
        const preview = recoveryPreview();
        const review = { ...preview, lineage: { ...preview.lineage, scope, commit: approval.payload.commit }, pin: { ...preview.pin, runId: "22222222-2222-4222-8222-222222222222", nonce: approval.payload.nonce,
            scopeDigest: approval.payload.scopeDigest, commit: approval.payload.commit } };
        const run = { runId: review.pin.runId, actorId: review.lineage.operatorId, startingBranch: scope.branch,
            disposableAttempt: { approvalDigest: createHash("sha256").update(approval.signatureBase64).digest("hex") } } as ProductionRun;
        const before = Buffer.from(target.before);
        const blob = createHash("sha1").update("blob " + before.length + "\0").update(before).digest("hex");
        const github = { assertRecoveryPublicationBase: vi.fn(async () => {}), getTrackedFileBlob: vi.fn(async () => blob) };
        const check = (file = packageFile) => inspectOriginalRecoveryPackage(file, run,
            keys.publicKey.export({ type: "spki", format: "pem" }).toString(), github, review);
        return { check, github, packageFile, keys, run, review };
    }
    it("pins the retired public key only to the complete reviewed checkpoint", () => {
        const { pin } = recoveryPreview();
        const active = "active verification key";
        const key = createPublicKey(history.originalPlanReadyPublicKey({ ...pin }, active));
        expect(key.asymmetricKeyType).toBe("ed25519");
        expect(createHash("sha256").update(key.export({ type: "spki", format: "der" })).digest("hex"))
            .toBe("db04246cbc743ba2c75652de473ea3aba8e558f954826dd6e30d8bd0425bcff0");
        for (const field of Object.keys(pin)) {
            expect(() => history.originalPlanReadyPublicKey({ ...pin, [field]: "changed" }, active))
                .toThrow("RECOVERY_HISTORICAL_PIN");
        }
        expect(history.originalPlanReadyPublicKey({ ...pin, runId: "another-run", nonce: "another-nonce" }, active))
            .toBe(active);
    });

    it("inspects the consumed signature after rotation using only its historical registration", async () => {
        const { keys, packageFile, run, github, review } = inspection();
        const active = generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "pem" }).toString();
        const archived = keys.publicKey.export({ type: "spki", format: "pem" }).toString();
        const lookup = vi.spyOn(history, "originalPlanReadyPublicKey").mockReturnValue(archived);
        try {
            await inspectOriginalRecoveryPackage(packageFile, run, active, github, review);
            expect(lookup).toHaveBeenCalledWith(review.pin, active);
            expect(github.getTrackedFileBlob).toHaveBeenCalledOnce();
            lookup.mockReturnValue(active);
            await expect(inspectOriginalRecoveryPackage(packageFile, run, active, github, review))
                .rejects.toThrow("signature");
            expect(github.assertRecoveryPublicationBase).toHaveBeenCalledTimes(1);
        } finally { lookup.mockRestore(); }
    });

    it("checks package signature, interrupted attempt, current publication base and Git blob", async () => {
        const { check, github } = inspection();
        await expect(check()).resolves.toBeUndefined();
        expect(github.getTrackedFileBlob).toHaveBeenCalledOnce();
    });
    it("rejects a different original signature before contacting GitHub", async () => {
        const { check, github, packageFile } = inspection();
        await expect(check({ ...packageFile, approval: { ...packageFile.approval, signatureBase64: "" } })).rejects.toThrow("RECOVERY_ORIGINAL_APPROVAL_LINEAGE");
        expect(github.assertRecoveryPublicationBase).not.toHaveBeenCalled();
    });
    it("rejects valid lineage with substituted before bytes and rejects a moved base", async () => {
        const { check, github, packageFile } = inspection();
        await expect(check({ ...packageFile, target: { ...packageFile.target, before: "substituted" } })).rejects.toThrow("RECOVERY_TARGET_PREIMAGE");
        github.assertRecoveryPublicationBase.mockRejectedValueOnce(Error("RECOVERY_PUBLICATION_BASE"));
        await expect(check()).rejects.toThrow("RECOVERY_PUBLICATION_BASE");
    });
});
