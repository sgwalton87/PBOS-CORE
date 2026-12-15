// Disposable DB, real SQL/roles/relay, recorded provider-shaped HTTP fixtures.
// Only an isolated Unix socket is accepted. No ambient cloud credentials.
const assert = require("node:assert/strict");
const {createHash, randomUUID} = require("node:crypto");
const {readFileSync} = require("node:fs");
const {Client} = require("pg");
const {applyMutation,mutationPolicy} = require("./mutation-service.ts");
const {verifyHostDbRole} = require("./host-db.ts");
const {sendMutation} = require("../../../pbos/genesis-state/a1-mutation-client.cjs");
const attempt="1de355a4-a25a-44bd-8086-ba546b5613b0", source="b2c2259d67f30ca068f32cd1889542991f294e42";
const job="pbos-mb03-playbook-rehearsal", execution=job+"-abc12", runId=randomUUID();
const bucket="pbos-genesis-staging-mb03-rehearsal", stateName="rehearsals/"+attempt+"/state/genesis-state.json";
const digest=(s,alg="sha256",enc="hex")=>createHash(alg).update(s).digest(enc);
const read=name=>readFileSync(name,"utf8"), host=process.env.PGHOST;
assert(host?.startsWith("/") && !process.env.PGSERVICE);
const id=randomUUID().replaceAll("-",""), name="mut_"+id, role="state_"+id;
const admin=new Client({host,database:"postgres"}), clients=[];

