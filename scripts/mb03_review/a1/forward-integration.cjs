// Exercise the actual role matrix and controller against a private local socket.
// The existing mission DB is a test double. No external RPC or credential.
const assert=require("node:assert/strict");
const {randomUUID}=require("node:crypto");
const {Client}=require("./fixture/node_modules/pg");
const {enterMission001}=require("../../../pbos/production-runtime/mission001-a1.ts");
const {verifyForwardDb}=require("../../../pbos/production-runtime/mission001-forward-db.ts");
const {forwardResource}=require("../../../pbos/production-runtime/mission001-forward-fence.ts");
const {verifyIssuerRole}=require("./issuer.ts");
const {role}=require("./forward-install.cjs");
const connections=[];
async function as(actor){
    const c=new Client({user:"fixture_admin",host:process.env.PGHOST,options:process.env.PGOPTIONS});
    connections.push(c);
    await c.connect();
    await c.query("SET SESSION AUTHORIZATION "+role(actor));
    return c;
}
async function scalar(db,query,...params){
    const {rows}=await db.query("SELECT mb03_a1."+query+" AS v",params);
    assert.equal(rows.length,1);
    return rows[0].v;
}
async function main(){
    assert.match(process.env.PGHOST,/^\/tmp\/mb03-a1\.[A-Za-z0-9]+$/);
    assert.equal(process.env.PGDATABASE,"mb03_rehearsal_clean");
    const issuer=await as("issuer"),launcher=await as("launcher"),observer=await as("observer");
    const publisher=await as("publisher"),controller=await as("controller"),emergency=await as("emergency");
    await verifyForwardDb(controller);
    await verifyIssuerRole(issuer);
    await assert.rejects(controller.query("SELECT * FROM mb03_a1.admission"),{code:"42501"});
    await assert.rejects(controller.query("SELECT * FROM pbos_runner.execution_lease"),{code:"42501"});
    const nonce=randomUUID(),manifest="a".repeat(64),pkg="b".repeat(64),image="sha256:"+"c".repeat(64);
    const expiresAt=new Date(Date.now()+120000).toISOString();
    const prefix="projects/pbos-genesis-staging/locations/us-west1/";
    const op=prefix+"operations/test",job="pbos-mb03-playbook-codex",execution=job+"-fixture";
    process.env.CLOUD_RUN_JOB=job;
    process.env.CLOUD_RUN_EXECUTION=execution;
    for(const spent of ["1de355a4-a25a-44bd-8086-ba546b5613b0","6ce074d6-b49d-4d25-bcfb-ce13864556bf",
        require("../../../infra/mb03/mission-001-continuation-review.json").decision.predecessorNonce,
        require("../../../infra/mb03/mission-001-forward-candidate.json").spentNonce])
        assert.equal(await scalar(issuer,"issuer_available($1)",spent),false);
    assert.equal(await scalar(issuer,"issuer_available($1)",nonce),true);
    const insert=id=>issuer.query(`INSERT INTO mb03_a1.admission(attempt,manifest,package_sha,policy_sha,
        release_digest,job_generation,valid_from,expires,writer_ref,sandbox_ref)
        VALUES($1,$2,$3,$4,$5,53,clock_timestamp(),$6,
        'projects/pbos-genesis-staging/secrets/mb03-staging-writer-grant/versions/1',
        'projects/pbos-genesis-staging/secrets/mb03-vercel-sandbox-token/versions/1')`,
        [id,manifest,pkg,"d".repeat(64),image,expiresAt]);
    await insert(nonce);
    await assert.rejects(insert(randomUUID()),{code:"23505"});
    assert.equal(await scalar(issuer,"issuer_available($1)",randomUUID()),false);
    const reserve=()=>scalar(launcher,"reserve($1,$2,$3,53)",nonce,manifest,image);
    assert.equal(await reserve(),null);
    assert.equal(await scalar(observer,"observer_ready($1)",manifest),true);
    assert.equal(await scalar(publisher,"publisher_ready($1)",manifest),true);
    const reservation=await reserve();
    assert.ok(reservation);
    assert.equal(await reserve(),null);
    assert.equal(await scalar(launcher,"begin_launch($1)",reservation),true);
    assert.equal(await scalar(launcher,"begin_launch($1)",reservation),false);
    assert.equal(await scalar(launcher,"attach_operation($1,$2)",reservation,op),true);
    const bind=j=>scalar(observer,"bind_execution($1,$2,$3,$4,$5,53,$6,clock_timestamp())",
        reservation,op,manifest,prefix+"jobs/"+j+"/executions/"+j+"-fixture",image,randomUUID());
    assert.equal(await bind("pbos-mb03-playbook-rehearsal"),false);
    await assert.rejects(scalar(observer,"bind_execution($1,$2,$3,$4,$5,53,$6,clock_timestamp())",
        reservation,op,manifest,prefix+"jobs/"+job+"/executions/"+job+"-gj87g",image,randomUUID()),{code:"23514"});
    assert.equal(await bind(job),true);
    const input={forwardDecision:"e".repeat(64),attempt:nonce,manifest,packageSha:pkg,execution,expiresAt};
    const gate=await enterMission001(controller,input);
    await assert.rejects(enterMission001(controller,input),/A1_(ENTRY_DENIED|BINDING_DENIED)/);
    let recorded=0,released=0;
    const admission=gate.guard({
        acquireFencedLease:async (resource,ownerId)=>({resource,ownerId,fencingToken:900n}),
        assertFencedLease:async ()=>true,renewFencedLease:async ()=>true,
        releaseFencedLease:async ()=>{released++},recordApprovalNonce:async ()=>++recorded===1
    });
    const lease=await admission.acquireFencedLease(forwardResource,randomUUID());
    assert.ok(lease);
    assert.equal(await admission.renewFencedLease(lease),true);
    assert.equal(await gate.workerCurrent(),false);
    const record=()=>admission.recordApprovalNonce(nonce,"MB03-MISSION-001","sgwalton87/playbook-platform",expiresAt);
    assert.equal(await record(),true);
    assert.equal(await record(),false);
    assert.equal(recorded,1);
    assert.equal(await gate.workerCurrent(),true);
    const proof=gate.mutationProof();
    assert.notEqual(proof.fence,"900");
    assert.equal(await scalar(emergency,"revoke_attempt($1)",nonce),true);
    assert.equal(await gate.workerCurrent(),false);
    await admission.releaseFencedLease(lease);
    assert.equal(released,1);
    const reader=await as("reader");
    const {rows:[row]}=await reader.query("SELECT * FROM mb03_a1.review_admission($1)",[manifest]);
    assert.equal(row.attempt,nonce);
    assert.equal(row.execution,execution);
    assert.equal(row.nonce_matches,true);
    assert.equal(row.lease_active,false);
    assert.ok(row.revoked_at);
    assert.equal(await reserve(),null);
    console.log("PASS isolated SQL + controller entry, history exclusions, paired fences, nonce, replay, revocation and release");
}
main().catch(e=>{ console.error(e);process.exitCode=1; }).finally(()=>Promise.all(connections.map(c=>c.end())));
