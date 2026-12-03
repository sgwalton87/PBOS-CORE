import { readFileSync } from "node:fs";
import { probeWorkerEdit } from "../master-builder/vercel-remote-provider";

async function main() {
    const token = process.env.MB03_REHEARSAL_VERCEL_TOKEN;
    if (!token || process.env.GITHUB_RUN_ATTEMPT !== "1" || process.env.GITHUB_REF !== "refs/heads/main" ||
        process.env.GITHUB_EVENT_NAME !== "workflow_dispatch" || process.env.GITHUB_ACTOR_ID !== "294628948") {
        throw new Error("Protected first-attempt dispatch and disposable Vercel credential required");
    }
    const before = readFileSync("pbos/production-runtime/tests/fixtures/mission-001-reviewed-input.md", "utf8");
    const fixture = readFileSync("pbos/master-builder/tests/fixture-codex-tool-turn.py", "utf8");
    const receipt = await probeWorkerEdit(token, before, fixture, AbortSignal.timeout(200_000));
    console.log(JSON.stringify({ gate: "worker-edit", run: process.env.GITHUB_RUN_ID, core: process.env.GITHUB_SHA, ...receipt }));
}
main().catch(error => {
    const token = process.env.MB03_REHEARSAL_VERCEL_TOKEN;
    const message = error instanceof Error ? error.message : "Worker edit probe failed";
    console.error((token ? message.replaceAll(token, "[redacted]") : message).slice(0, 900));
    process.exitCode = 1;
});
