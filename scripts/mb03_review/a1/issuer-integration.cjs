// One disposable Unix-socket PostgreSQL database. GitHub comments and Ed25519 keys are synthetic.
const {Client} = require("pg");
const assert = require("node:assert/strict");
const {randomUUID} = require("node:crypto");
const {readFileSync:read} = require("node:fs");
const {evidenceDigest:hash} = require("../../../pbos/master-builder/remote-attestation");
const {issue,verifyIssuerRole} = require("./issuer");
const {makeIssuerFixture}=require("./issuer-fixture.cjs");
const host=process.env.PGHOST;
assert(host?.startsWith("/") && !process.env.PGSERVICE);
const role="mb03_a1_rehearsal_issuer";
const readText=p=>read(p,"utf8");

// Observe actual PostgreSQL lock contention before letting the first transaction finish.
async function waitForLock(monitor, waitingPid) {
    const end=Date.now()+4000;
    do {
        const {rows}=await monitor.query("SELECT cardinality(pg_blocking_pids($1::int)) AS n",[waitingPid]);
        if(rows[0].n>0) return;
        await new Promise(resolve=>setTimeout(resolve,20));
    } while(Date.now()<end);
    throw Error("Expected concurrent transaction to be blocked on the same attempt");
}

async function scenario(order){
    const database="issuer_fixture_"+randomUUID().replaceAll("-","");
    const admin=new Client({host,database:"postgres"});
    const db=new Client({host,database});
    const writer=new Client({host,database});
    let created=false,madeRole=false;
    await admin.connect();
    try {
        assert.equal((await admin.query("SELECT inet_server_addr() AS ip")).rows[0].ip,null);
        await admin.query("CREATE DATABASE "+database);
        created=true;
        await db.connect();
        await db.query("CREATE SCHEMA pbos_runner;"+readText("infra/neon/mb03-rehearsal-clean-bootstrap.sql").match(/CREATE TABLE pbos_runner.execution_lease [^;]+;/)[0]);
        for(const p of ["infra/neon/mb03-durable-mission-approval-nonce.sql","scripts/mb03_review/a1/reservation.sql"]) await db.query(readText(p));
        await db.query("CREATE ROLE "+role+" NOLOGIN");
        madeRole=true;
        await db.query("GRANT USAGE ON SCHEMA mb03_a1 TO "+role+"; GRANT INSERT(attempt,manifest,package_sha,policy_sha,release_digest,job_generation,valid_from,expires,writer_ref,sandbox_ref) ON mb03_a1.admission TO "+role+";GRANT EXECUTE ON FUNCTION mb03_a1.issuer_available(uuid) TO "+role);
        await writer.connect();
        await writer.query("SET SESSION AUTHORIZATION "+role);
        const {manifest,bytes,digest,packageBytes,pem,fp,request}=makeIssuerFixture();
        const issueOnce=()=>issue(writer,bytes,packageBytes,pem,fp,12,"fixture",request,async()=>{});
        if (order === "withdraw-first") {
            await db.query("BEGIN");
            await db.query("SELECT mb03_a1.revoke_attempt($1)",[manifest.attempt]);
            const rejected=assert.rejects(issueOnce(),/A1 admission withdrawn/);
            try { await waitForLock(admin,writer.processID); } finally { await db.query("COMMIT"); }
            await rejected;
            assert.equal((await db.query("SELECT count(*)::int AS n FROM mb03_a1.admission")).rows[0].n,0);
            console.log("PASS prior uncommitted withdrawal blocks then rejects concurrent issuance");
            return;
        }
        if (order === "issue-first") {
            await writer.query("BEGIN");
            await issueOnce();
            const stopping=db.query("SELECT mb03_a1.revoke_attempt($1)",[manifest.attempt]);
            try { await waitForLock(admin,db.processID); } finally { await writer.query("COMMIT"); }
            await stopping;
            assert.deepEqual((await db.query("SELECT revoked_at IS NOT NULL AS stopped, reservation IS NULL AS unused FROM mb03_a1.admission")).rows,
                [{stopped:true,unused:true}]);
            console.log("PASS withdrawal racing a prior issuance stops the original row");
            return;
        }
        await issueOnce();
        await assert.rejects(issueOnce(),/ALREADY_USED_WITHDRAWN_OR_LEASED/);
        const rows=(await db.query("SELECT manifest,package_sha,policy_sha,reservation,writer_ref,sandbox_ref FROM mb03_a1.admission")).rows;
        assert.deepEqual(rows,[{manifest:digest,package_sha:hash(packageBytes),policy_sha:manifest.policySha,reservation:null,writer_ref:manifest.credentials.writer,sandbox_ref:manifest.credentials.sandbox}]);
        await assert.rejects(writer.query("SELECT * FROM mb03_a1.admission"),/permission denied/);
        await assert.rejects(writer.query("UPDATE mb03_a1.admission SET revoked_at=now()"),/permission denied/);
        await db.query("GRANT INSERT(operation) ON mb03_a1.admission TO "+role);
        await assert.rejects(verifyIssuerRole(writer,false),/A1_ISSUER_DB_PRIVILEGES/);
        console.log("PASS isolated exact signed admission persisted once; duplicate refused, private fields unreadable, overpermission rejected");
    } finally {
        await writer.end().catch(()=>{});
        await db.end().catch(()=>{});
        if(created) await admin.query("DROP DATABASE "+database);
        if(madeRole) await admin.query("DROP ROLE "+role);
        await admin.end();
    }
}
(async()=>{for(const name of ["accepted","withdraw-first","issue-first"]) await scenario(name);})().catch(error=>{console.error(error);process.exitCode=1});
