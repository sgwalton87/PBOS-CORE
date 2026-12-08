/** Read-only adapter for the existing protected rollout planner. */
import { strict as assert } from "node:assert";
import { observeForwardImagePublication } from "../production-runtime/forward-host-observation";

export async function verifyForwardImagePublicationCli(args: string[], env: NodeJS.ProcessEnv = process.env,
    request?: typeof fetch) {
    assert.ok(args.length === 4 && args[0] === "--source" && args[2] === "--run-id",
        "Expected --source SHA --run-id ID");
    const publication = await observeForwardImagePublication({
        expectedSourceCommit: args[1], imageBuildRunId: args[3], githubReadToken: env.GH_TOKEN ?? "",
        signal: AbortSignal.timeout(60_000), request
    });
    const {controllerManifest, ...evidence} = publication;
    return {...evidence, controllerManifestBase64: controllerManifest.toString("base64")};
}

if (require.main === module) verifyForwardImagePublicationCli(process.argv.slice(2))
    .then(result => console.log(JSON.stringify(result)))
    .catch(() => {
        console.error("Forward image publication verification failed; inspect the source and publication run.");
        process.exitCode = 1;
    });
