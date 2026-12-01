import { afterEach, describe, expect, it, vi } from "vitest";
import { verifyWorkerImageBoot } from "../mb03-protected-playbook-codex";

const account = "pbos-mb03-playbook-codex@pbos-genesis-staging.iam.gserviceaccount.com";
const resource = "projects/211508256780/secrets/mb03-vercel-sandbox-token/versions/1";
const job = "pbos-mb03-playbook-readiness";
const image = "vcr.vercel.com/pbos-genesis/the-playbook/pbos-mb03-playbook-worker@sha256:16f0f932bf78ae440ba00f5e1541bfa056740fe6b7013886e1bc1131f5572e95";
const env = { CLOUD_RUN_JOB: job, CLOUD_RUN_EXECUTION: job + "-fixture", CLOUD_RUN_TASK_INDEX: "0",
    CLOUD_RUN_TASK_COUNT: "1", CLOUD_RUN_TASK_ATTEMPT: "0", PBOS_MISSION_EXECUTION_APPROVED: "false",
    PBOS_EXPECTED_RUNTIME_SERVICE_ACCOUNT: account, PBOS_PLAYBOOK_IMAGE: image,
    PBOS_VERCEL_SANDBOX_TEAM_ID: "team_uEIqx3HHy04a9D2ePf3NwRdl",
    PBOS_VERCEL_SANDBOX_PROJECT_ID: "prj_1zGe3VEqWFxaBgxRfKYPI9hafyg9" };

afterEach(() => vi.unstubAllGlobals());

describe("boot-only staging identity and secret boundary", () => {
    it.each([{ CLOUD_RUN_JOB: "pbos-mb03-playbook-codex" }, { PBOS_MISSION_EXECUTION_APPROVED: "true" },
        { CLOUD_RUN_TASK_ATTEMPT: "1" }, { CLOUD_RUN_TASK_COUNT: "2" }, { CLOUD_RUN_TASK_INDEX: "1" },
        { PBOS_VERCEL_SANDBOX_PROJECT_ID: "prj_other" }, { PBOS_VERCEL_SANDBOX_TEAM_ID: "team_other" },
        { PBOS_PLAYBOOK_IMAGE: image + "0" }, { PBOS_VERCEL_SANDBOX_TOKEN: "ambient" },
        { PBOS_RECOVERY_APPROVAL_JSON: "{}" }])("rejects a mismatched binding before network access", async override => {
            const http = vi.fn();
            vi.stubGlobal("fetch", http);
            await expect(verifyWorkerImageBoot({ ...env, ...override })).rejects.toThrow();
            expect(http).not.toHaveBeenCalled();
        });

    it("rejects the wrong live runtime identity before secret access", async () => {
        const http = vi.fn().mockResolvedValue(new Response("wrong", { headers: { "Metadata-Flavor": "Google" } }));
        vi.stubGlobal("fetch", http);
        await expect(verifyWorkerImageBoot(env)).rejects.toThrow(/IDENTITY/);
        expect(http).toHaveBeenCalledOnce();
    });

    it.each(["wrong version", "wrong payload", "provider denied"])("reads precisely version 1 and handles %s", async failure => {
        const headers = { "Metadata-Flavor": "Google" };
        const http = vi.fn<typeof fetch>()
            .mockResolvedValueOnce(new Response(account, { headers }))
            .mockResolvedValueOnce(Response.json({ access_token: "fixture-google", expires_in: 600 }, { headers }))
            .mockResolvedValueOnce(Response.json({ name: failure === "wrong version" ? resource + "0" : resource,
                payload: { data: failure === "wrong payload" ? "invalid!" : Buffer.from("fixture-vercel").toString("base64") } }))
            .mockResolvedValueOnce(Response.json({ error: { code: "forbidden" } }, { status: 403, headers: { "x-request-id": "fixture-id" } }));
        vi.stubGlobal("fetch", http);
        const reason = failure === "wrong version" ? /BOOT_PROBE_SECRET_VERSION/ :
            failure === "wrong payload" ? /BOOT_PROBE_SECRET_FORMAT/ : /HTTP 403.*forbidden.*fixture-id/;
        await expect(verifyWorkerImageBoot(env)).rejects.toThrow(reason);
        expect(http.mock.calls[2]).toEqual([`https://secretmanager.googleapis.com/v1/${resource}:access`,
            expect.objectContaining({ redirect: "error", headers: { authorization: "Bearer fixture-google" } })]);
        expect(http).toHaveBeenCalledTimes(failure === "provider denied" ? 4 : 3);
        if (failure === "provider denied") {
            const [url, init] = http.mock.calls[3];
            expect(new URL(String(url)).pathname).toBe("/v3/sandboxes");
            expect(JSON.parse(String(init?.body))).toMatchObject({ image, persistent: false, ports: [], networkPolicy: { mode: "deny-all" } });
            expect(String(init?.body)).not.toContain("fixture-");
        }
    });
});
