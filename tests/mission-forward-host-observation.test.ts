import { beforeAll, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import candidate from "../infra/mb03/mission-001-forward-candidate.json";
import fixturePins from "../pbos/production-runtime/rehearsal-fixture.json";
import ciPolicies from "./fixtures/mission-forward-ci-policies.json";
import { evidenceDigest, evidenceJson } from "../pbos/master-builder/remote-attestation";
import { verifyForwardTarget, deriveForwardHostDeployment, deriveForwardPredecessorHistory, observeForwardHost, observeForwardImagePublication,
    readForwardImageArtifact, readForwardImagePublication, resolveForwardControllerExecutionImage, verifyForwardHostParity } from "../pbos/production-runtime/forward-host-observation";
import { constructForwardDeploymentDecision } from "../pbos/production-runtime/mission-forward-decision";
import { verifyForwardImagePublicationCli } from "../pbos/tools/mb03-verify-forward-image-publication";

// This suite isolates provider observation from the fixed real deployment pins.
// The actual decision policy has separate tests with its real immutable pins.
vi.mock("../pbos/production-runtime/mission-forward-decision", () => ({constructForwardDeploymentDecision: vi.fn()}));

type Json = Record<string, any>;
const root = "https://api.github.com/repos/sgwalton87/PBOS-CORE";
const coreCommit = "f".repeat(40);
const ownerNonce = "00ed4939-2825-435b-a66c-7e06be662cd7";
const attempt = "3eed4939-2825-435b-a66c-7e06be662cd7";
const executionName = "pbos-mb03-playbook-codex-newrun";
const image = "us-west1-docker.pkg.dev/pbos-genesis-staging/pbos-executor/mb03-playbook-controller@sha256:" + "a".repeat(64);
const pd = (value: unknown) => evidenceDigest(evidenceJson(value).replace(/[\u007f-\uffff]/g, c => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0")));

function providerFixture() {
    const p = candidate.deployment;
    const env = Object.entries({
        PBOS_PLAYBOOK_IMAGE: p.workerImage, PBOS_CODEX_BINARY_SHA256: p.codexBinary, PBOS_WORKER_MODEL: p.model,
        PBOS_MODEL_ORIGIN: p.modelOrigin, PBOS_MODEL_ADMIN_ORIGIN: p.modelAdminOrigin,
        PBOS_VERCEL_SANDBOX_PROJECT_ID: p.sandboxProject, PBOS_VERCEL_SANDBOX_TEAM_ID: p.sandboxTeam,
        PBOS_PROVIDER_PUBLIC_KEY_SHA256: p.providerPublicKeySha256, PBOS_PROVIDER_ID: p.providerId,
        PBOS_PROVIDER_AUTHORITY_ID: p.providerAuthorityId, PBOS_PLAYBOOK_SOURCE_SHA: p.playbookSource,
        PBOS_DISPATCH_JOURNAL_BUCKET: "pbos-genesis-staging-mb03-dispatch-journal", TEST_ASCII_HASH_PARITY: "café 🚀 \u007f"
    }).map(([name, value]) => ({name, value}));
    const task: Json = {maxRetries: 0, timeoutSeconds: "600", serviceAccountName: p.controllerIdentity,
        containers: [{image, command: ["/usr/local/bin/mb03-stage-secrets"],
            args: ["./node_modules/.bin/tsx", "pbos/tools/mb03-protected-playbook-codex.ts", "--forward-continuation"],
            env: [...env, {name: "PBOS_MODEL_ADMIN_CREDENTIAL", valueFrom: {secretKeyRef: {name: "mb03-model-broker-admin-credential", key: "1"}}}],
            volumeMounts: [{name: "state", mountPath: "/var/lib/pbos-missions"}, {name: "evidence", mountPath: "/var/lib/pbos-evidence"}],
            resources: {limits: {cpu: "1", memory: "512Mi"}}}],
        volumes: ["state", "evidence"].map(name => ({name, csi: {driver: "gcsfuse.run.googleapis.com", volumeAttributes: {
            bucketName: "pbos-genesis-staging-mb03-execution-state", mountOptions: "only-dir=synthetic" + (name === "evidence" ? "/evidence" : "")}}}))};
    const meta = (name: string, uid: string, generation: number) => ({name, uid, generation, namespace: "211508256780", labels: {"cloud.googleapis.com/location": "us-west1"}, annotations: {}});
    const ready = (generation: number) => ({observedGeneration: generation, conditions: [{type: "Ready", status: "True"}]});
    const annotations = {"run.googleapis.com/execution-environment": "gen2", "run.googleapis.com/network-interfaces": '[{"network":"staging","subnetwork":"private"}]'};
    const job: Json = {kind: "Job", metadata: meta("pbos-mb03-playbook-codex", p.jobUid, 50),
        spec: {template: {metadata: {annotations}, spec: {taskCount: 1, parallelism: 1, template: {spec: task}}}},
        status: {...ready(50), executionCount: 35, latestCreatedExecution: {name: executionName}}};
    const service: Json = {kind: "Service", metadata: {...meta("pbos-mb03-model-broker", p.brokerUid, 6), annotations: {"run.googleapis.com/maxScale": "1"}},
        spec: {}, status: {...ready(6), traffic: [{revisionName: p.brokerRevision, percent: 100, latestRevision: true}]}};
    const revision: Json = {kind: "Revision", metadata: meta(p.brokerRevision, "broker-revision-uid", 1), status: {...ready(1), imageDigest: p.brokerImage},
        spec: {serviceAccountName: p.brokerIdentity, containers: [{env: [
            {name: "PBOS_WORKER_MODEL", value: p.model}, {name: "PBOS_MODEL_ORIGIN", value: p.modelOrigin}, {name: "PBOS_MODEL_ADMIN_ORIGIN", value: p.modelAdminOrigin},
            {name: "PBOS_MODEL_UPSTREAM_KEY_FILE", value: "/var/run/upstream/key"}, {name: "PBOS_MODEL_BROKER_ADMIN_FILE", value: "/var/run/admin/key"}],
            volumeMounts: [{name: "upstream", mountPath: "/var/run/upstream"}, {name: "admin", mountPath: "/var/run/admin"}]}],
            volumes: [{name: "upstream", secret: {secretName: "mb03-model-upstream-api-key", items: [{key: "3", path: "key"}]}},
                {name: "admin", secret: {secretName: "mb03-model-broker-admin-credential", items: [{key: "1", path: "key"}]}}]}};
    const items = Array.from({length: 35}, (_, i): Json => {
        const name = i === 34 ? executionName : i === 33 ? candidate.latestExecution : `pbos-mb03-playbook-codex-prior${i}`;
        return {kind: "Execution", metadata: {...meta(name, "execution-uid-" + i, 1), annotations: {...annotations},
            creationTimestamp: new Date(Date.UTC(2026, 11, 8, 0, i)).toISOString(),
            labels: {"cloud.googleapis.com/location": "us-west1", "run.googleapis.com/job": "pbos-mb03-playbook-codex", "run.googleapis.com/jobUid": p.jobUid, "run.googleapis.com/jobGeneration": i === 34 ? "50" : "49"}},
            spec: {taskCount: 1, parallelism: 1, template: {spec: structuredClone(task)}},
            status: i === 34 ? {runningCount: 1, conditions: [{type: "Completed", status: "Unknown"}]} :
                {completionTime: new Date(Date.UTC(2026, 11, 8, 0, i, 10)).toISOString(), conditions: [{type: "Completed", status: "False"}]}};
    });
    const current = items[34];
    current.spec.template.spec.containers[0].env.push({name: "PBOS_SUCCESSOR_OWNER_NONCE", value: ownerNonce}, {name: "PBOS_RECOVERY_APPROVAL_JSON", value: "synthetic-private-approval"});
    return {job, service, revision, listing: {metadata: {}, items}, current};
}

function zipMembers(entries: [string, string | Buffer][]): Buffer {
    const locals: Buffer[] = [], centrals: Buffer[] = [];
    let offset = 0;
    for (const [name, content] of entries) {
        const raw = Buffer.from(content), compressed = deflateRawSync(raw), nameBytes = Buffer.from(name);
        const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20, 4); local.writeUInt16LE(8, 8);
        local.writeUInt32LE(compressed.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(nameBytes.length, 26);
        const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50); central.writeUInt16LE(20, 6); central.writeUInt16LE(8, 10);
        central.writeUInt32LE(compressed.length, 20); central.writeUInt32LE(raw.length, 24); central.writeUInt16LE(nameBytes.length, 28); central.writeUInt32LE(offset, 42);
        const member = Buffer.concat([local, nameBytes, compressed]);
        locals.push(member); centrals.push(Buffer.concat([central, nameBytes])); offset += member.length;
    }
    const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
    end.writeUInt32LE(centrals.reduce((sum, entry) => sum + entry.length, 0), 12); end.writeUInt32LE(offset, 16);
    return Buffer.concat([...locals, ...centrals, end]);
}

function zip(content: string, name = "mb03-readiness-pinned.yaml"): Buffer {
    return zipMembers([[name, content]]);
}

function imageIndex() {
    const value = {schemaVersion: 2, mediaType: "application/vnd.oci.image.index.v1+json", manifests: [
        {mediaType: "application/vnd.oci.image.manifest.v1+json", digest: "sha256:" + "b".repeat(64), size: 1234, platform: {os: "linux", architecture: "amd64"}},
        {mediaType: "application/vnd.oci.image.manifest.v1+json", digest: "sha256:" + "c".repeat(64), size: 567, platform: {os: "unknown", architecture: "unknown"}}
    ]};
    const raw = Buffer.from(JSON.stringify(value));
    return {value, raw, root: image.slice(0, image.lastIndexOf("@") + 1) + "sha256:" + evidenceDigest(raw), child: image.slice(0, image.lastIndexOf("@") + 1) + value.manifests[0].digest};
}

function sourceResponses(): Record<string, Json> {
    const responses: Record<string, Json> = {};
    const content = (repository: string, path: string, sha: string, raw: Buffer) => {
        responses[`repos/${repository}/contents/${path}?ref=${sha}`] = {type: "file", path, encoding: "base64", content: raw.toString("base64"), sha: createHash("sha1").update(`blob ${raw.length}\0`).update(raw).digest("hex")};
    };
    for (const path of ["pbos/production-runtime/fenced-playbook-pr-executor.ts", "pbos/production-runtime/github-app-playbook-pr-api.ts", "pbos/production-runtime/hosted-forward-continuation.ts",
        "pbos/production-runtime/hosted-playbook-codex-composition.ts", "pbos/production-runtime/rehearsal-destination.ts", "pbos/master-builder/independent-disposable-verifier.ts",
        "pbos/tools/mb03-verify-terminal-delivery.ts", "containers/mb03-controller/rehearsal_gate.py", "pbos/production-runtime/rehearsal-fixture.json", "infra/mb03/mission-001-forward-candidate.json", "pbos/tools/mb03-protected-playbook-codex.ts", "pbos/production-runtime/forward-host-observation.ts"])
        content("sgwalton87/PBOS-CORE", path, coreCommit, readFileSync(path));
    content(candidate.repository, ".github/workflows/ci.yml", candidate.publication.candidatePublicationBase, Buffer.from(ciPolicies.mission.content));
    content(fixturePins.repository, ".github/workflows/verify-disposable-edit.yml", fixturePins.baseSha, Buffer.from(ciPolicies.rehearsal.content));
    responses[`repos/${candidate.repository}`] = {id: 1273877600, full_name: candidate.repository,
        default_branch: "main", disabled: false, archived: false, has_pull_requests: true};
    const base = candidate.publication.candidatePublicationBase;
    responses[`repos/${candidate.repository}/git/commits/${base}`] = {sha: base, tree: {sha: "b37fa029ff4d8779b3d1adc508935e8cf0dbf53d"}};
    for (const revision of [candidate.originalSource, base]) content(candidate.repository, candidate.publication.path,
        revision, readFileSync("pbos/production-runtime/tests/fixtures/mission-001-reviewed-input.md"));
    responses[`repos/${fixturePins.repository}`] = {id: fixturePins.repositoryId, private: true};
    for (const [repo, ref, sha, id, path] of [[candidate.repository, "main", candidate.publication.candidatePublicationBase, 327448423, ".github/workflows/ci.yml"],
        [fixturePins.repository, fixturePins.baseRef, fixturePins.baseSha, 439358392, ".github/workflows/verify-disposable-edit.yml"]]) {
        responses[`repos/${repo}/git/ref/heads/${ref}`] = {ref: "refs/heads/" + ref, object: {type: "commit", sha}};
        responses[`repos/${repo}/actions/workflows/${id}`] = {id, path, state: "active"};
    }
    return responses;
}

let python: Json;
let sources: Record<string, Json>;
beforeAll(() => {
    const provider = providerFixture();
    sources = sourceResponses();
    python = JSON.parse(execFileSync("python3", ["-B", "-c", [
        "import json,sys",
        "sys.path.insert(0,'containers/mb03-controller')",
        "import rehearsal_gate as gate",
        "x=json.load(sys.stdin)",
        "deployment=gate.verify_deployment_exports('--forward-continuation',x['job'],x['service'],x['revision'])['plannedDeployment']",
        "policies=gate.derive_forward_publication_policies(x['commit'],x['attempt'],lambda path:x['sources'][path])",
        "print(json.dumps(dict(deployment=deployment,policies=policies)))"
    ].join("\n")], {input: JSON.stringify({...provider, sources, commit: coreCommit, attempt}), encoding: "utf8"}));
});

function receiptFixture(deployment = python.deployment): Json {
    const mission = {...Object.fromEntries(Object.entries(deployment).filter(([, value]) => typeof value === "string")),
        ...python.policies.mission, isolationPolicy: candidate.missionIsolationProfile, authorization: "mission-approval", credentialReferences: "mission-credentials",
        inputData: "mission-input", repositoryId: "1273877600", stateDestination: candidate.deployment.storageBindings.stateDestination, evidenceDestination: candidate.deployment.storageBindings.evidenceDestination};
    const rehearsal = {...mission, ...python.policies.rehearsal, isolationPolicy: "b".repeat(64), authorization: "rehearsal-approval", credentialReferences: "rehearsal-credentials",
        controllerEntrypoint: deployment.rehearsalControllerEntrypoint, inputData: "rehearsal-input", repositoryId: String(fixturePins.repositoryId), stateDestination: "rehearsal-state", evidenceDestination: "rehearsal-evidence"};
    const parity = {schema: "pbos.mb03.scope-aware-parity.v1", missionExecutionAuthorized: false, missionContractSha256: pd(mission), rehearsalContractSha256: pd(rehearsal),
        isolationProfiles: {mission: mission.isolationPolicy, rehearsal: rehearsal.isolationPolicy},
        differences: Object.fromEntries(Object.keys(mission).filter(key => (mission as Json)[key] !== (rehearsal as Json)[key]).map(key => [key, {mission: (mission as Json)[key], rehearsal: (rehearsal as Json)[key]}]))};
    const execution = "projects/pbos-genesis-staging/locations/us-west1/jobs/pbos-mb03-playbook-rehearsal/executions/pbos-mb03-playbook-rehearsal-fixture";
    return {receipt: {schema: "pbos.mb03.disposable-rehearsal.forward.v2", status: "PASS", missionId: candidate.missionId,
        execution, attemptNonce: attempt, verifiedAt: "2026-12-07T00:00:00Z", expiresAt: "2026-12-09T00:00:00Z", plannedDeployment: deployment,
        missionContract: mission, observedContract: rehearsal, forwardParity: {record: parity, reviewComment: 2},
        workerShutdownProof: {archive: {value: {provision: {payload: {isolationProfile: rehearsal.isolationPolicy}}}}},
        checks: Object.fromEntries(["workerEdit", "brokerStream", "exactDiff", "draftPublication", "exactHeadCI", "workerShutdown", "credentialRetirement", "independentExecutionReceipt"]
            .map(name => [name, {execution, evidenceSha256: "c".repeat(64)}]))}, reviewComment: 1};
}

function networkFixture(index?: ReturnType<typeof imageIndex>) {
    const provider = providerFixture();
    if (index) {
        provider.job.spec.template.spec.template.spec.containers[0].image = index.root;
        provider.current.spec.template.spec.containers[0].image = index.child;
    }
    const packet = receiptFixture(deriveForwardHostDeployment(provider.job, provider.service, provider.revision));
    const publishedYaml = readFileSync("job.mb03-readiness.yaml", "utf8")
        .replace("REPLACE_WITH_APPROVED_CONTROLLER_IMAGE_DIGEST", index?.root ?? image);
    const archive = index ? zipMembers([["mb03-readiness-pinned.yaml", publishedYaml], ["mb03-controller-manifest.json", index.raw]]) : zip(publishedYaml);
    const reviewer = {id: 359396399, login: "PlaybookNoReply"};
    const responses: Record<string, Json> = Object.fromEntries(Object.entries(structuredClone(sources)).map(([path, value]) => ["https://api.github.com/" + path, value]));
    responses[root + "/issues/comments/1"] = {id: 1, issue_url: root + "/issues/95", user: reviewer, body: "Independently verified MB-03 rehearsal PASS " + pd(packet.receipt), updated_at: "2026-12-07T00:01:00Z"};
    responses[root + "/issues/comments/2"] = {id: 2, issue_url: root + "/issues/95", user: reviewer, body: "Independently verified MB-03 forward parity PASS " + pd(packet.receipt.forwardParity.record)};
    responses[root + "/actions/runs/3"] = {id: 3, repository: {id: 1321290119}, head_repository: {id: 1321290119}, path: ".github/workflows/mb03-playbook-controller-image.yml",
        event: "workflow_dispatch", head_branch: "main", actor: {id: 294628948}, run_attempt: 1, status: "completed", conclusion: "success", head_sha: coreCommit, workflow_id: 4};
    responses[root + "/actions/workflows/mb03-playbook-controller-image.yml"] = {id: 4, path: ".github/workflows/mb03-playbook-controller-image.yml"};
    responses[root + "/actions/runs/3/attempts/1/jobs?per_page=100"] = {total_count: 1, jobs: [{name: "Publish controller image to existing pbos-executor — no Cloud Run deploy",
        conclusion: "success", head_sha: coreCommit, run_attempt: 1, steps: ["Build and publish controller only", "Validate image-pinned readiness manifest offline", "Preserve digest-pinned non-mission readiness manifest for separate review"].map(name => ({name, conclusion: "success"}))}]};
    responses[root + "/actions/runs/3/artifacts?per_page=100"] = {total_count: 1, artifacts: [{id: 5, name: "mb03-readiness-pinned-" + coreCommit, expired: false, size_in_bytes: archive.length, digest: "sha256:" + evidenceDigest(archive), workflow_run: {id: 3, head_sha: coreCommit}}]};
    const runBase = "https://us-west1-run.googleapis.com/apis/run.googleapis.com/v1/namespaces/pbos-genesis-staging";
    const serving = "https://us-west1-run.googleapis.com/apis/serving.knative.dev/v1/namespaces/pbos-genesis-staging";
    responses[runBase + "/jobs/pbos-mb03-playbook-codex"] = provider.job;
    responses[serving + "/services/pbos-mb03-model-broker"] = provider.service;
    responses[serving + "/revisions/" + candidate.deployment.brokerRevision] = provider.revision;
    responses[runBase + "/executions?labelSelector=run.googleapis.com%2Fjob%3Dpbos-mb03-playbook-codex&limit=1000"] = provider.listing;
    responses[runBase + "/executions/" + executionName] = provider.current;
    const url = "https://fixture.blob.core.windows.net/artifact?sig=synthetic";
    const request = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const target = String(input);
        expect(init?.method).toBe("GET");
        if (target === root + "/actions/artifacts/5/zip") return new Response(null, {status: 302, headers: {Location: url}});
        if (target === url) { expect(init?.headers).toBeUndefined(); return new Response(new Uint8Array(archive)); }
        if (!(target in responses)) throw Error("Unanticipated read: " + target);
        const authorization = (init?.headers as Record<string, string>).Authorization;
        expect(authorization).toBe(target.startsWith("https://api.github.com/") ? "Bearer read-only-core-fixture-platform" : "Bearer google-read-only");
        return new Response(JSON.stringify(responses[target]), {headers: {"content-type": "application/json"}});
    });
    const options = {executionName, ownerNonce, rehearsalPacket: packet, imageBuildRunId: "3", githubReadToken: "read-only-core-fixture-platform",
        googleAccessToken: vi.fn(async () => "google-read-only"), signal: AbortSignal.timeout(30000), request: request as typeof fetch, now: () => new Date("2026-12-08T01:00:00Z")};
    return {provider, packet, archive, responses, request, options};
}

