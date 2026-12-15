// Render only. Never connect to a database or issue a credential.
// Derive one forward-only transaction from the three reviewed sources. The
// disposable cluster fixtures continue to consume the unmodified originals.
const {readFileSync} = require("node:fs");
const {createHash} = require("node:crypto");
const {join} = require("node:path");
const assert = require("node:assert/strict");
const candidate = require("../../../infra/mb03/mission-001-forward-candidate.json");
const previous = require("../../../infra/mb03/mission-001-continuation-review.json");
const read = name => readFileSync(join(__dirname,name),"utf8");
const sources = [
    ["reservation.sql","ff4e1121c739de52f3d3c42f6411bbc027cb066f"],
    ["mutations.sql","0bc6d31f826f2c5a75be057b7af6fc5f31575b63"],
    ["retrospective.sql","abc214fc36da8e304a48361517a738b2745be560"]
];
const old = "1de355a4-a25a-44bd-8086-ba546b5613b0";
const denied = [old,"6ce074d6-b49d-4d25-bcfb-ce13864556bf",previous.decision.predecessorNonce,candidate.spentNonce];
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
assert.equal(new Set(denied).size,4);
assert(denied.every(id=>uuid.test(id)));
const roles = {
    issuer:["issuer_available"],
    launcher:["host_current","reserve","begin_launch","attach_operation"],
    observer:["host_current","observer_ready","observation_target","bind_execution"],
    controller:["binding_status","enter_once","entry_current","runtime_credentials","worker_current","submit_bytes","delivery","forward_fence"],
    publisher:["publisher_context","publisher_ready","claim_bytes","begin_upload","archive_response","complete_bytes"],
    state:["reserve_mutation","advance_mutation","retain_mutation_response"],
    reader:["review_evidence","review_mutation_responses","review_admission"],
    emergency:["revoke_attempt"]
};
const role = name => name==="state" ? "pbos_mb03_a1_state" : "mb03_a1_"+name;
const values = Object.entries(roles).map(([actor,names])=>
    "('"+role(actor)+"',ARRAY["+names.map(n=>"'"+n+"'").join(",")+"]::text[])").join(",\n");
