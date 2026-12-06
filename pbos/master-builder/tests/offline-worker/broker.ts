// Test-only ingress for the networkless guest. The worker reaches the real broker handler.
// Substitute the Vercel header injection and upstream transport at their respective boundaries.
import { createServer } from "node:http";
import { appendFileSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import assert from "node:assert/strict";
import { CodexModelLeaseBroker } from "../../codex-model-lease-broker";
import { isPlaybookRehearsalScope } from "../../playbook-remote-mission";
import { HttpsModelLeaseIssuer } from "../../remote-model-credential";
import { createStagingModelBrokerHandler } from "../../../tools/mb03-staging-model-broker-http";

async function main() {
    const binding = JSON.parse(process.argv[2]);
    const modelOrigin = "https://model.fixture.invalid";
    const adminOrigin = "https://admin.fixture.invalid";
    const admin = "synthetic-ci-admin".repeat(2);
    const broker = new CodexModelLeaseBroker({
        adminCredential: admin, openAiCredential: "synthetic-ci-upstream", modelOrigin, model: "gpt-4.1-mini",
    }, async (url, init) => {
        assert.equal(String(url), "https://api.openai.com/v1/responses");
        return fetch("http://127.0.0.1:18883/v1/responses", {
            method: "POST", body: init?.body, signal: init?.signal, redirect: "error",
            headers: { "content-type": "application/json" },
        });
    });
    const baseIssuer = new HttpsModelLeaseIssuer(adminOrigin, modelOrigin, async () => admin,
        async (url, init) => broker.administer(new Request(url, init)));
    const mode = process.argv[3];
    assert(mode === "full" || mode === "ack-drill");
    const issuer = isPlaybookRehearsalScope(binding.mission) ? baseIssuer.forRehearsal(mode) : baseIssuer;
    const signal = AbortSignal.timeout(10_000);
    const lease = await issuer.issue(binding, signal);
    const handle = createStagingModelBrokerHandler(broker, adminOrigin, modelOrigin, evidence => {
        appendFileSync("/root/mb03-streams.jsonl", JSON.stringify(evidence) + "\n");
    });
    const server = createServer((req, res) => {
        if (req.method !== "POST" || req.url !== "/v1/responses") {
            res.writeHead(403).end();
            return;
        }
        req.headers.host = new URL(modelOrigin).host;
        req.headers.authorization = "Bearer " + lease.token;
        void handle(req, res);
    });
    server.listen(18884, "127.0.0.1");
    await once(server, "listening");
    process.once("SIGTERM", async () => {
        await issuer.revoke(binding, AbortSignal.timeout(5000));
        writeFileSync("/root/mb03-broker-retired", "revoked");
        server.close();
    });
    writeFileSync("/root/mb03-broker-ready", String(process.pid));
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
