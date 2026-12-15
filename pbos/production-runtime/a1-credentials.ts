// The signed approval is read before admission. The writer and Sandbox grants
// can be resolved only after this Cloud Run execution enters the admission.
import { createHash } from "node:crypto";
import { boundedJson, timeLeft } from "./a1-response";

const root = "projects/pbos-genesis-staging/secrets/";
const numericProject = "projects/211508256780/";
const kind = {writer:"mb03-rehearsal-writer-grant",sandbox:"mb03-rehearsal-vercel-token"} as const;
const forwardKind={writer:"mb03-staging-writer-grant",sandbox:"mb03-vercel-sandbox-token"};
type Purpose = keyof typeof kind;
type Json = {name?:unknown,state?:unknown,payload?:{data?:unknown,dataCrc32c?:unknown}};
function validRef(ref: string, purpose: Purpose,forward=false) {
    const prefix = root + (forward?forwardKind:kind)[purpose] + "/versions/";
    return typeof ref === "string" && ref.startsWith(prefix) && /^[1-9][0-9]{0,18}$/.test(ref.slice(prefix.length));
}
async function readVersion(ref:string,bearer:string,deadline:number,payload:boolean,request:typeof fetch,forward=false) {
    if (!validRef(ref,"writer",forward) && !validRef(ref,"sandbox",forward)) throw Error("A1_CREDENTIAL_REF");
    return fetchVersion(ref,bearer,deadline,payload,request);
}
async function fetchVersion(ref:string,bearer:string,deadline:number,payload:boolean,request:typeof fetch) {
    const response = await request("https://secretmanager.googleapis.com/v1/"+ref+(payload?":access":"?fields=name,state"),{
        method:"GET",headers:{Authorization:"Bearer "+bearer},signal:AbortSignal.timeout(timeLeft(deadline)),redirect:"error"
    });
    if (response.status !== 200) {
        await response.body?.cancel();
        throw Error("A1_SECRET_HTTP_"+response.status);
    }
    const doc = await boundedJson(response,payload?97000:4096) as Json;
    const numeric = ref.replace("projects/pbos-genesis-staging/",numericProject);
    if (doc?.name !== ref && doc?.name !== numeric) throw Error("A1_SECRET_RESPONSE_SCOPE");
    timeLeft(deadline);
    return doc;
}
export async function verifyVersionMetadata(ref:string,bearer:string,deadline:number,request:typeof fetch=fetch, forward=false) {
    const record=await readVersion(ref,bearer,deadline,false,request,forward);
    if (record.state!=="ENABLED") throw Error("A1_SECRET_VERSION_DISABLED");
}
function crc32c(bytes:Uint8Array) {
    let crc=0xffffffff;
    for (const byte of bytes) {
        crc ^= byte;
        for (let i=0;i<8;i++) crc=(crc>>>1)^((crc&1)?0x82f63b78:0);
    }
    return ((crc^0xffffffff)>>>0).toString();
}
function decodeSecret(payload:Json["payload"]){
    if (typeof payload?.data!=="string" || !payload.data) throw Error("A1_SECRET_PAYLOAD");
    const bytes=Buffer.from(payload.data,"base64");
    try {
        if (bytes.length>65536 || bytes.toString("base64")!==payload.data || crc32c(bytes)!==payload.dataCrc32c)
            throw Error("A1_SECRET_INTEGRITY");
        return new TextDecoder("utf8",{fatal:true}).decode(bytes);
    } finally { bytes.fill(0); }
}

// A future numbered approval can be pinned before it exists. Only resolve the
// signed envelope at execution. This function cannot read either runtime grant.
export async function readForwardApproval(ref:string,accessToken:(signal:AbortSignal)=>Promise<string>,request:typeof fetch=fetch){
    const prefix=root+"mb03-mission-001-recovery-approval/versions/";
    if(typeof ref!=="string" || !ref.startsWith(prefix) || !/^[1-9][0-9]{0,18}$/.test(ref.slice(prefix.length)))
        throw Error("A1_FORWARD_APPROVAL_REF");
    const deadline=Date.now()+8000;
    const token=await accessToken(AbortSignal.timeout(timeLeft(deadline)));
    return decodeSecret((await fetchVersion(ref,token,deadline,true,request)).payload);
}
export async function resolveRuntimeCredentials(
    entry:{current():Promise<boolean>;credentialRefs():Promise<{writer:string;sandbox:string}>},
    deadline:number,accessToken:(signal:AbortSignal)=>Promise<string>,request:typeof fetch=fetch, forward=false
) {
    const refs = {...await entry.credentialRefs()};
    if (!validRef(refs.writer,"writer",forward) || !validRef(refs.sandbox,"sandbox",forward)) throw Error("A1_CREDENTIAL_REFS");
    const active = async () => {
        if (!await entry.current()) throw Error("A1_CREDENTIAL_ENTRY");
        timeLeft(deadline);
    };
    await active();
    const bearer=await accessToken(AbortSignal.timeout(timeLeft(deadline)));
    async function secret(purpose:Purpose) {
        await active();
        const payload=(await readVersion(refs[purpose],bearer,deadline,true,request,forward)).payload;
        return decodeSecret(payload);
    }
    const writerGrant=await secret("writer"), sandbox=await secret("sandbox");
    await active();
    if (!/^[!-~]{1,8192}$/.test(sandbox) || !writerGrant.trim().startsWith("{")) throw Error("A1_CREDENTIAL_FORMAT");
    // The publisher independently verifies the writer's installation, permissions,
    // expiry, repository and write result before accepting publication.
    // Bind the two ordered resource names used above, never their secret payloads.
    const credentialRefsSha256 = createHash("sha256").update(JSON.stringify([refs.writer,refs.sandbox])).digest("hex");
    return {writerGrant,sandbox,credentialRefsSha256};
}