function body() {
    let sql = sources.map(([name,id])=>{
        const data=read(name);
        const hash=createHash("sha1").update("blob "+Buffer.byteLength(data)+"\0").update(data).digest("hex");
        assert.equal(hash,id,"Unreviewed SQL input "+name);
        assert.equal(data.match(/^(BEGIN|COMMIT);$/gm)?.length,2);
        return data.replace(/^(BEGIN|COMMIT);$/gm,"");
    }).join("\n");
    const valid = field => field+"::text ~ '"+uuid.source+"' AND "+field+" NOT IN ("+denied.map(id=>"'"+id+"'::uuid").join(",")+")";
    sql = sql.replace("kind IN ('state','journal')","kind = 'journal'")
        .replaceAll("pbos-mb03-playbook-rehearsal","pbos-mb03-playbook-codex")
        .replaceAll("mb03-rehearsal-writer-grant","mb03-staging-writer-grant")
        .replaceAll("mb03-rehearsal-vercel-token","mb03-vercel-sandbox-token")
        .replace(/:rehearsal:'\s*\|\|\s*(?:p_attempt|a\.attempt)::text/g,"'")
        .replaceAll("CHECK (attempt = '"+old+"')",()=>"CHECK ("+valid("attempt")+")")
        .replaceAll("CHECK (attempt='"+old+"')",()=>"CHECK ("+valid("attempt")+")")
        .replace("p_attempt='"+old+"'::uuid",()=>valid("p_attempt"))
        .replace("p_attempt IS DISTINCT FROM '"+old+"'::uuid",()=>"p_attempt IS NULL OR NOT ("+valid("p_attempt")+")")
        .replace("a.attempt='"+old+"'::uuid","a.attempt IS NOT NULL")
        .replace("WHERE attempt=p_attempt AND withdrawn","WHERE withdrawn")
        .replace("WHERE attempt=p_attempt)\n      AND NOT EXISTS (SELECT FROM pbos_runner.mission_approval_nonce",")\n      AND NOT EXISTS (SELECT FROM pbos_runner.mission_approval_nonce");
    assert(!sql.includes("rehearsal") && sql.split(old).length===5);
    assert(sql.includes("kind = 'journal'") && !sql.includes("kind IN ('state','journal')"));
    return sql;
}
function render() {
    const names = ["owner","fence",...Object.keys(roles)].map(role);
    const parts=read("forward-fence.sql").split("-- Fence function");
    assert.equal(parts.length,2);
    return [read("forward-preflight.sql"),
        ...names.map(r=>"CREATE ROLE "+r+" NOLOGIN NOINHERIT NOCREATEDB NOCREATEROLE;"),
        "GRANT mb03_a1_owner TO CURRENT_USER WITH SET TRUE, INHERIT FALSE;",
        "GRANT CREATE ON DATABASE mb03_rehearsal_clean TO mb03_a1_owner;",
        "GRANT USAGE ON SCHEMA pbos_runner TO mb03_a1_owner;",
        "GRANT SELECT(nonce,mission_id,repository,approval_expires_at,consumed_at) ON pbos_runner.mission_approval_nonce TO mb03_a1_owner;",
        "GRANT SELECT(resource,owner_id,fencing_token,expires_at) ON pbos_runner.execution_lease TO mb03_a1_owner;",
        "SET LOCAL ROLE mb03_a1_owner;",body(),parts[0],
        "GRANT USAGE,CREATE ON SCHEMA mb03_a1 TO mb03_a1_fence;",
        "GRANT SELECT ON mb03_a1.admission TO mb03_a1_fence;",
        "GRANT UPDATE(local_owner,local_token) ON mb03_a1.admission TO mb03_a1_fence;",
        "RESET ROLE;",
        "GRANT mb03_a1_fence TO CURRENT_USER WITH SET TRUE, INHERIT FALSE;",
        "GRANT USAGE ON SCHEMA pbos_runner TO mb03_a1_fence;",
        "GRANT SELECT(resource,owner_id,fencing_token,expires_at),INSERT(resource,owner_id,fencing_token,expires_at,updated_at),UPDATE(owner_id,fencing_token,expires_at,updated_at) ON pbos_runner.execution_lease TO mb03_a1_fence;",
        "GRANT SELECT(nonce),INSERT(nonce,mission_id,repository,approval_expires_at) ON pbos_runner.mission_approval_nonce TO mb03_a1_fence;",
        "GRANT EXECUTE ON FUNCTION pbos_runner.acquire_execution_lease,pbos_runner.renew_execution_lease,pbos_runner.release_execution_lease,pbos_runner.consume_mission_approval_nonce TO mb03_a1_fence;",
        "SET LOCAL ROLE mb03_a1_fence;",parts[1],
        "GRANT EXECUTE ON FUNCTION mb03_a1.forward_fence TO mb03_a1_controller;",
        "RESET ROLE;",
        "REVOKE CREATE ON DATABASE mb03_rehearsal_clean FROM mb03_a1_owner;",
        ...Object.keys(roles).map(k=>"GRANT CONNECT ON DATABASE mb03_rehearsal_clean TO "+role(k)+";"),
        "SET LOCAL ROLE mb03_a1_owner;",
        ...Object.entries(roles).map(([k,f])=>"GRANT USAGE ON SCHEMA mb03_a1 TO "+role(k)+";\nGRANT EXECUTE ON FUNCTION "+f.filter(n=>n!=="forward_fence").map(n=>"mb03_a1."+n).join(",")+" TO "+role(k)+";"),
        "GRANT INSERT(attempt,manifest,package_sha,policy_sha,release_digest,job_generation,valid_from,expires,writer_ref,sandbox_ref) ON mb03_a1.admission TO mb03_a1_issuer;",
        "REVOKE CREATE ON SCHEMA mb03_a1 FROM mb03_a1_fence;",
        "RESET ROLE;",
        ...["mb03_a1_owner","mb03_a1_fence"].map(r=>"REVOKE "+r+" FROM CURRENT_USER;"),
        verify(),"COMMIT;"].join("\n");
}
function verify(){return read("forward-verify.sql").replace("/* role matrix */",values);}
module.exports = {render,verify,roles,role};
if(require.main===module) {
    assert(process.argv.length===2 || process.argv.length===3 && process.argv[2]==="--verify");
    process.stdout.write(process.argv.length===2?render():verify());
}
