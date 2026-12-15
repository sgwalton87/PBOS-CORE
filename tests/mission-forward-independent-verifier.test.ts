import predecessor
    from "../infra/mb03/mission-001-continuation-review.json";

import {
    expectedForwardClaim
} from "../pbos/production-runtime/mission-forward-claim";

import { afterEach, describe, expect, it } from "vitest";
import { execFileSync, spawn } from "node:child_process";
import { linkSync, mkdtempSync, realpathSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import candidate
    from "../infra/mb03/mission-001-forward-candidate.json";

import {
    constructForwardDeploymentDecision,
    type ForwardDecisionInputs
} from "../pbos/production-runtime/mission-forward-decision";

import {
    expectedForwardObservation
} from "../pbos/production-runtime/mission-forward-claim";

import {
    forwardRehearsalReceiptDigest, readForwardDeliveryInputs, verifyForwardCandidateDeliveryClaims,
    verifyForwardDeliveryControllerImage, verifyForwardIndependentReview, verifyForwardRehearsalAdmissionWindow
} from "../pbos/tools/mb03-verify-terminal-delivery";
import { evidenceDigest, evidenceJson } from "../pbos/master-builder/remote-attestation";

const nonce =
    "8b72d9a3-5b00-48f9-9893-677baf225252";

function controllerImageProof() {
    const prefix = "us-west1-docker.pkg.dev/pbos-genesis-staging/pbos-executor/mb03-playbook-controller@sha256:";
    const childDigest = "1".repeat(64);
    const raw = Buffer.from(JSON.stringify({schemaVersion: 2,
        mediaType: "application/vnd.oci.image.index.v1+json",
        manifests: [{mediaType: "application/vnd.oci.image.manifest.v1+json", digest: "sha256:" + childDigest,
            platform: {os: "linux", architecture: "amd64"}}]}));
    return {prefix, raw, root: prefix + evidenceDigest(raw), child: prefix + childDigest};
}

function fixture() {
    const deployment = {
        ...structuredClone(candidate.deployment),
        controllerImage:
            "us-west1-docker.pkg.dev/pbos-genesis-staging/pbos-executor/mb03-playbook-controller@sha256:" +
            "a".repeat(64),
        controllerEntrypoint: "b".repeat(64),
        jobGeneration:
            (BigInt(candidate.deployment.jobGeneration) + 1n)
                .toString(),
        jobSpecSha256: "c".repeat(64)
    };

    const observed: ForwardDecisionInputs = {
        coreCommit: "d".repeat(40),
        deployment,
        observedDeployment: structuredClone(deployment),
        executionCount: candidate.baselineCount,
        latestExecution: candidate.latestExecution,
        nonce,
        rehearsalReceiptSha256: "e".repeat(64),
        rehearsalReviewComment: 123
    };

    return {
        supplied: constructForwardDeploymentDecision(observed),
        observed
    };
}

describe("independent external decision verification", () => {

    it("rejects missing independent review digest", () => {
        const external = fixture();

        expect(() => verifyForwardCandidateDeliveryClaims(
            {}, {}, nonce, "999999",
            () => undefined, external
        )).toThrow("FORWARD_REVIEW_DIGEST_REQUIRED");
    });

    it("rejects a substituted review digest", () => {
        const external = fixture();

        expect(() => verifyForwardCandidateDeliveryClaims(
            {}, {}, nonce, "999999",
            () => undefined, external, "0".repeat(64)
        )).toThrow("FORWARD_REVIEW_DIGEST_MISMATCH");
    });

    it("rejects a modified external decision", () => {
        const external = fixture();
        external.supplied.decision.coreCommit =
            "f".repeat(40);

        expect(() => verifyForwardCandidateDeliveryClaims(
            {}, {}, nonce, "999999",
            () => undefined, external,
            external.supplied.decisionSha256
        )).toThrow("FORWARD_DECISION_INTEGRITY_FAILURE");
    });

    it("rejects historical deployment substitution", () => {
        const external = fixture();

        expect(() => verifyForwardCandidateDeliveryClaims(
            expectedForwardObservation(),
            {}, nonce, "999999",
            () => undefined, external,
            external.supplied.decisionSha256
        )).toThrow();
    });

    it("rejects an unrelated mission nonce", () => {
        const external = fixture();

        expect(() => verifyForwardCandidateDeliveryClaims(
            {}, {},
            "11111111-1111-4111-8111-111111111111",
            "999999", () => undefined, external,
            external.supplied.decisionSha256
        )).toThrow();
    });
});


describe("complete external reservation verification", () => {

    function completeFixture() {
        const external = fixture();
        const digest = external.supplied.decisionSha256;
        const d = predecessor.decision;
        const uri = d.reservation;
        const generation = "999999";

        const records = new Map<string, unknown>([
            [
                uri + "#" + candidate.originalGeneration,
                {
                    sourceSha: candidate.originalSource,
                    bindingDigest: d.reservationBinding
                }
            ],
            [
                d.predecessorReservation + "#" +
                    candidate.parentGeneration,
                {
                    parentGeneration: candidate.originalGeneration,
                    nonce: d.predecessorNonce,
                    decisionSha256: d.predecessorDecisionSha256
                }
            ],
            [
                uri + ".successor-2#" +
                    candidate.spentGeneration,
                {
                    originalGeneration: candidate.originalGeneration,
                    parentGeneration: candidate.parentGeneration,
                    nonce: candidate.spentNonce,
                    decisionSha256: predecessor.decisionSha256
                }
            ],
            [
                uri + ".successor-3#" + generation,
                expectedForwardClaim(nonce, digest)
            ]
        ]);

        const receipt = {
            ...expectedForwardClaim(nonce, digest),
            schema: "pbos.mb03.forward-candidate-receipt.v1",
            claimGeneration: generation
        };

        const observation = expectedForwardObservation(
            external.supplied.decision.deployment
        );

        return {
            external, digest, records, receipt,
            observation, generation, uri
        };
    }

    it("independently verifies an exact external reservation", () => {
        const f = completeFixture();

        const result = verifyForwardCandidateDeliveryClaims(
            f.observation,
            f.receipt,
            nonce,
            f.generation,
            key => f.records.get(key),
            f.external,
            f.digest
        );

        expect(result.decisionSha256).toBe(f.digest);
        expect(result.missionExecutionAuthorized).toBe(false);
        expect(result.certificationGranted).toBe(false);
    });

    it("rejects a receipt carrying the wrong decision digest", () => {
        const f = completeFixture();

        f.receipt.decisionSha256 = "0".repeat(64);

        expect(() => verifyForwardCandidateDeliveryClaims(
            f.observation,
            f.receipt,
            nonce,
            f.generation,
            key => f.records.get(key),
            f.external,
            f.digest
        )).toThrow();
    });

    it("rejects a substituted protected journal record", () => {
        const f = completeFixture();

        f.records.set(
            f.uri + ".successor-3#" + f.generation,
            expectedForwardClaim(nonce, "0".repeat(64))
        );

        expect(() => verifyForwardCandidateDeliveryClaims(
            f.observation,
            f.receipt,
            nonce,
            f.generation,
            key => f.records.get(key),
            f.external,
            f.digest
        )).toThrow();
    });
});

describe("forward delivery input and independent review integration", () => {
    const directories: string[] = [];
    afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, {recursive: true, force: true}); });

    function files() {
        const directory = realpathSync(mkdtempSync(join(tmpdir(), "mb03-forward-delivery-")));
        directories.push(directory);
        const f = fixture();
        const mission = {isolationPolicy: candidate.missionIsolationProfile, publisherPath: "mission-policy", verifierPath: "mission-ci"};
        const rehearsal = {isolationPolicy: "f".repeat(64), publisherPath: "rehearsal-policy", verifierPath: "rehearsal-ci"};
        const parity = {schema: "pbos.mb03.scope-aware-parity.v1", missionExecutionAuthorized: false,
            isolationProfiles: {mission: mission.isolationPolicy, rehearsal: rehearsal.isolationPolicy},
            missionContractSha256: forwardRehearsalReceiptDigest(mission),
            rehearsalContractSha256: forwardRehearsalReceiptDigest(rehearsal),
            differences: Object.fromEntries(Object.keys(mission).map(key => [key, {
                mission: mission[key as keyof typeof mission], rehearsal: rehearsal[key as keyof typeof rehearsal]
            }]))};
        const packet = {receipt: {
            schema: "pbos.mb03.disposable-rehearsal.forward.v2", status: "PASS", missionId: candidate.missionId,
            verifiedAt: "2026-12-07T00:00:00Z", expiresAt: "2026-12-09T00:00:00Z",
            plannedDeployment: f.observed.deployment, missionContract: mission, observedContract: rehearsal,
            forwardParity: {record: parity, reviewComment: 456},
            workerShutdownProof: {archive: {value: {provision: {payload: {isolationProfile: rehearsal.isolationPolicy}}}}},
            note: "Synthetic parser fixture — résumé 💡\u007f"
        }, reviewComment: f.observed.rehearsalReviewComment};
        f.observed.rehearsalReceiptSha256 = forwardRehearsalReceiptDigest(packet.receipt);
        f.supplied = constructForwardDeploymentDecision(f.observed);
        const decisionFile = join(directory, "decision.json"), receiptFile = join(directory, "receipt.json");
        writeFileSync(decisionFile, JSON.stringify(f.supplied), {mode: 0o600});
        writeFileSync(receiptFile, JSON.stringify(packet), {mode: 0o600});
        return {...f, packet, directory, decisionFile, receiptFile};
    }

    it("reads the actual external rehearsal packet used by the controller without requiring the tracked fallback", () => {
        const f = files();
        const parsed = readForwardDeliveryInputs(f.decisionFile, {PBOS_FORWARD_REHEARSAL_FILE: f.receiptFile});
        expect(parsed.supplied).toEqual(f.supplied);
        expect(parsed.packet).toEqual(f.packet);
        expect(parsed.receiptSha256).toBe(f.supplied.decision.rehearsalReceiptSha256);
        expect(parsed.parity.reviewComment).toBe(456);
    });

    it("authenticates optional raw manifest bytes against the reviewed root before any provider read", () => {
        const f = files(), proof = controllerImageProof();
        f.observed.deployment.controllerImage = proof.root;
        f.observed.observedDeployment.controllerImage = proof.root;
        f.observed.rehearsalReceiptSha256 = forwardRehearsalReceiptDigest(f.packet.receipt);
        f.supplied = constructForwardDeploymentDecision(f.observed);
        writeFileSync(f.decisionFile, JSON.stringify(f.supplied));
        writeFileSync(f.receiptFile, JSON.stringify(f.packet));
        const manifestFile = join(f.directory, "mb03-controller-manifest.json");
        writeFileSync(manifestFile, proof.raw);
        const env = {PBOS_FORWARD_REHEARSAL_FILE: f.receiptFile, PBOS_FORWARD_IMAGE_MANIFEST_FILE: manifestFile};
        expect(readForwardDeliveryInputs(f.decisionFile, env).controllerManifest).toEqual(proof.raw);
        writeFileSync(manifestFile, Buffer.concat([proof.raw, Buffer.from("\n")]));
        expect(() => readForwardDeliveryInputs(f.decisionFile, env)).toThrow();
    });

    it("matches the Python receipt hash for accented, supplementary and DEL characters", () => {
        const value = {z: "résumé — 💡\u007f", a: {name: "unchanged"}};
        const digest = execFileSync("python3", ["-B", "-c", "import hashlib,json,sys; print(hashlib.sha256(json.dumps(json.load(sys.stdin),sort_keys=True,separators=(',',':'),ensure_ascii=True).encode('utf-8')).hexdigest())"],
            {input: JSON.stringify(value), encoding: "utf8"}).trim();
        expect(forwardRehearsalReceiptDigest(value)).toBe(digest);
        expect(forwardRehearsalReceiptDigest(value)).not.toBe(evidenceDigest(evidenceJson(value)));
    });

    it.each(["wrong-status", "extra-wrapper", "wrong-receipt", "wrong-review", "wrong-deployment", "missing-parity"])(
        "rejects locally inconsistent %s before any provider reads", changed => {
            const f = files();
            if (changed === "wrong-status") f.supplied.status = "FORGED";
            if (changed === "extra-wrapper") Object.assign(f.supplied, {authorized: true});
            if (changed === "wrong-receipt") f.packet.receipt.note = "changed";
            if (changed === "wrong-review") f.packet.reviewComment++;
            if (changed === "wrong-deployment") f.packet.receipt.plannedDeployment.jobGeneration = "999";
            if (changed === "missing-parity") {
                delete (f.packet.receipt as Partial<typeof f.packet.receipt>).forwardParity;
                f.observed.rehearsalReceiptSha256 = forwardRehearsalReceiptDigest(f.packet.receipt);
                f.supplied = constructForwardDeploymentDecision(f.observed);
            }
            writeFileSync(f.decisionFile, JSON.stringify(f.supplied));
            writeFileSync(f.receiptFile, JSON.stringify(f.packet));
            expect(() => readForwardDeliveryInputs(f.decisionFile, {PBOS_FORWARD_REHEARSAL_FILE: f.receiptFile})).toThrow();
        });

    it("rejects redirected, shared-inode and oversized input files", () => {
        const f = files();
        const alias = join(f.directory, "alias.json");
        symlinkSync(f.receiptFile, alias);
        expect(() => readForwardDeliveryInputs(f.decisionFile, {PBOS_FORWARD_REHEARSAL_FILE: alias}))
            .toThrow("FORWARD_EVIDENCE_FILE_PATH");
        linkSync(f.receiptFile, join(f.directory, "hardlink.json"));
        expect(() => readForwardDeliveryInputs(f.decisionFile, {PBOS_FORWARD_REHEARSAL_FILE: f.receiptFile}))
            .toThrow("FORWARD_EVIDENCE_FILE_BOUNDARY");
        truncateSync(f.decisionFile, 1024 * 1024 + 1);
        expect(() => readForwardDeliveryInputs(f.decisionFile, {PBOS_FORWARD_REHEARSAL_FILE: f.receiptFile}))
            .toThrow("FORWARD_EVIDENCE_FILE_BOUNDARY");
    });

    it("rejects a FIFO without waiting for a writer", async () => {
        const f = files(), fifo = join(f.directory, "receipt.fifo");
        execFileSync("mkfifo", [fifo]);
        // Cold tsx imports can take longer than the read deadline. Start the
        // five-second watchdog only after the child has loaded the real verifier.
        const code = `
            const {readForwardDeliveryInputs} = require("./pbos/tools/mb03-verify-terminal-delivery.ts");
            process.once("message", () => {
                try {
                    readForwardDeliveryInputs(process.argv[1], {PBOS_FORWARD_REHEARSAL_FILE:process.argv[2]});
                    process.exit(1);
                } catch (error) {
                    if (!String(error).includes("FORWARD_EVIDENCE_FILE_BOUNDARY")) throw error;
                    process.exit(0);
                }
            });
            process.send("ready");`;
        const child = spawn(process.execPath, ["--import", "tsx", "--eval", code, f.decisionFile, fifo],
            {cwd: join(__dirname, ".."), stdio: ["ignore","ignore","inherit","ipc"]});
        let timer: NodeJS.Timeout | undefined;
        try {
            await new Promise<void>((resolve, reject) => {
                timer = setTimeout(() => reject(Error("Verifier failed to start")), 30_000);
                let ready = false;
                child.once("error", reject);
                child.once("exit", code => ready && code === 0 ? resolve() : reject(Error("FIFO rejection failed")));
                child.once("message", message => {
                    if (message !== "ready") return reject(Error("Unexpected verifier handshake"));
                    ready = true;
                    clearTimeout(timer);
                    timer = setTimeout(() => reject(Error("FIFO read blocked")), 5000);
                    child.send("read");
                });
            });
        } finally {
            clearTimeout(timer);
            if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
        }
    }, 40_000);

    function review(kind: "parity" | "rehearsal") {
        const digest = "a".repeat(64);
        return {digest, item: {id: 456, user: {id: 359396399, login: "PlaybookNoReply"},
            issue_url: "https://api.github.com/repos/sgwalton87/PBOS-CORE/issues/95",
            body: (kind === "parity" ? "Independently verified MB-03 forward parity PASS " : "Independently verified MB-03 rehearsal PASS ") + digest}};
    }

    it.each(["parity", "rehearsal"] as const)("requires the exact authenticated %s review", kind => {
        const f = review(kind);
        expect(() => verifyForwardIndependentReview(f.item, 456, f.digest, kind)).not.toThrow();
        expect(() => verifyForwardIndependentReview(f.item, 456, f.digest, kind === "parity" ? "rehearsal" : "parity")).toThrow();
    });

    it.each(["id", "user-id", "login", "issue", "revocation", "digest"])("rejects a changed independent review %s", changed => {
        const f = review("parity");
        if (changed === "id") f.item.id++;
        if (changed === "user-id") f.item.user.id = 294628948;
        if (changed === "login") f.item.user.login = "sgwalton87";
        if (changed === "issue") f.item.issue_url = "https://api.github.com/repos/sgwalton87/PBOS-CORE/issues/317";
        if (changed === "revocation") f.item.body = "Previous acceptance withdrawn";
        if (changed === "digest") f.item.body = f.item.body.replace(f.digest, "b".repeat(64));
        expect(() => verifyForwardIndependentReview(f.item, 456, f.digest, "parity")).toThrow();
    });

    const window = {verifiedAt: "2026-01-01T00:00:00Z", expiresAt: "2026-01-02T00:00:00Z"};
    it("accepts a historical run admitted within the receipt window without requiring it valid today", () => {
        expect(() => verifyForwardRehearsalAdmissionWindow(window,
            Date.parse("2026-01-01T01:00:00Z"), Date.parse("2026-01-01T01:01:00Z"))).not.toThrow();
    });

    it.each([
        ["2025-12-31T23:59:59Z", "2026-01-01T00:00:01Z"],
        ["2026-01-02T00:00:00Z", "2026-01-02T00:00:00Z"],
        ["2026-01-01T23:59:59Z", "2026-01-02T00:00:00Z"],
        ["2026-01-01T01:00:00Z", "2026-01-01T00:59:59Z"]
    ])("rejects execution/provision outside the admission window: %s / %s", (start, provision) => {
        expect(() => verifyForwardRehearsalAdmissionWindow(window, Date.parse(start), Date.parse(provision))).toThrow();
    });
});

