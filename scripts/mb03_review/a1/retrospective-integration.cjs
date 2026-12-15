// Run only against the offline Unix-socket fixture, using a fresh role and database.
const {randomUUID}=require("node:crypto");
const {readFileSync}=require("node:fs");
const assert=require("node:assert/strict");
const {Client}=require("pg");
const {snapshot}=require("./retrospective.ts");
const {attempt}=require("./observer.ts");
const host=process.env.PGHOST;
assert(host?.startsWith("/")&&!process.env.PGSERVICE);
const name="reader_"+randomUUID().replaceAll("-","");
const admin=new Client({host,database:"postgres"}), db=new Client({host,database:name});
async function exercise(){
    await admin.connect();
    assert.equal((await admin.query("SELECT inet_server_addr() AS ip")).rows[0].ip,null);
    await admin.query("CREATE DATABASE "+name);
    try {
        await db.connect();
        const read=p=>readFileSync(p,"utf8");
        await db.query("CREATE SCHEMA pbos_runner;"+read("infra/neon/mb03-rehearsal-clean-bootstrap.sql").match(/CREATE TABLE pbos_runner.execution_lease [^;]+;/)[0]);
        await db.query(read("infra/neon/mb03-durable-mission-approval-nonce.sql"));
        for (const file of ["reservation","mutations","retrospective"]) await db.query(read("scripts/mb03_review/a1/"+file+".sql"));
        await db.query("CREATE ROLE "+name+" NOLOGIN; GRANT USAGE ON SCHEMA mb03_a1 TO "+name+
            "; GRANT EXECUTE ON FUNCTION mb03_a1.review_admission(text),mb03_a1.review_evidence(text,text),mb03_a1.review_mutation_responses(text,text) TO "+name);
        const digest="a".repeat(64);
        await db.query(`INSERT INTO mb03_a1.admission(attempt,manifest,package_sha,policy_sha,release_digest,job_generation,valid_from,expires,
            writer_ref,sandbox_ref,reservation,reserved_at,sending_at,revoked_at)
            VALUES($1,$2,$2,$2,'sha256:'||$2,5,now()-interval '5 minutes',now()-interval '1 minute',
            'projects/pbos-genesis-staging/secrets/mb03-rehearsal-writer-grant/versions/1',
            'projects/pbos-genesis-staging/secrets/mb03-rehearsal-vercel-token/versions/1',
            gen_random_uuid(),now()-interval '4 minutes',now()-interval '3 minutes',now())`,[attempt,digest]);
        await db.query("SET ROLE "+name);
        await assert.rejects(db.query("SELECT * FROM mb03_a1.admission"),/permission denied/);
        await assert.rejects(db.query("SELECT mb03_a1.revoke_attempt($1)",[attempt]),/permission denied/);
        const result=await snapshot(db,digest);
        assert(result.admission.sending_at&&result.admission.revoked_at);
        assert.equal(result.admission.operation,null);
        assert.equal(result.admission.reservation,undefined);
        assert.equal(result.evidence,null);
        assert.deepEqual(result.mutations,[]);
        await assert.rejects(snapshot(db,"b".repeat(64)),/MISMATCH/);
        console.log("PASS independent retrospective access after expiry, revocation and lost operation without runtime authority");
    }finally{
        await db.end();
        await admin.query("DROP DATABASE "+name);
        await admin.query("DROP ROLE IF EXISTS "+name);
        await admin.end();
    }
}
exercise().catch(e=>{console.error(e);process.exitCode=1;});
