import { afterEach, describe, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";
import { chmodSync, linkSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import candidate from "../infra/mb03/mission-001-forward-candidate.json";
import { evidenceDigest } from "../pbos/master-builder/remote-attestation";
import { checkpointSealer } from "../pbos/tools/mb03-hosted-executor";
import {
    readForwardCheckpointKey, readForwardCheckpointRecord, requireForwardCheckpointReaderEnvironment,
    verifyForwardCheckpointRecord, type ForwardCheckpointRecord
} from "../pbos/tools/mb03-verify-terminal-delivery";

const nonce = "8b72d9a3-5b00-48f9-9893-677baf225252";
const owner = "11111111-1111-4111-8111-111111111111";
const decisionSha256 = "e".repeat(64);
const workerEvidenceSha256 = "a".repeat(64);
const publishedContent = readFileSync(join(__dirname, "../pbos/production-runtime/tests/fixtures/mission-001-reviewed-output.md"));

async function fixture() {
    const output = {
        schema: "pbos.mb03.hosted-remote-output.v1", missionId: candidate.missionId, repository: candidate.repository,
        revision: candidate.originalSource, path: candidate.publication.path,
        contentBase64: publishedContent.toString("base64"), remoteEvidenceDigest: workerEvidenceSha256,
        successorNonce: nonce, decisionSha256
    };
    const key = randomBytes(32);
    const plaintext = Buffer.from(JSON.stringify(output));
    const encrypted = await checkpointSealer(key.toString("base64"))(plaintext);
    const record: ForwardCheckpointRecord = {
        readback_ready: true, mission_id: candidate.missionId, repository: candidate.repository,
        lease_resource: "pbos:mission:" + candidate.repository + ":" + candidate.missionId,
        owner_id: owner, fencing_token: "17", state_version: "1",
        checkpoint_ciphertext_hex: Buffer.from(encrypted).toString("hex"), updated_at: "2026-12-08T01:02:05.000Z"
    };
    // Signature acceptance is tested by the worker-lifecycle suite and happens
    // before this verifier in the CLI. This fixture isolates checkpoint binding.
    const worker = {
        binding: {fence: owner, mission: {missionId: candidate.missionId, repository: candidate.repository,
            sourceSha: candidate.originalSource, attemptId: nonce}},
        disposal: {payload: {disposedAt: "2026-12-08T01:02:04.000Z"}},
        manifest: [{path: candidate.publication.path, digest: candidate.publication.contentSha256}],
        successor: {payload: {nonce, scopeDigest: decisionSha256}}
    } as Parameters<typeof verifyForwardCheckpointRecord>[1]["worker"];
    const result = {checkpointSha256: evidenceDigest(plaintext), workerEvidenceSha256,
        checkpoint: {version: "1", fenceOwner: owner, fencingToken: "17"}};
    const input = {result, worker, nonce, decisionSha256, publishedContent, key,
        completedAt: Date.parse("2026-12-08T01:02:06.000Z")};
    return {record, input, output, plaintext};
}

async function replaceOutput(f: Awaited<ReturnType<typeof fixture>>, value: object, space?: number) {
    const plaintext = Buffer.from(JSON.stringify(value, null, space));
    const encrypted = await checkpointSealer(f.input.key.toString("base64"))(plaintext);
    f.record.checkpoint_ciphertext_hex = Buffer.from(encrypted).toString("hex");
    f.input.result.checkpointSha256 = evidenceDigest(plaintext);
}

describe("independent forward durable checkpoint verification", () => {
    it("opens the actual sealer format and binds the stored row to signed worker, receipt and publication", async () => {
        const f = await fixture();
        expect(verifyForwardCheckpointRecord(f.record, f.input)).toEqual({
            checkpointSha256: f.input.result.checkpointSha256,
            ciphertextSha256: evidenceDigest(Buffer.from(f.record.checkpoint_ciphertext_hex, "hex")),
            version: "1", fenceOwner: owner, fencingToken: "17", storedAt: f.record.updated_at
        });
    });

    it("compares exact plaintext bytes rather than a reserialized JSON digest", async () => {
        const f = await fixture();
        await replaceOutput(f, f.output, 2);
        expect(() => verifyForwardCheckpointRecord(f.record, f.input)).not.toThrow();
        f.input.result.checkpointSha256 = evidenceDigest(JSON.stringify(f.output));
        expect(() => verifyForwardCheckpointRecord(f.record, f.input)).toThrow("FORWARD_CHECKPOINT_DIGEST");
    });

    it.each([1, 13, 29])("rejects modified encrypted bytes at offset %i", async offset => {
        const f = await fixture();
        const bytes = Buffer.from(f.record.checkpoint_ciphertext_hex, "hex");
        bytes[offset] ^= 1;
        f.record.checkpoint_ciphertext_hex = bytes.toString("hex");
        expect(() => verifyForwardCheckpointRecord(f.record, f.input)).toThrow();
    });

    it("rejects a different decryption key", async () => {
        const f = await fixture();
        f.input.key = randomBytes(32);
        expect(() => verifyForwardCheckpointRecord(f.record, f.input)).toThrow();
    });

    it.each(["", "01", "01" + "aa".repeat(28), "AA".repeat(30), "0g".repeat(30), "00" + "aa".repeat(30)])(
        "rejects unsupported or malformed encrypted encoding %s", async encoding => {
            const f = await fixture();
            f.record.checkpoint_ciphertext_hex = encoding;
            expect(() => verifyForwardCheckpointRecord(f.record, f.input)).toThrow();
        });

    it.each([
        ["missionId", "MB03-MISSION-002"], ["repository", "sgwalton87/mb03-staging-rehearsal"],
        ["revision", "0".repeat(40)], ["path", "docs/elsewhere.md"],
        ["successorNonce", "22222222-2222-4222-8222-222222222222"], ["decisionSha256", "0".repeat(64)],
        ["remoteEvidenceDigest", "f".repeat(64)], ["contentBase64", "dGFtcGVyZWQ="],
        ["schema", "pbos.mb03.unapproved.v1"], ["recoveryRunId", "old-run"]
    ])("rejects a correctly encrypted but substituted %s", async (field, value) => {
        const f = await fixture();
        await replaceOutput(f, {...f.output, [field]: value});
        expect(() => verifyForwardCheckpointRecord(f.record, f.input)).toThrow("FORWARD_CHECKPOINT_CONTENTS");
    });

    it.each([
        ["mission_id", "MB03-MISSION-002"], ["repository", "sgwalton87/mb03-staging-rehearsal"],
        ["lease_resource", "pbos:mission:other"], ["owner_id", "22222222-2222-4222-8222-222222222222"],
        ["fencing_token", "0"], ["fencing_token", "18"], ["state_version", "2"],
        ["updated_at", "2026-12-08T01:02:03.000Z"], ["updated_at", "2026-12-08T01:02:07.000Z"]
    ])("rejects substituted durable row field %s=%s", async (field, value) => {
        const f = await fixture();
        f.record[field] = value;
        expect(() => verifyForwardCheckpointRecord(f.record, f.input)).toThrow();
    });

    it("rejects a receipt that omits durable checkpoint metadata", async () => {
        const f = await fixture();
        delete (f.input.result as Partial<typeof f.input.result>).checkpoint;
        expect(() => verifyForwardCheckpointRecord(f.record, f.input)).toThrow("FORWARD_CHECKPOINT_RECEIPT_BINDING");
    });

    it("rejects content that differs from the independently read draft", async () => {
        const f = await fixture();
        f.input.publishedContent = Buffer.from("tampered");
        expect(() => verifyForwardCheckpointRecord(f.record, f.input)).toThrow();
    });

    it("rejects a different worker fence even if the row and result agree", async () => {
        const f = await fixture();
        f.input.worker.binding = {...f.input.worker.binding, fence: "22222222-2222-4222-8222-222222222222"};
        expect(() => verifyForwardCheckpointRecord(f.record, f.input)).toThrow("FORWARD_CHECKPOINT_FENCE");
    });
});

describe("independent checkpoint reader", () => {
    it("binds the query to the fixed mission database, branch, endpoint and reader identity", async () => {
        const f = await fixture();
        const query = vi.fn().mockResolvedValue({rows: [f.record]});
        expect(await readForwardCheckpointRecord({query}, "pbos_checkpoint_verifier")).toEqual(f.record);
        expect(query.mock.calls[0][1]).toEqual([candidate.missionId, "pbos_runner", "pbos_checkpoint_verifier",
            "br-billowing-forest-ar8pwj81", "ep-silent-lab-ar43qcr3", expect.any(Number)]);
        expect(query.mock.calls[0][0]).toContain("transaction_read_only");
        expect(query.mock.calls[0][0]).toContain("session_user::text = $3");
    });

    it.each([0, 2])("rejects %i returned rows", async count => {
        const f = await fixture();
        const query = vi.fn().mockResolvedValue({rows: Array(count).fill(f.record)});
        await expect(readForwardCheckpointRecord({query}, "pbos_checkpoint_verifier"))
            .rejects.toThrow("FORWARD_CHECKPOINT_ROW_REQUIRED");
    });

    it("rejects an unverified reader identity", async () => {
        const f = await fixture();
        const query = vi.fn().mockResolvedValue({rows: [{...f.record, readback_ready: false}]});
        await expect(readForwardCheckpointRecord({query}, "pbos_checkpoint_verifier"))
            .rejects.toThrow("FORWARD_CHECKPOINT_READER_IDENTITY");
    });

    const environment = () => ({
        PBOS_FORWARD_VERIFIER_DATABASE_URL:
            "postgresql://pbos_checkpoint_verifier:fixture@ep-silent-lab-ar43qcr3-pooler.neon.tech/pbos_runner?sslmode=require",
        PBOS_FORWARD_VERIFIER_NEON_ROLE: "pbos_checkpoint_verifier",
        PBOS_FORWARD_CHECKPOINT_KEY_FILE: "/private/checkpoint-key.txt"
    });

    it("accepts a pinned independent reader connection without opening it", () => {
        expect(requireForwardCheckpointReaderEnvironment(environment()).role).toBe("pbos_checkpoint_verifier");
    });

    it.each([
        ["PBOS_FORWARD_VERIFIER_DATABASE_URL", "postgresql://reader:fixture@other.neon.tech/pbos_runner?sslmode=require"],
        ["PBOS_FORWARD_VERIFIER_DATABASE_URL", "postgresql://pbos_checkpoint_verifier:fixture@ep-silent-lab-ar43qcr3.neon.tech/other?sslmode=require"],
        ["PBOS_FORWARD_VERIFIER_DATABASE_URL", "postgresql://pbos_checkpoint_verifier:fixture@ep-silent-lab-ar43qcr3.neon.tech/pbos_runner?sslmode=disable"],
        ["PBOS_FORWARD_VERIFIER_DATABASE_URL", "postgresql://pbos_checkpoint_verifier:fixture@ep-silent-lab-ar43qcr3.neon.tech/pbos_runner?sslmode=require&options=bad"],
        ["PBOS_FORWARD_VERIFIER_NEON_ROLE", "pbos_mb03_staging_executor"],
        ["PBOS_FORWARD_CHECKPOINT_KEY_FILE", "relative-key.txt"]
    ])("rejects unpinned reader configuration %s", (name, value) => {
        expect(() => requireForwardCheckpointReaderEnvironment({...environment(), [name]: value})).toThrow();
    });

    it("fails closed when independent reader inputs are missing", () => {
        expect(() => requireForwardCheckpointReaderEnvironment({})).toThrow("FORWARD_CHECKPOINT_READER_REQUIRED");
    });
});

describe("private local checkpoint key custody", () => {
    const roots: string[] = [];
    afterEach(() => { for (const root of roots.splice(0)) rmSync(root, {recursive: true, force: true}); });
    function file() {
        // macOS temporary paths can contain /var -> /private/var. Fixtures
        // must use the canonical root required by the unchanged custody check.
        const root = realpathSync(mkdtempSync(join(tmpdir(), "mb03-checkpoint-key-")));
        roots.push(root);
        const key = randomBytes(32);
        const path = join(root, "key.txt");
        writeFileSync(path, key.toString("base64") + "\n", {mode: 0o600});
        return {root, path, key};
    }

    it("reads only canonical 256-bit base64 from the owner's private file", () => {
        const f = file();
        expect(readForwardCheckpointKey(f.path)).toEqual(f.key);
    });

    it("rejects a shared-permission file", () => {
        const f = file();
        chmodSync(f.path, 0o644);
        expect(() => readForwardCheckpointKey(f.path)).toThrow("FORWARD_CHECKPOINT_KEY_FILE");
    });

    it("rejects symlinks and hardlinks", () => {
        const f = file();
        const alias = join(f.root, "alias");
        symlinkSync(f.path, alias);
        expect(() => readForwardCheckpointKey(alias)).toThrow("FORWARD_CHECKPOINT_KEY_PATH");
        linkSync(f.path, join(f.root, "hardlink"));
        expect(() => readForwardCheckpointKey(f.path)).toThrow("FORWARD_CHECKPOINT_KEY_FILE");
    });

    it("rejects a key reached through a symlinked parent directory", () => {
        const f = file();
        const alias = join(f.root, "parent-alias");
        symlinkSync(f.root, alias, "dir");
        expect(readForwardCheckpointKey(f.path)).toEqual(f.key);
        expect(() => readForwardCheckpointKey(join(alias, "key.txt"))).toThrow("FORWARD_CHECKPOINT_KEY_PATH");
    });

    it("rejects malformed base64", () => {
        const f = file();
        writeFileSync(f.path, "!".repeat(44));
        expect(() => readForwardCheckpointKey(f.path)).toThrow("FORWARD_CHECKPOINT_KEY_ENCODING");
    });
});