describe("independent forward controller execution image proof", () => {
    it("accepts the exact root and its authenticated unique Linux/AMD64 child", () => {
        const proof = controllerImageProof();
        expect(() => verifyForwardDeliveryControllerImage(proof.root, proof.root)).not.toThrow();
        expect(() => verifyForwardDeliveryControllerImage(proof.root, proof.root, proof.raw)).not.toThrow();
        expect(() => verifyForwardDeliveryControllerImage(proof.root, proof.child, proof.raw)).not.toThrow();
    });

    it("requires authentic root bytes for a child execution and rejects foreign images", () => {
        const proof = controllerImageProof();
        expect(() => verifyForwardDeliveryControllerImage(proof.root, proof.child)).toThrow();
        expect(() => verifyForwardDeliveryControllerImage(proof.root, proof.prefix + "2".repeat(64), proof.raw)).toThrow();
        expect(() => verifyForwardDeliveryControllerImage(proof.root, proof.child.replace("pbos-genesis-staging", "other-project"), proof.raw)).toThrow();
    });

    it("rejects invalid supplied bytes even when the task image equals the root", () => {
        const proof = controllerImageProof();
        expect(() => verifyForwardDeliveryControllerImage(proof.root, proof.root,
            Buffer.concat([proof.raw, Buffer.from("\n")]))).toThrow();
        const wrongPlatform = Buffer.from(proof.raw.toString().replace("amd64", "arm64"));
        const root = proof.prefix + evidenceDigest(wrongPlatform);
        expect(() => verifyForwardDeliveryControllerImage(root, root, wrongPlatform)).toThrow();
    });

    it("accepts a digest-authenticated direct image manifest without inventing a child", () => {
        const {prefix} = controllerImageProof();
        const raw = Buffer.from(JSON.stringify({schemaVersion: 2, mediaType: "application/vnd.oci.image.manifest.v1+json"}));
        const root = prefix + evidenceDigest(raw);
        expect(() => verifyForwardDeliveryControllerImage(root, root, raw)).not.toThrow();
        expect(() => verifyForwardDeliveryControllerImage(root, prefix + "2".repeat(64), raw)).toThrow();
    });
});
