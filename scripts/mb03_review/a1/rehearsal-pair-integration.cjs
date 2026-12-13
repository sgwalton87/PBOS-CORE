// Local disposable socket only. No provider, HTTP, signing or mission dispatch.
const assert=require("node:assert/strict");
const {randomUUID}=require("node:crypto");
const {Client}=require("./fixture/node_modules/pg");
const ids=require("../../../pbos/genesis-state/a1-rehearsals.json");
const {rehearsalSql}=require("../../../pbos/production-runtime/a1-rehearsals.ts");
const {enterMission001}=require("../../../pbos/production-runtime/mission001-a1.ts");
const {expectedForwardClaim}=require("../../../pbos/production-runtime/mission-forward-claim.ts");
const {verifyIssuerRole}=require("./issuer.ts");
const clients=[];
async function actor(name) {
    const db=new Client({user:"fixture_admin",host:process.env.PGHOST,options:process.env.PGOPTIONS});
    clients.push(db);
    await db.connect();
    const role=name==="controller"?"pbos_mb03_rehearsal_executor":"mb03_a1_rehearsal_"+name;
    await db.query("SET SESSION AUTHORIZATION "+role);
    await assert.rejects(db.query("SELECT * FROM mb03_a1.admission"),{code:"42501"});
    return {query:(sql,args)=>db.query(rehearsalSql(sql),args)};
}
async function scalar(db,sql,...values){
    const {rows}=await db.query("SELECT mb03_a1."+sql+" AS v",values);
    assert.equal(rows.length,1);
    return rows[0].v;
}
async function main(){
    assert.match(process.env.PGHOST,/^\/tmp\/mb03-a1\.[A-Za-z0-9]+$/);
    assert.equal(process.env.PGDATABASE,"mb03_rehearsal_clean");
    const issuer=await actor("issuer"),launcher=await actor("launcher"),observer=await actor("observer");
    const publisher=await actor("publisher"),controller=await actor("controller");
    await verifyIssuerRole(issuer,false);
    assert.equal(await scalar(issuer,"issuer_available($1)",randomUUID()),false);
    for(const [i,id] of [ids.ack,ids.full].entries()){
        assert.throws(()=>expectedForwardClaim(id));
        const manifest=String(i+1).repeat(64),pkg=String(i+3).repeat(64),image="sha256:"+"a".repeat(64);
        const expiresAt=new Date(Date.now()+120000).toISOString();
        const prefix="projects/pbos-genesis-staging/locations/us-west1/";
        const op=prefix+"operations/fixture"+i,job="pbos-mb03-playbook-rehearsal",execution=job+"-fixture"+i;
        process.env.CLOUD_RUN_JOB=job;
        process.env.CLOUD_RUN_EXECUTION=execution;
        process.env.PBOS_REHEARSAL_STORAGE_ID=id;
        const refs=["writer-grant","vercel-token"].map(k=>"projects/pbos-genesis-staging/secrets/mb03-rehearsal-"+k+"/versions/"+(i+1));
        const insert=(nonce,hash)=>issuer.query(`INSERT INTO mb03_a1.admission(attempt,manifest,package_sha,policy_sha,
            release_digest,job_generation,valid_from,expires,writer_ref,sandbox_ref)
            VALUES($1,$2,$3,$4,$5,27,clock_timestamp(),$6,$7,$8)`,[nonce,hash,pkg,"c".repeat(64),image,expiresAt,...refs]);
        assert.equal(await scalar(issuer,"issuer_available($1)",id),true);
        await assert.rejects(insert(randomUUID(),manifest),{code:"23514"});
        if(i)await assert.rejects(insert(id,"1".repeat(64)),{code:"23505"});
        await insert(id,manifest);
        await assert.rejects(insert(id,manifest),{code:"23505"});
        assert.equal(await scalar(observer,"observer_ready($1)",manifest),true);
        assert.equal(await scalar(publisher,"publisher_ready($1)",manifest),true);
        const reserve=()=>scalar(launcher,"reserve($1,$2,$3,27)",id,manifest,image);
        const reservation=await reserve();
        assert.ok(reservation);
        assert.equal(await reserve(),null);
        assert.equal(await scalar(launcher,"begin_launch($1)",reservation),true);
        assert.equal(await scalar(launcher,"attach_operation($1,$2)",reservation,op),true);
        assert.equal(await scalar(observer,"bind_execution($1,$2,$3,$4,$5,27,$6,clock_timestamp())",
            reservation,op,manifest,prefix+"jobs/"+job+"/executions/"+execution,image,randomUUID()),true);
        const input={attempt:id,manifest,packageSha:pkg,execution,expiresAt};
        const gate=await enterMission001(controller,input);
        assert.ok(gate);
        await assert.rejects(enterMission001(controller,input),/A1_(ENTRY_DENIED|BINDING_DENIED)/);
    }
    console.log("Both rehearsal entries passed, cross-scope, unknown ID, manifest reuse and replay rejected");
}
main().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>Promise.all(clients.map(c=>c.end())));
