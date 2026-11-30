import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { interruptedPlan } from "../../production-runtime/hosted-plan-ready-inspection";
import { verifyRecoveryWriterGrant } from "../mb03-protected-playbook-codex";

const job = "pbos-mb03-playbook-readiness";
const account = "pbos-mb03-playbook-codex@pbos-genesis-staging.iam.gserviceaccount.com";
const repo = {id: 1273877600, full_name: "sgwalton87/playbook-platform"};
const grant = {token: "offline-fixture-only", repositories: [repo],
    permissions: {contents: "write", pull_requests: "write", metadata: "read"},
    expires_at: new Date(Date.now() + 3600000).toISOString()};
const env = {CLOUD_RUN_JOB: job, CLOUD_RUN_EXECUTION: job + "-fixture", CLOUD_RUN_TASK_INDEX: "0",
    CLOUD_RUN_TASK_COUNT: "1", CLOUD_RUN_TASK_ATTEMPT: "0", PBOS_MISSION_EXECUTION_APPROVED: "false",
    PBOS_PLAYBOOK_SOURCE_SHA: interruptedPlan.commit, PBOS_EXPECTED_RUNTIME_SERVICE_ACCOUNT: account,
    PBOS_GITHUB_APP_WRITER_GRANT_JSON: JSON.stringify(grant)};
const metadataUrl = "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/email";
const repoUrl = "https://api.github.com/installation/repositories?per_page=2";
const email = () => new Response(account, {headers: {"Metadata-Flavor": "Google"}});
afterEach(() => vi.unstubAllGlobals());

