import { expect, it } from "vitest";
import { resolveRuntimeCredentials } from "../a1-credentials";

it("binds the two actually read A1 version names to the drill proof without hashing secret bytes", async () => {
    const writer = "projects/pbos-genesis-staging/secrets/mb03-rehearsal-writer-grant/versions/11";
    const sandbox = "projects/pbos-genesis-staging/secrets/mb03-rehearsal-vercel-token/versions/12";
    const names: string[] = [];
    const request: typeof fetch = async (url, init) => {
        const name = String(url).slice("https://secretmanager.googleapis.com/v1/".length, -":access".length);
        names.push(name);
        expect(init?.method).toBe("GET");
        const [value, dataCrc32c] = name === writer ? ["{}", "695980202"] : ["test-sandbox", "1702603627"];
        return Response.json({name, payload: {data: Buffer.from(value).toString("base64"), dataCrc32c}});
    };
    const result = await resolveRuntimeCredentials({
        current: async () => true, credentialRefs: async () => ({writer, sandbox})
    }, Date.now() + 5000, async () => "fixture", request);
    expect(names).toEqual([writer, sandbox]);
    // Same fixture digest as the independent Python reader.
    expect(result.credentialRefsSha256).toBe("4a3b4f0e9da0c36b646d24ffff63a0aee914283100872745f41c07f62904b7ad");
});