async function main() {
    await admin.connect();
    let created=false;
    try {
        assert.equal((await admin.query("SELECT inet_server_addr() AS ip")).rows[0].ip,null);
        await admin.query("CREATE DATABASE "+name);created=true;
        async function connect(){
            const client=new Client({host,database:name});await client.connect();clients.push(client);return client;
        }
        const db=await connect(), relay=await connect();
        await db.query("CREATE SCHEMA pbos_runner;"+read("infra/neon/mb03-rehearsal-clean-bootstrap.sql").match(/CREATE TABLE pbos_runner.execution_lease [^;]+;/)[0]);
        for(const path of ["infra/neon/mb03-durable-mission-approval-nonce.sql","scripts/mb03_review/a1/reservation.sql",
            "scripts/mb03_review/a1/mutations.sql"]) await db.query(read(path));
        await db.query("CREATE ROLE "+role+" NOLOGIN; GRANT USAGE ON SCHEMA mb03_a1 TO "+role+
            "; GRANT EXECUTE ON FUNCTION mb03_a1.reserve_mutation(uuid,text,text,uuid,bigint,text,text,text,text,integer,text),mb03_a1.advance_mutation(uuid,text,text,text),mb03_a1.retain_mutation_response(uuid,text,text,text) TO "+role);
        await relay.query("SET ROLE "+role);
        await verifyHostDbRole(relay,["reserve_mutation","advance_mutation","retain_mutation_response"]);
        await assert.rejects(relay.query("SELECT * FROM mb03_a1.admission"),/permission denied/);
        const now=Date.now(),deadline=now+800000;
        const base={disposableNamespace:"mb03-rehearsal-"+attempt,missionQueue:[{systemId:"PLAYBOOK-SYSTEM-001",missionId:"MB03-MISSION-001",approvalRequired:true}]};
        const seed=JSON.stringify(base);
        const second=JSON.stringify({...base,productionRuns:[{runId,authorizationArtifactId:"hosted-approval:"+attempt,repository:"sgwalton87/playbook-platform",
            systemId:"PLAYBOOK-SYSTEM-001",startingCommit:source,autonomousContinuation:false,status:"AUTHORIZED",
            disposableAttempt:{attemptId:attempt,namespace:base.disposableNamespace,missionId:"MB03-MISSION-001",scopeDigest:digest("scope"),approvalDigest:digest(Buffer.alloc(64,1).toString("base64"))}}],
            executionLeases:[{runId,repository:"sgwalton87/playbook-platform",leaseId:randomUUID()}]});
        const doc={attempt,mutationPolicy:{seedGeneration:"7",seedSha256:digest(seed),maxReplacements:2,sourceSha:source,deadline,
            serviceRevision:"pbos-mb03-a1-state-00001-abc"},runtime:{expires:deadline}};
        const raw=Buffer.from(JSON.stringify(doc));
        const signed=Buffer.from(JSON.stringify({approval:{payload:{nonce:attempt,a1ManifestSha256:digest(raw),scopeDigest:digest("scope")},
            signatureBase64:Buffer.alloc(64,1).toString("base64")}}));
        const policy=mutationPolicy(raw,signed);
        const entry=randomUUID(),owner=randomUUID();
        await db.query(`INSERT INTO mb03_a1.admission(attempt,manifest,package_sha,policy_sha,release_digest,job_generation,valid_from,expires,writer_ref,sandbox_ref,
            reservation,reserved_at,sending_at,operation,execution,execution_uid,execution_created_at,bound_at,entry_id,started_at)
            VALUES($1,$2,$3,$4,$5,26,$6,$7,'projects/pbos-genesis-staging/secrets/mb03-rehearsal-writer-grant/versions/12','projects/pbos-genesis-staging/secrets/mb03-rehearsal-vercel-token/versions/12',gen_random_uuid(),$6,$6,'projects/pbos-genesis-staging/locations/us-west1/operations/test',$8,
            gen_random_uuid(),$6,$6,$9,$6)`,[attempt,policy.manifest,policy.packageSha,digest("policy"),"sha256:"+digest("image"),new Date(now-1000),new Date(deadline),execution,entry]);
        const resource="pbos:mission:sgwalton87/playbook-platform:MB03-MISSION-001:rehearsal:"+attempt;
        await db.query("INSERT INTO pbos_runner.execution_lease VALUES($1,$2,1,$3,now())",[resource,owner,new Date(deadline)]);
        await db.query("INSERT INTO pbos_runner.mission_approval_nonce(nonce,mission_id,repository,approval_expires_at) VALUES($1,'MB03-MISSION-001','sgwalton87/playbook-platform',$2)",[attempt,new Date(deadline)]);
        const proof={manifest:policy.manifest,entry,execution,owner,fence:"1",expires:deadline};
        const replace={proof,kind:"state",body:second,expected:"7"};
        const journal={proof,kind:"journal",body:JSON.stringify({bindingDigest:digest("binding"),sourceSha:source}),expected:"0"};
        const calls=[];
        let fault;
        const token=async()=>({value:"fixture",expires:deadline});
        const http=async(input,opts)=>{
            const url=new URL(input), verb=opts.method??"GET";
            assert.equal(url.origin,"https://storage.googleapis.com");
            assert.equal(opts.redirect,"error");assert(opts.signal);
            assert.equal(opts.headers.authorization,"Bearer fixture");
            calls.push([verb,url.searchParams.get("name"),url.searchParams.get("ifGenerationMatch")]);
            if(verb==="GET"){
                if(url.searchParams.has("fields")) return Response.json({retentionPolicy:{isLocked:true,retentionPeriod:"31536000"},
                    iamConfiguration:{publicAccessPrevention:"enforced",uniformBucketLevelAccess:{enabled:true}}});
                assert.equal(decodeURIComponent(url.pathname),"/storage/v1/b/"+bucket+"/o/"+stateName);
                return new Response(seed,{headers:{"x-goog-generation":"7","content-length":String(Buffer.byteLength(seed))}});
            }
            if(verb==="DELETE"){
                assert.equal(decodeURIComponent(url.pathname),"/storage/v1/b/"+bucket+"/o/"+stateName+".lock");
                assert.equal(url.searchParams.get("ifGenerationMatch"),"8");
                return new Response(null,{status:204});
            }
            const object=url.searchParams.get("name"), lock=object===stateName+".lock";
            if(fault==="lost" && !lock) throw Error("fixture-lost");
            if(fault==="revoked" && lock) await db.query("SELECT mb03_a1.revoke_attempt($1)",[attempt]);
            return Response.json({bucket:object.startsWith("pbos-dispatch/")?bucket+"-journal":bucket,name:object,
                generation:lock?"8":"9",size:String(Buffer.byteLength(opts.body)),md5Hash:digest(opts.body,"md5","base64")});
        };
        const run=(r)=>applyMutation(r,policy,relay,token,http);
        // Even if the launcher knows the live lease and reaches the relay for readiness,
        // its actual reservation is not the controller entry. No I/O or spent ticket.
        const {reservation}=(await db.query("SELECT reservation FROM mb03_a1.admission WHERE attempt=$1",[attempt])).rows[0];
        assert(reservation && reservation!==entry);
        await assert.rejects(run({...replace,proof:{...proof,entry:reservation}}));
        assert.equal((await db.query("SELECT count(*)::int AS total FROM mb03_a1.mutation")).rows[0].total,0);
        assert.equal(calls.length,0);
        console.log("PASS launcher reservation cannot replace controller entry at the state relay");
        // Stale attempt, lease, entry, generation and manifest do no provider I/O.
        for(const bad of [{...replace,expected:"6"},...Object.entries({entry:randomUUID(),owner:randomUUID(),fence:"2",
            manifest:digest("different"),execution:job+"-other",expires:now-10000}).map(([k,v])=>({...replace,proof:{...proof,[k]:v}}))])
            await assert.rejects(run(bad));
        assert.equal(calls.length,0);
        // One relay request wins; second cannot POST even with the same valid proof.
        const race=await Promise.allSettled([run(replace),run(replace)]);
        assert.equal(race.filter(x=>x.status==="fulfilled").length,1);
        assert.deepEqual(calls.map(([v,n,g])=>[v,n,g]),[["GET",null,"7"],["POST",stateName+".lock","0"],["POST",stateName,"7"],["DELETE",null,"8"]]);
        assert.equal((await run(journal)).generation,"9");
        await assert.rejects(run(journal),/OCCUPIED/);
        const originals=await db.query("SELECT * FROM mb03_a1.review_mutation_responses($1,$2)",[policy.manifest,execution]);
        assert.equal(originals.rowCount,2);
        for(const row of originals.rows){
            const expected=row.kind==="journal"?["journal-sent"]:["lock-sent","state-sent","release-sent"];
            assert.deepEqual(Object.keys(row.records).sort(),expected.sort());
            for(const [phase,original] of Object.entries(row.records)){
                const saved=JSON.parse(original.original);
                assert.equal(saved.status,phase==="release-sent"?204:200);
                assert.equal(saved.complete,true);
                assert.equal(saved.headers.authorization,undefined);
            }
        }
        await assert.rejects(relay.query("SELECT * FROM mb03_a1.review_mutation_responses($1,$2)",[policy.manifest,execution]),/permission denied/);
        await db.query("TRUNCATE mb03_a1.mutation");
        const mismatched=JSON.parse(second);
        mismatched.productionRuns[0].disposableAttempt.scopeDigest=digest("different authorization");
        await assert.rejects(run({...replace,body:JSON.stringify(mismatched)}),/SIGNED_SCOPE/);
        await db.query("TRUNCATE mb03_a1.mutation");
        await assert.rejects(applyMutation(replace,{...policy,packageSha:digest("replacement package")},relay,token,http),/OCCUPIED/);
        for (const skew of ["repository='elsewhere/repo'","mission_id='MB03-MISSION-002'",
            "approval_expires_at=now()-interval '1 second'","consumed_at=now()-interval '1 hour'"]) {
            await db.query("BEGIN");
            try {
                await db.query("UPDATE pbos_runner.mission_approval_nonce SET "+skew);
                assert.equal((await db.query("SELECT mb03_a1.live_worker($1,$2,1) ok",[attempt,owner])).rows[0].ok,false);
            } finally { await db.query("ROLLBACK"); }
        }
        console.log("PASS relay roles, wrong execution/entry/manifest/lease, concurrent CAS, exact held-lock release and single journal");
        for(const scenario of ["lost","revoked","protected-field","expired-token","wrong-body-hash"]) {
            // Reset synthetic records between independent fault cases only in this private fixture.
            await db.query("TRUNCATE mb03_a1.mutation");
            await db.query("UPDATE mb03_a1.admission SET revoked_at=NULL");calls.length=0;fault=scenario;
            const cmd=scenario==="protected-field"?{...replace,body:JSON.stringify({...JSON.parse(second),grants:[{}]})}:replace;
            const auth=scenario==="expired-token"?async()=>({value:"fixture",expires:0}):token;
            const transport=scenario==="wrong-body-hash"?async(u,o)=>{const r=await http(u,o); if(o.method==="POST")return Response.json({...await r.json(),md5Hash:"wrong"});return r;}:http;
            await assert.rejects(applyMutation(cmd,policy,relay,auth,transport));
            const after=calls.length;
            await assert.rejects(run(replace));await assert.rejects(run(journal));
            assert.equal(calls.length,after);
            assert.equal(calls.filter(c=>c[0]==="DELETE").length,0);
            assert.equal(calls.filter(c=>c[0]==="POST").length,({lost:2,revoked:1,"protected-field":0,"expired-token":0,"wrong-body-hash":1})[scenario]);
            console.log("PASS "+scenario+" stops further effects; replay refused");
        }
        // Exercise real controller client and token audience contract without network.
        Object.assign(process.env,{CLOUD_RUN_JOB:job,CLOUD_RUN_EXECUTION:execution,PBOS_REHEARSAL_STORAGE_ID:attempt});
        let relayPosts=0;
        await assert.rejects(sendMutation(journal,async(url,opts)=>{
            if(String(url).startsWith("http://metadata.google.internal/")){
                assert.equal(new URL(url).searchParams.get("audience"),"https://pbos-mb03-a1-state-211508256780.us-west1.run.app");
                return new Response("signed.fixture.token",{headers:{"metadata-flavor":"Google"}});
            }
            assert.equal(opts.redirect,"error");assert.equal(opts.method,"POST"); relayPosts++;
            return Response.json({code:"A1_MUTATION_WITHDRAWN"},{status:409});
        }),/A1_MUTATION_WITHDRAWN/);
        assert.equal(relayPosts,1);
        console.log("PASS controller sends only to pinned relay and surfaces sanitized rejection without retry");
    }finally{
        await Promise.all(clients.map(x=>x.end()));
        if(created){await admin.query("DROP DATABASE "+name);await admin.query("DROP ROLE IF EXISTS "+role);}
        await admin.end();
    }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