describe("staging runtime writer authentication", () => {
    it.each([{CLOUD_RUN_JOB: "pbos-mb03-playbook-codex"}, {PBOS_MISSION_EXECUTION_APPROVED: "true"},
        {PBOS_EXPECTED_RUNTIME_SERVICE_ACCOUNT: "other"}, {PBOS_RECOVERY_APPROVAL_JSON: "{}"},
        {CLOUD_RUN_TASK_ATTEMPT: "1"}, {CLOUD_RUN_TASK_COUNT: "2"}, {CLOUD_RUN_TASK_INDEX: "1"},
        {PBOS_PLAYBOOK_SOURCE_SHA: "other"}, {CLOUD_RUN_EXECUTION: "other"}])(
        "rejects unsafe bindings before making requests", async override => {
            const http = vi.fn();
            vi.stubGlobal("fetch", http);
            await expect(verifyRecoveryWriterGrant({...env, ...override})).rejects.toThrow();
            expect(http).not.toHaveBeenCalled();
        });

    it("requires the service account reported by Cloud Run", async () => {
        const http = vi.fn().mockResolvedValue(new Response("other", {headers: {"Metadata-Flavor": "Google"}}));
        vi.stubGlobal("fetch", http);
        await expect(verifyRecoveryWriterGrant(env)).rejects.toThrow();
        expect(http).toHaveBeenCalledTimes(1);
        expect(http.mock.calls[0][0]).toBe(metadataUrl);
    });

    it.each(["", "invalid", JSON.stringify({...grant, expires_at: new Date(Date.now() + 60000).toISOString()}),
        JSON.stringify({...grant, permissions: {...grant.permissions, workflows: "write"}})])(
        "rejects missing, invalid, short-lived or overprivileged grants before GitHub", async raw => {
            const http = vi.fn().mockResolvedValue(email());
            vi.stubGlobal("fetch", http);
            await expect(verifyRecoveryWriterGrant({...env, PBOS_GITHUB_APP_WRITER_GRANT_JSON: raw}))
                .rejects.toThrow("RECOVERY_WRITER_GRANT");
            expect(http).toHaveBeenCalledTimes(1);
        });

    it.each([new Response(null, {status: 401}), Response.json({total_count: 2, repositories: [repo]}),
        new Response(grant.token)])("fails closed without returning raw provider text", async response => {
        const http = vi.fn().mockResolvedValueOnce(email()).mockResolvedValueOnce(response);
        vi.stubGlobal("fetch", http);
        await expect(verifyRecoveryWriterGrant(env)).rejects.toThrow(/^(GitHub App API GET 401|RECOVERY_WRITER_REPOSITORY|WRITER_PROBE_GITHUB_RESPONSE)$/);
        expect(http).toHaveBeenCalledTimes(2);
    });

    it("runs the reviewed manifest's CLI to completion with exactly two GETs and a sanitized receipt", () => {
        const manifest = JSON.parse(execFileSync("ruby", ["-ryaml","-rjson","-e",
            "puts JSON.generate(YAML.safe_load(File.read(ARGV[0])))",
            "infra/mb03/job.writer-readiness.review-only.yaml"], {encoding: "utf8"}));
        const spec = manifest.spec.template.spec;
        const task = spec.template.spec;
        expect(manifest.metadata.name).toBe(job);
        expect([spec.parallelism, spec.taskCount, task.maxRetries]).toEqual([1,1,0]);
        expect(task.volumes).toBeUndefined();
        expect(task.serviceAccountName).toBe(account);
        const [container] = task.containers;
        expect(container.command).toEqual(["/usr/local/bin/mb03-stage-secrets"]);
        expect(container.env.map((binding: {name: string}) => binding.name).sort()).toEqual([
            "PBOS_EXPECTED_RUNTIME_SERVICE_ACCOUNT", "PBOS_MISSION_EXECUTION_APPROVED", "PBOS_PLAYBOOK_SOURCE_SHA"]);
        const dir = mkdtempSync(join(tmpdir(), "mb03-writer-test-"));
        try {
            // Refuse all network I/O except these two in-memory fixture responses.
            const mock = join(dir, "offline.cjs");
            writeFileSync(mock, `let n=0;
                global.fetch=async(url,opts)=>{
                    if ((opts.method||"GET")!=="GET" || opts.redirect!=="error") throw Error("Unexpected method");
                    if (++n===1 && url===${JSON.stringify(metadataUrl)} && !opts.headers.Authorization)
                        return new Response(${JSON.stringify(account)},{headers:{"Metadata-Flavor":"Google"}});
                    if (n===2 && url===${JSON.stringify(repoUrl)} && opts.headers.Authorization==="Bearer offline-fixture-only")
                        return Response.json({total_count:1,repositories:[${JSON.stringify(repo)}]});
                    throw Error("Unexpected request");
                };
                if (process.argv[1]?.endsWith("/mb03-protected-playbook-codex.ts"))
                    process.on("exit",()=>{if(n!==2)process.exitCode=19;});`);
            const runtimeEnv = Object.fromEntries(container.env.map((v: {name: string; value: string}) => [v.name, v.value]));
            // Exercise the real entrypoint dispatch without requiring root or mounting secrets.
            writeFileSync(join(dir, "id"), "#!/bin/sh\n[ \"$1\" = -u ] && echo 0\n", {mode: 0o700});
            writeFileSync(join(dir, "gosu"), '#!/bin/sh\n[ "$1" = node ] || exit 21\nshift\nexec "$@"\n', {mode: 0o700});
            writeFileSync(join(dir, "install"), "#!/bin/sh\nexit 22\n", {mode: 0o700});
            const child = spawnSync("/bin/sh", ["containers/mb03-controller/stage-secrets.sh", ...container.args], {timeout: 20000, encoding: "utf8",
                env: {PATH: dir + ":" + process.env.PATH, ...env, ...runtimeEnv, NODE_OPTIONS: "--require=" + mock}});
            expect(child.status, child.stderr).toBe(0);
            expect(JSON.parse(child.stdout)).toEqual({status: "RECOVERY_WRITER_GRANT_VERIFIED", execution: env.CLOUD_RUN_EXECUTION,
                missionId: interruptedPlan.missionId, sourceSha: interruptedPlan.commit,
                repository: repo.full_name, missionExecutionAuthorized: false});
            expect(child.stderr).not.toContain(grant.token);
        } finally { rmSync(dir, {recursive: true, force: true}); }
    }, 30000);
});
