import { expect, it } from "vitest";
import { objectCredential, publisherPrincipal, writerPrincipal } from "./publisher-credential";
import { bucket, evidencePrefix } from "./publisher";

const digest = "a".repeat(64);
const tokenType = "urn:ietf:params:oauth:token-type:access_token";
function fixture({longParent = false, bad = false, wrongIdentity = false, missingExpiry = false} = {}) {
    const calls: string[] = [];
    const request: typeof fetch = async (input, init) => {
        const url = new URL(String(input));
        expect(init?.redirect).toBe("error");
        calls.push(url.hostname);
        if (url.hostname === "metadata.google.internal") {
            const headers = {"metadata-flavor":"Google"};
            if (url.pathname.endsWith("/project-id")) return new Response("pbos-genesis-staging",{headers});
            if (url.pathname.endsWith("/email")) return new Response(wrongIdentity ? writerPrincipal : publisherPrincipal,{headers});
            if (url.pathname.endsWith("/token"))
                return Response.json({access_token:"workload",token_type:"Bearer",expires_in:3600},{headers});
        }
        const payload = url.hostname === "sts.googleapis.com" ? Object.fromEntries(new URLSearchParams(String(init?.body))) : JSON.parse(String(init?.body));
        if (url.hostname === "iamcredentials.googleapis.com") {
            expect(init?.method).toBe("POST");
            expect(new Headers(init?.headers).get("authorization")).toBe("Bearer workload");
            expect(url.pathname).toBe("/v1/projects/-/serviceAccounts/"+writerPrincipal+":generateAccessToken");
            expect(payload.scope).toEqual(["https://www.googleapis.com/auth/devstorage.read_write"]);
            expect(Number(payload.lifetime.slice(0,-1))).toBeLessThanOrEqual(45);
            return Response.json({accessToken:"parent",expireTime:new Date(Date.now() + (longParent ? 3600000 : 20000)).toISOString()});
        }
        expect(url.href).toBe("https://sts.googleapis.com/v1/token");
        expect(init?.method).toBe("POST");
        expect(new Headers(init?.headers).has("authorization")).toBe(false);
        expect(new Headers(init?.headers).get("content-type")).toBe("application/x-www-form-urlencoded");
        expect(payload.subject_token).toBe("parent");
        expect(payload.grant_type).toBe("urn:ietf:params:oauth:grant-type:token-exchange");
        expect(payload.subject_token_type).toBe(tokenType);
        expect(payload.requested_token_type).toBe(tokenType);
        expect(JSON.parse(payload.options)).toEqual({accessBoundary:{accessBoundaryRules:[{
            availablePermissions:["inRole:projects/pbos-genesis-staging/roles/pbosMb03RehearsalObjectCreator"],
            availableResource:"//storage.googleapis.com/projects/_/buckets/"+bucket,
            availabilityCondition:{expression:"resource.name == 'projects/_/buckets/"+bucket+
                "/objects/"+evidencePrefix+"/"+digest+"'"}
        }]}});
        return Response.json({access_token:bad ? "parent" : "exact",issued_token_type:tokenType,
            token_type:"Bearer",...(missingExpiry ? {} : {expires_in:19})});
    };
    return {calls,request};
}
const live = async () => true;
const signal = () => AbortSignal.timeout(4000);
it("exchanges only for the actual digest and create role, returning a bounded child", async () => {
    const {calls,request} = fixture();
    const start = Date.now();
    const token = await objectCredential(digest,start+40000,signal(),live,request);
    expect(token.value).toBe("exact");
    expect(token.expires).toBeGreaterThan(start);
    expect(token.expires).toBeLessThanOrEqual(start+40000);
    expect(calls.filter(name=>name === "sts.googleapis.com")).toHaveLength(1);
});
it.each(["0".repeat(64), "a".repeat(63)+"/", digest+"-other", "A".repeat(64)])(
    "rejects a placeholder or substituted destination before authentication", async value => {
        const {calls,request} = fixture();
        await expect(objectCredential(value,Date.now()+40000,signal(),live,request)).rejects.toThrow("A1_OBJECT_DIGEST");
        expect(calls).toEqual([]);
});
it("withdrawal during source lookup stops token creation", async () => {
    const {calls,request} = fixture();
    await expect(objectCredential(digest,Date.now()+40000,signal(),async()=>false,request)).rejects.toThrow("WITHDRAWN");
    expect(calls).not.toContain("iamcredentials.googleapis.com");
});
it("withdrawal before exchange stops before downscoping", async () => {
    const {calls,request} = fixture();
    let checks=0;
    await expect(objectCredential(digest,Date.now()+40000,signal(),async()=>++checks === 1,request)).rejects.toThrow("WITHDRAWN");
    expect(calls).not.toContain("sts.googleapis.com");
});
it.each([
    [{wrongIdentity:true}, "A1_METADATA_IDENTITY"], [{longParent:true}, "A1_WRITER_CREDENTIAL"],
    [{bad:true}, "A1_DOWNSCOPED_CREDENTIAL"], [{missingExpiry:true}, "A1_DOWNSCOPED_CREDENTIAL"]
] as const)("fails closed for malformed or unsafe provider response %o", async (config,message) => {
    await expect(objectCredential(digest,Date.now()+40000,signal(),live,fixture(config).request)).rejects.toThrow(message);
});
