// Exact A1 ingress only. Authentication and capabilities stay in private pipes.
const {readFileSync} = require("node:fs");
const {createHash} = require("node:crypto");
const {oneShotMutations} = require("../master-builder/one-shot-fetch.cjs");
const route = "https://pbos-mb03-a1-state-211508256780.us-west1.run.app";
const ids = require("./a1-rehearsals.json");
const isA1Attempt = id => id === ids.ack || id === ids.full;
async function identityToken(http, signal) {
    const authUrl = new URL("http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity");
    authUrl.search = new URLSearchParams({audience:route}).toString();
    const response = await http(authUrl,{headers:{"Metadata-Flavor":"Google"},redirect:"error",signal});
    if (response.status!==200 || response.headers.get("metadata-flavor")!=="Google") throw Error("A1_MUTATION_IDENTITY");
    const identity = await response.text();
    if (identity.length>16384 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(identity)) throw Error("A1_MUTATION_IDENTITY");
    return identity;
}
async function sendMutation(command, http = oneShotMutations) {
    const {kind,expected,body,proof} = command;
    const forward = process.env.CLOUD_RUN_JOB==="pbos-mb03-playbook-codex" &&
        process.env.PBOS_REHEARSAL_STORAGE_ID===undefined && kind==="journal" && expected==="0" &&
        process.env.PBOS_MISSION_EXECUTION_APPROVED==="true" &&
        /^pbos-mb03-playbook-codex-[a-z0-9]+$/.test(proof?.execution);
    if (!proof || proof.execution !== process.env.CLOUD_RUN_EXECUTION ||
        (!forward && (process.env.CLOUD_RUN_JOB !== "pbos-mb03-playbook-rehearsal" ||
        !isA1Attempt(process.env.PBOS_REHEARSAL_STORAGE_ID))) ||
        !["state","journal"].includes(kind) || typeof body !== "string" ||
        !Number.isSafeInteger(proof.expires) || proof.expires<=Date.now()) throw Error("A1_MUTATION_SCOPE");
    const signal = AbortSignal.timeout(Math.min(20000, proof.expires-Date.now()));
    const identity = await identityToken(http, signal);
    signal.throwIfAborted();
    const wire = JSON.stringify(command);
    const result = await http(route+"/v1/mutation",{method:"POST",redirect:"error",signal,
        headers:{authorization:"Bearer "+identity,"content-type":"application/json","content-length":String(Buffer.byteLength(wire))},body:wire});
    if (result.status!==200) {
        const error = await result.json().catch(()=>null);
        throw Error(typeof error?.code==="string" && /^A1_[A-Z0-9_]{1,60}$/.test(error.code) ? error.code : "A1_MUTATION_UNCONFIRMED");
    }
    const receipt = await result.json();
    if (receipt.kind!==kind || receipt.expected!==expected || receipt.execution!==proof.execution ||
        receipt.digest!==createHash("sha256").update(body).digest("hex") || typeof receipt.generation!=="string" ||
        !/^[1-9][0-9]{0,19}$/.test(receipt.generation)) throw Error("A1_MUTATION_RECEIPT");
    return receipt.generation;
}
module.exports={sendMutation,isA1Attempt,identityToken,route};
if (require.main===module) {
    Promise.resolve().then(()=>sendMutation(JSON.parse(readFileSync(0,"utf8")))).then(
        generation=>process.stdout.write(generation),
        err=>{process.stderr.write(/^A1_[A-Z0-9_]{1,60}$/.test(err.message)?err.message:"A1_MUTATION_UNCONFIRMED");process.exitCode=1;});
}
