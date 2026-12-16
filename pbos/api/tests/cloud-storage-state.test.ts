import { afterEach, expect, it, vi } from "vitest";
import { emptyIntegrationState, emptyTenant, signConnectorRequest } from "../../integration";
import { PLAYBOOK_CONNECTOR_MANIFEST } from "../../reference-systems/playbook";
import { CloudStorageState } from "../cloud-storage-state";
import { cloudRunRuntimeConfig, createCloudRunIntegrationService } from "../cloud-run-runtime";

const uri = "gs://test-state/integration.json";
const organizationId = "PLAYBOOK-ORG-001";
const initial = { ...emptyIntegrationState(), tenants: [{ ...emptyTenant(organizationId), replayNonces: [] }] };
const generation = "9307199254740993123";
const token = () => Response.json({ access_token: "fixture" }, { headers: { "Metadata-Flavor": "Google" } });
const media = () => Response.json(initial, { headers: { "x-goog-generation": generation } });
afterEach(() => vi.unstubAllGlobals());

it("accepts one writer and rejects the stale generation without overwriting or retrying", async () => {
    const http = vi.fn<typeof fetch>().mockResolvedValueOnce(token()).mockResolvedValueOnce(media())
        .mockResolvedValueOnce(token()).mockResolvedValueOnce(media())
        .mockResolvedValueOnce(Response.json({})).mockResolvedValueOnce(new Response(null, {status:412}));
    const storage = new CloudStorageState(uri, organizationId, http);
    const first = await storage.open();
    const second = await storage.open();
    for (const tx of [first, second]) tx.repository.consumeReplayNonce({ organizationId,
        connectorId: "test", nonce: "nonce", expiresAt: new Date(Date.now()+60000) });
    await first.commit();
    await expect(second.commit()).rejects.toThrow("Conditional");
    expect(http).toHaveBeenCalledTimes(6);
    for (const [url, init] of http.mock.calls.slice(4)) {
        expect(String(url)).toContain("ifGenerationMatch="+generation);
        expect(init).toMatchObject({ method:"POST", redirect:"error" });
    }
});

it.each(["missing","no generation","wrong tenant","incomplete"])("never resets %s state", async issue => {
    const result = issue === "missing" ? new Response(null, { status:404 }) :
        Response.json(issue === "incomplete" ? { ...initial, tenants:[{organizationId}] } : initial,
            { headers: issue === "no generation" ? {} : { "x-goog-generation": generation } });
    const http = vi.fn<typeof fetch>().mockResolvedValueOnce(token()).mockResolvedValueOnce(result);
    await expect(new CloudStorageState(uri, issue === "wrong tenant" ? "other" : organizationId, http).open()).rejects.toThrow();
    expect(http).toHaveBeenCalledTimes(2);
});

it("reports 503 instead of signed success when persistence fails, then rejects a replay after restart", async () => {
    const local = fetch;
    const secret = Buffer.alloc(32, 7);
    const connectorId = PLAYBOOK_CONNECTOR_MANIFEST.connectorId;
    const keyId = "fixture-key";
    const config = cloudRunRuntimeConfig({PBOS_ORGANIZATION_ID:organizationId, PBOS_INTEGRATION_STATE_PATH:uri,
        PBOS_CONNECTOR_TRUST_BUNDLE:JSON.stringify({credentials:[{credentialId:"test", connectorId,organizationId,keyId,
            secretBase64:secret.toString("base64"), scopes:["REGISTER_SYSTEM"],status:"ACTIVE",issuedBy:"test",approvalId:"test",
            issuedAt:"2020-01-01",expiresAt:"2099-01-01"}]})});
    let saved = JSON.stringify(initial);
    let fail = true;
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
        if (url.startsWith("http://metadata.google.internal/")) return token();
        if (init.method !== "POST") return new Response(saved,{ headers: { "x-goog-generation":generation } });
        if (fail) return new Response("sensitive provider failure", {status:412});
        saved = String(init.body);
        return Response.json({});
    });
    const body = Buffer.from(JSON.stringify({apiVersion:"v1",operation:"REGISTER_SYSTEM",correlationId:"system",
        idempotencyKey:"system",payload:PLAYBOOK_CONNECTOR_MANIFEST}));
    const headers = signConnectorRequest({method:"POST",path:"/pbos/v1",body,organizationId,connectorId,keyId,
        timestamp:new Date().toISOString(),nonce:"fixture-unique-nonce-0001",secret});
    for (const expected of [503,200,401]) {
        const service = createCloudRunIntegrationService(config);
        const address = await service.start();
        try {
            const response = await local(address.endpoint,{method:"POST",body,headers:{"content-type":"application/json",...headers}});
            expect(response.status).toBe(expected);
            expect(await response.text()).not.toContain("sensitive provider failure");
            fail = false;
        } finally { await service.stop(); }
    }
    expect(JSON.parse(saved).tenants[0].connectors).toHaveLength(1);
});