describe("publication readback before deployment", () => {
    function options(f: ReturnType<typeof networkFixture>) {
        return {imageBuildRunId: "3", expectedSourceCommit: coreCommit,
            githubReadToken: f.options.githubReadToken, signal: f.options.signal, request: f.options.request};
    }

    it("authenticates only publication evidence without execution, Google, rehearsal or nonce inputs", async () => {
        const index = imageIndex(), f = networkFixture(index);
        const result = await observeForwardImagePublication(options(f));
        expect(result).toEqual({runId: "3", sourceCommit: coreCommit, artifactId: 5,
            artifactSha256: "sha256:" + evidenceDigest(f.archive), image: index.root,
            controllerAmd64Image: index.child, controllerManifest: index.raw});
        expect(f.options.googleAccessToken).not.toHaveBeenCalled();
        expect(f.request.mock.calls.map(([url]) => String(url))).toEqual([
            root + "/actions/runs/3", root + "/actions/workflows/mb03-playbook-controller-image.yml",
            root + "/actions/runs/3/attempts/1/jobs?per_page=100", root + "/actions/runs/3/artifacts?per_page=100",
            root + "/actions/artifacts/5/zip", "https://fixture.blob.core.windows.net/artifact?sig=synthetic",
            root + "/actions/runs/3"
        ]);
        expect(f.request.mock.calls.every(([, init]) => init?.method === "GET")).toBe(true);
    });

    it("binds the independently selected source and refuses a missing or malformed source before reading", async () => {
        const f = networkFixture(imageIndex());
        await expect(observeForwardImagePublication({...options(f), expectedSourceCommit: "e".repeat(40)}))
            .rejects.toThrow("FORWARD_IMAGE_SOURCE_COMMIT");
        expect(f.request).toHaveBeenCalledTimes(1);
        f.request.mockClear();
        for (const expectedSourceCommit of ["main", "", undefined]) {
            await expect(observeForwardImagePublication({...options(f), expectedSourceCommit: expectedSourceCommit as string}))
                .rejects.toThrow();
        }
        expect(f.request).not.toHaveBeenCalled();
    });

    it("rejects a push publication before reading any artifact, even on the intended main SHA", async () => {
        const f = networkFixture(imageIndex());
        f.responses[root + "/actions/runs/3"].event = "push";
        await expect(observeForwardImagePublication(options(f))).rejects.toThrow("FORWARD_IMAGE_RUN_EVENT");
        expect(f.request).toHaveBeenCalledTimes(1);
    });

    it.each(["expired-artifact", "retried-run", "changed-archive", "missing-publication-step"])
    ("refuses unverified publication evidence: %s", async kind => {
        const f = networkFixture(imageIndex());
        const artifact = f.responses[root + "/actions/runs/3/artifacts?per_page=100"].artifacts[0];
        if (kind === "expired-artifact") artifact.expired = true;
        if (kind === "retried-run") f.responses[root + "/actions/runs/3"].run_attempt = 2;
        if (kind === "changed-archive") artifact.digest = "sha256:" + "d".repeat(64);
        if (kind === "missing-publication-step") f.responses[root + "/actions/runs/3/attempts/1/jobs?per_page=100"].jobs[0].steps.pop();
        await expect(observeForwardImagePublication(options(f))).rejects.toThrow(/FORWARD_IMAGE/);
    });

    it("requires the retained manifest for a new rollout without removing legacy observer compatibility", async () => {
        const f = networkFixture();
        await expect(observeForwardImagePublication(options(f))).rejects.toThrow("FORWARD_CONTROLLER_MANIFEST_REQUIRED");
        await expect(observeForwardHost(f.options)).resolves.toMatchObject({inputs: {coreCommit}});
    });

    it("authenticates the raw index even when the containing ZIP has a matching provider digest", async () => {
        const index = imageIndex(), f = networkFixture(index);
        const tampered = zipMembers([["mb03-readiness-pinned.yaml", `- image: ${index.root}\n`],
            ["mb03-controller-manifest.json", Buffer.concat([index.raw, Buffer.from(" ")])]]);
        const artifact = f.responses[root + "/actions/runs/3/artifacts?per_page=100"].artifacts[0];
        artifact.digest = "sha256:" + evidenceDigest(tampered);
        artifact.size_in_bytes = tampered.length;
        const request = (async (input, init) => String(input).startsWith("https://fixture.blob.core.windows.net/")
            ? new Response(new Uint8Array(tampered)) : f.options.request(input, init)) as typeof fetch;
        await expect(observeForwardImagePublication({...options(f), request})).rejects.toThrow("FORWARD_CONTROLLER_MANIFEST_DIGEST");
    });

    it("rejects run changes during the readback", async () => {
        const f = networkFixture(imageIndex());
        let runReads = 0;
        const request = (async (input, init) => {
            if (String(input) === root + "/actions/runs/3" && ++runReads === 2)
                return new Response(JSON.stringify({...f.responses[String(input)], run_attempt: 2}));
            return f.options.request(input, init);
        }) as typeof fetch;
        await expect(observeForwardImagePublication({...options(f), request})).rejects.toThrow("FORWARD_IMAGE_BUILD_CHANGED");
    });

    it("passes only verified public evidence through the rollout CLI", async () => {
        const index = imageIndex(), f = networkFixture(index);
        const result = await verifyForwardImagePublicationCli(["--source", coreCommit, "--run-id", "3"],
            {GH_TOKEN: f.options.githubReadToken}, f.options.request);
        expect(result).toEqual({runId: "3", sourceCommit: coreCommit, artifactId: 5,
            artifactSha256: "sha256:" + evidenceDigest(f.archive), image: index.root,
            controllerAmd64Image: index.child, controllerManifestBase64: index.raw.toString("base64")});
        expect(JSON.stringify(result)).not.toContain(f.options.githubReadToken);
        await expect(verifyForwardImagePublicationCli(["--source", coreCommit, "--run-id", "3"], {}, f.options.request))
            .rejects.toThrow("FORWARD_GITHUB_READ_CREDENTIAL");
    });

    it("redacts command-line validation failures without writing any proof to stdout", () => {
        let caught: any;
        try {
            execFileSync(process.execPath, ["--import", "tsx", "pbos/tools/mb03-verify-forward-image-publication.ts",
                "--source", "private-input-must-not-be-printed", "--run-id", "3"],
            {encoding: "utf8", timeout: 10000, stdio: "pipe", env: {...process.env, GH_TOKEN: "private-token-must-not-be-printed"}});
        } catch (error) { caught = error; }
        expect(caught?.status).toBe(1);
        expect(caught?.stdout).toBe("");
        expect(caught?.stderr).toBe("Forward image publication verification failed; inspect the source and publication run.\n");
    });
});

