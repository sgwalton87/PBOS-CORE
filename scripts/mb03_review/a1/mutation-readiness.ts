import {boundedJson,timeLeft} from "./google-identity";
const client = require("../../../pbos/genesis-state/a1-mutation-client.cjs") as {
    route:string; identityToken(http:typeof fetch,signal:AbortSignal):Promise<string>
};

/** Authenticates to the fixed private service. The receipt covers deployment
 * identity and DB shape only. This GET cannot reserve or mutate an object. */
export async function checkMutationRelay(manifest:string,deadline:number,http:typeof fetch=fetch) {
    const signal=AbortSignal.timeout(timeLeft(deadline,5000));
    const identity=await client.identityToken(http,signal);
    const response=await http(client.route+"/v1/ready",{redirect:"error",signal,
        headers:{authorization:"Bearer "+identity,"cache-control":"no-cache"}});
    if (response.status!==200) throw Error("A1_STATE_RELAY_UNAVAILABLE");
    const data=await boundedJson(response,2048) as Record<string,unknown>;
    if (!data || data.manifest!==manifest || data.status!=="STATE_RELAY_READY" ||
        typeof data.revision!=="string" || !/^pbos-mb03-a1-state-[a-z0-9-]+$/.test(data.revision))
        throw Error("A1_STATE_RELAY_UNCONFIRMED");
    return data.revision;
}