describe("authenticated forward host observation", () => {
    it("reconstructs identical deployment hashes to the independent Python verifier including Unicode escaping", () => {
        const {job, service, revision} = providerFixture();
        expect(deriveForwardHostDeployment(job, service, revision)).toEqual(python.deployment);
    });

    it("matches Python when the stored recovery default is overridden by the forward execution", () => {
        const f = providerFixture();
        f.job.spec.template.spec.template.spec.containers[0].args[2] = "--recover-plan-ready";
        const expected = JSON.parse(execFileSync("python3", ["-B", "-c", [
            "import json,sys", "sys.path.insert(0,'containers/mb03-controller')", "import rehearsal_gate as gate", "x=json.load(sys.stdin)",
            "print(json.dumps(gate.verify_deployment_exports('--forward-continuation',x['job'],x['service'],x['revision'])['plannedDeployment']))"
        ].join("\n")], {input: JSON.stringify(f), encoding: "utf8"}));
        expect(deriveForwardHostDeployment(f.job, f.service, f.revision)).toEqual(expected);
        expect(expected.controllerEntrypoint).toBe(python.deployment.controllerEntrypoint);
        expect(expected.jobSpecSha256).not.toBe(python.deployment.jobSpecSha256);
        expect(deriveForwardPredecessorHistory(f.job, f.listing, f.current, executionName, ownerNonce)).toMatchObject({executionCount: 34});
        f.current.spec.template.spec.containers[0].args[2] = "--recover-plan-ready";
        expect(() => deriveForwardPredecessorHistory(f.job, f.listing, f.current, executionName, ownerNonce)).toThrow("FORWARD_EXECUTION_ARGUMENTS");
    });

    it("reads source-bound policies, approved receipt, current resources and predecessor history without mutations", async () => {
        const f = networkFixture();
        const result = await observeForwardHost(f.options);
        expect(result.inputs.coreCommit).toBe(coreCommit);
        expect(result.inputs.deployment).toEqual(python.deployment);
        expect(result.inputs.executionCount).toBe(34);
        expect(result.inputs.latestExecution).toBe(candidate.latestExecution);
        expect(result.observation).toMatchObject({executionAuthorized: false, executionCount: 34});
        expect(constructForwardDeploymentDecision).toHaveBeenCalledWith(result.inputs);
        expect(f.request.mock.calls.every(([, init]) => init?.method === "GET")).toBe(true);
    });

    it("authenticates the published index before accepting Cloud Run's Linux/amd64 child image", async () => {
        const index = imageIndex(), f = networkFixture(index);
        const result = await observeForwardHost(f.options);
        expect(result.inputs.deployment.controllerImage).toBe(index.root);
        expect(f.provider.current.spec.template.spec.containers[0].image).toBe(index.child);
        expect(() => deriveForwardPredecessorHistory(f.provider.job, f.provider.listing, f.provider.current, executionName, ownerNonce)).toThrow("FORWARD_EXECUTION_IMAGE");
        f.provider.current.spec.template.spec.containers[0].image = image;
        expect(() => deriveForwardPredecessorHistory(f.provider.job, f.provider.listing, f.provider.current, executionName, ownerNonce, index.raw)).toThrow("FORWARD_EXECUTION_IMAGE");
    });

    it("accepts a retained root reference while still validating the supplied index proof", async () => {
        const index = imageIndex(), f = networkFixture(index);
        f.provider.current.spec.template.spec.containers[0].image = index.root;
        const result = await observeForwardHost(f.options);
        expect(result.inputs.deployment.controllerImage).toBe(index.root);
        expect(result.inputs.executionCount).toBe(34);
        const corrupt = Buffer.concat([index.raw, Buffer.from(" ")]);
        expect(() => deriveForwardPredecessorHistory(f.provider.job, f.provider.listing, f.provider.current, executionName, ownerNonce, corrupt))
            .toThrow("FORWARD_CONTROLLER_MANIFEST_DIGEST");
    });

    it("uses the existing Python root-to-child proof on a retained real registry index", () => {
        const raw = readFileSync("infra/mb03/writer-readiness-controller.index.json");
        const rootImage = image.slice(0, image.lastIndexOf("@") + 1) + "sha256:" + evidenceDigest(raw);
        const expected = execFileSync("python3", ["-B", "-c", [
            "import runpy,sys", "sys.path.insert(0,'containers/mb03-controller')",
            "verify=runpy.run_path('containers/mb03-controller/verify-existing-readiness.py')['execution_image_from_index']",
            "print(verify(sys.argv[1],sys.stdin.buffer.read()))"
        ].join("\n"), rootImage], {input: raw, encoding: "utf8"}).trim();
        expect(resolveForwardControllerExecutionImage(rootImage, raw)).toBe(expected);
    });

    it.each(["foreign-root", "duplicate-child", "missing-child", "malformed-digest", "wrong-media-type"])("rejects invalid index proof: %s", kind => {
        const index = imageIndex();
        if (kind === "duplicate-child") index.value.manifests.push(structuredClone(index.value.manifests[0]));
        if (kind === "missing-child") index.value.manifests[0].platform.architecture = "arm64";
        if (kind === "malformed-digest") index.value.manifests[0].digest = "sha256:not-a-digest";
        if (kind === "wrong-media-type") index.value.manifests[0].mediaType = "application/vnd.oci.image.index.v1+json";
        const raw = Buffer.from(JSON.stringify(index.value));
        const rootImage = kind === "foreign-root" ? image : image.slice(0, image.lastIndexOf("@") + 1) + "sha256:" + evidenceDigest(raw);
        expect(() => resolveForwardControllerExecutionImage(rootImage, raw)).toThrow(/FORWARD_CONTROLLER/);
    });

    it("retains direct single-manifest image identity and rejects extra artifact members", () => {
        const raw = Buffer.from(JSON.stringify({schemaVersion: 2, mediaType: "application/vnd.oci.image.manifest.v1+json", config: {}, layers: []}));
        const rootImage = image.slice(0, image.lastIndexOf("@") + 1) + "sha256:" + evidenceDigest(raw);
        const publication = zipMembers([["mb03-readiness-pinned.yaml", `image: ${rootImage}\n`], ["mb03-controller-manifest.json", raw]]);
        expect(readForwardImagePublication(publication)).toEqual({image: rootImage, controllerManifest: raw});
        expect(resolveForwardControllerExecutionImage(rootImage, raw)).toBe(rootImage);
        expect(() => readForwardImagePublication(zipMembers([["mb03-readiness-pinned.yaml", `image: ${image}\n`], ["mb03-readiness-pinned.yaml", `image: ${image}\n`]]))).toThrow("FORWARD_IMAGE_ARTIFACT_NAME");
        expect(() => readForwardImagePublication(zipMembers([["mb03-readiness-pinned.yaml", `image: ${image}\n`], ["foreign.json", raw]]))).toThrow("FORWARD_IMAGE_ARTIFACT_NAME");
    });

    it("reads the actual readiness template rendered by the image publication script", () => {
        const dir = mkdtempSync(join(tmpdir(), "mb03-forward-image-publication-"));
        try {
            const raw = readFileSync("infra/mb03/writer-readiness-controller.index.json");
            const rootImage = image.slice(0, image.lastIndexOf("@") + 1) + "sha256:" + evidenceDigest(raw);
            const output = join(dir, "mb03-readiness-pinned.yaml");
            expect(execFileSync("sh", ["containers/mb03-controller/pin-readiness.sh", rootImage, output],
                {encoding: "utf8", timeout: 10000})).toBe("MB03_PIN:READY_FOR_SEPARATE_READ_ONLY_REVIEW\n");
            const yaml = readFileSync(output, "utf8");
            expect(yaml).toContain("- image: " + rootImage);
            const archive = zipMembers([["mb03-readiness-pinned.yaml", yaml], ["mb03-controller-manifest.json", raw]]);
            expect(readForwardImagePublication(archive)).toEqual({image: rootImage, controllerManifest: raw});
        } finally { rmSync(dir, {recursive: true, force: true}); }
    });

    it.each([
        ["mixed duplicate declarations", `- image: ${image}\nimage: ${image}\n`],
        ["duplicate sequence declarations", `- image: ${image}\n- image: ${image}\n`],
        ["commented declaration", `# image: ${image}\n`],
        ["commented sequence declaration", `# - image: ${image}\n`],
        ["inline comment", `- image: ${image} # comment\n`],
        ["quoted image", `- image: "${image}"\n`],
        ["unquoted trailing text", `- image: ${image} garbage\n`],
        ["invalid sequence marker", `-image: ${image}\n`]
    ])("rejects an ambiguous or unsupported image line: %s", (_name, yaml) => {
        expect(() => readForwardImageArtifact(zip(yaml))).toThrow("FORWARD_IMAGE_ARTIFACT_IMAGE");
    });

    it.each(["missing", "wrong-reviewer", "wrong-digest"])("rejects %s forward parity before provider state is accepted", async kind => {
        const f = networkFixture();
        if (kind === "missing") delete f.packet.receipt.forwardParity;
        if (kind === "wrong-reviewer") f.responses[root + "/issues/comments/2"].user = {id: 294628948, login: "sgwalton87"};
        if (kind === "wrong-digest") f.responses[root + "/issues/comments/2"].body += "changed";
        await expect(observeForwardHost(f.options)).rejects.toThrow(/FORWARD_PARITY/);
    });

    it.each(["pull_request", "rerun", "skipped-publication", "wrong-artifact-source", "bad-artifact-digest"])("rejects image source evidence: %s", async kind => {
        const f = networkFixture();
        if (kind === "pull_request") f.responses[root + "/actions/runs/3"].event = "pull_request";
        if (kind === "rerun") f.responses[root + "/actions/runs/3"].run_attempt = 2;
        if (kind === "skipped-publication") f.responses[root + "/actions/runs/3/attempts/1/jobs?per_page=100"].jobs[0].conclusion = "skipped";
        if (kind === "wrong-artifact-source") f.responses[root + "/actions/runs/3/artifacts?per_page=100"].artifacts[0].workflow_run.head_sha = "b".repeat(40);
        if (kind === "bad-artifact-digest") f.responses[root + "/actions/runs/3/artifacts?per_page=100"].artifacts[0].digest = "sha256:" + "b".repeat(64);
        await expect(observeForwardHost(f.options)).rejects.toThrow(/FORWARD_IMAGE/);
    });

    it("rejects a redirected artifact host and never sends its GitHub bearer to storage", async () => {
        const f = networkFixture();
        const original = f.options.request;
        f.options.request = (async (input, init) => String(input).endsWith("/artifacts/5/zip") ?
            new Response(null, {status: 302, headers: {Location: "https://attacker.invalid/artifact"}}) : original(input, init)) as typeof fetch;
        await expect(observeForwardHost(f.options)).rejects.toThrow("FORWARD_IMAGE_ARTIFACT_HOST");
        expect(f.request.mock.calls.some(([input]) => String(input).startsWith("https://attacker.invalid"))).toBe(false);
    });

    it("rejects base ref drift even with a still-valid independent receipt", async () => {
        const f = networkFixture();
        f.responses[`https://api.github.com/repos/${candidate.repository}/git/ref/heads/main`].object.sha = "e".repeat(40);
        await expect(observeForwardHost(f.options)).rejects.toThrow("FORWARD_PUBLICATION_BASE_DRIFT");
    });

    it("rejects a changed named source blob before accepting its policy hash", async () => {
        const f = networkFixture();
        const key = `${root}/contents/pbos/production-runtime/hosted-forward-continuation.ts?ref=${coreCommit}`;
        f.responses[key].content = Buffer.from("tampered").toString("base64");
        await expect(observeForwardHost(f.options)).rejects.toThrow("FORWARD_SOURCE_FILE_BLOB");
    });

    it.each(["extra-execution", "predecessor", "mount", "timeout", "secret-env", "network"])("rejects execution drift: %s", kind => {
        const f = providerFixture();
        if (kind === "extra-execution") f.job.status.executionCount++;
        if (kind === "predecessor") f.listing.items[33].metadata.name = "pbos-mb03-playbook-codex-other";
        if (kind === "mount") f.current.spec.template.spec.volumes[0].csi.volumeAttributes.bucketName = "unreviewed-bucket";
        if (kind === "timeout") f.current.spec.template.spec.timeoutSeconds = "601";
        if (kind === "secret-env") f.current.spec.template.spec.containers[0].env.push({name: "UNREVIEWED_SECRET", value: "do-not-disclose"});
        if (kind === "network") f.current.metadata.annotations["run.googleapis.com/vpc-access-egress"] = "all-traffic";
        let caught: Error | undefined;
        try { deriveForwardPredecessorHistory(f.job, f.listing, f.current, executionName, ownerNonce); } catch (error) { caught = error as Error; }
        expect(caught).toBeDefined();
        expect(caught?.message).not.toContain("do-not-disclose");
    });

    it("uses the authenticated lifetime counter when older executions have been pruned", () => {
        const f = providerFixture();
        f.listing.items = f.listing.items.slice(-2);
        expect(deriveForwardPredecessorHistory(f.job, f.listing, f.current, executionName, ownerNonce)).toEqual({executionCount: 34, latestExecution: candidate.latestExecution});
    });

    it("requires the exact directed controller split and its explicit parity record on generation 54", () => {
        const dedicated = "pbos-mb03-a1-controller@pbos-genesis-staging.iam.gserviceaccount.com";
        const shared = candidate.deployment.controllerIdentity;
        function packet(mission = dedicated, rehearsal = shared, generation = "54") {
            const receipt = receiptFixture({...python.deployment, jobGeneration:generation, controllerIdentity:mission}).receipt;
            receipt.observedContract.controllerIdentity = rehearsal;
            const record = receipt.forwardParity.record;
            record.rehearsalContractSha256 = pd(receipt.observedContract);
            if (mission !== rehearsal) record.differences.controllerIdentity = {mission,rehearsal};
            return receipt;
        }
        expect(verifyForwardHostParity(packet()).record.missionExecutionAuthorized).toBe(false);
        for (const invalid of [packet(shared,shared),packet(dedicated,dedicated),packet(shared,dedicated),
            packet(dedicated,"other"),packet("other",shared),packet(dedicated,shared,"53")])
            expect(()=>verifyForwardHostParity(invalid)).toThrow();
        const omitted = packet();
        delete omitted.forwardParity.record.differences.controllerIdentity;
        expect(()=>verifyForwardHostParity(omitted)).toThrow("FORWARD_PARITY_DIFFERENCES");
        const wrong = packet();
        wrong.plannedDeployment.jobUid="00000000-0000-4000-8000-000000000000";
        expect(()=>verifyForwardHostParity(wrong)).toThrow();
    });

    it("refuses a receipt whose contract contains unapproved worker changes", () => {
        const receipt = receiptFixture().receipt;
        receipt.observedContract.workerImage += "changed";
        expect(() => verifyForwardHostParity(receipt)).toThrow("FORWARD_PARITY_UNAPPROVED_DIFFERENCE");
    });

    it("requires one bounded, named artifact member instead of extracting paths", () => {
        expect(readForwardImageArtifact(zip(`image: ${image}\n`))).toBe(image);
        expect(() => readForwardImageArtifact(zip(`image: ${image}\n`, "../outside.yaml"))).toThrow("FORWARD_IMAGE_ARTIFACT_NAME");
        expect(() => readForwardImageArtifact(zip(`image: ${image}\nimage: ${image}\n`))).toThrow("FORWARD_IMAGE_ARTIFACT_IMAGE");
        expect(() => readForwardImageArtifact(Buffer.alloc(1024 * 1024 + 1))).toThrow("FORWARD_IMAGE_ARTIFACT_SIZE");
    });
});

describe("read-only Platform target before signing", () => {
    it.each(["source", "base", "tree", "repository", "workflow"])("rejects %s drift", async field => {
        const data = sourceResponses();
        const root = "repos/" + candidate.repository;
        const {path, candidatePublicationBase: base} = candidate.publication;
        if (field === "tree") data[root + "/git/commits/" + base].tree.sha = "c".repeat(40);
        else if (field === "repository") data[root].id = fixturePins.repositoryId;
        else if (field === "workflow") data[root + "/actions/workflows/327448423"].state = "disabled_manually";
        else {
            const file = data[root + "/contents/" + path + "?ref=" + (field === "source" ? candidate.originalSource : base)];
            file.content = Buffer.from("drift").toString("base64");
            file.sha = createHash("sha1").update("blob 5\0drift").digest("hex");
        }
        await expect(verifyForwardTarget(async url => data[url.slice("https://api.github.com/".length)]))
            .rejects.toThrow(/FORWARD_(BASE_TREE|MISSION_REPOSITORY|CI_WORKFLOW|PREIMAGE_DRIFT)/);
    });
});
