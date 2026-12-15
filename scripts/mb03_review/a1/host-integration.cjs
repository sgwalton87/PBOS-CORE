// Real disposable PostgreSQL + role privileges + production host. Metadata and Run v2 HTTP are simulated.
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {randomUUID} = require("node:crypto");
const {Client} = require("pg");
const {attempt, resource} = require("./observer.ts");
const {readRuntime, runHost} = require("./cloud-run-host.ts");
const {evidenceDigest:hash, evidenceJson:json} = require("../../../pbos/master-builder/remote-attestation.ts");
const {setTimeout:pause} = require("node:timers/promises");

const host = process.env.PGHOST;
assert(host?.startsWith("/") && !process.env.PGSERVICE);
const id = randomUUID().replaceAll("-", "");
const database = "a1_rt_" + id;
const roles = {launch:"launch_" + id, observe:"observe_" + id};
const admin = new Client({host,database:"postgres"});
const connections = [];

async function test() {
    await admin.connect();
    let created = false;
    try {
        assert.equal((await admin.query("SELECT inet_server_addr() AS ip")).rows[0].ip, null);
        await admin.query("CREATE DATABASE " + database);
        created = true;
        async function connect() {
            const client = new Client({host,database});
            await client.connect();
            connections.push(client);
            return client;
        }
        const db = await connect();
        const read = name => readFileSync(name,"utf8");
        await db.query("CREATE SCHEMA pbos_runner;" + read("infra/neon/mb03-rehearsal-clean-bootstrap.sql").match(/CREATE TABLE pbos_runner.execution_lease [^;]+;/)[0]);
        for (const name of ["infra/neon/mb03-fenced-execution-lease.sql","infra/neon/mb03-durable-mission-approval-nonce.sql","scripts/mb03_review/a1/reservation.sql"]) await db.query(read(name));
        const signatures = {
            launch:"reserve(uuid,text,text,bigint) begin_launch(uuid) attach_operation(uuid,text)",
            observe:"observation_target(uuid,text) observer_ready(text) bind_execution(uuid,text,text,text,text,bigint,uuid,timestamptz)"
        };
        const clients = {};
        for (const actor of ["launch","observe"]) {
            const role = roles[actor];
            const functions = ("host_current(uuid,text,text,bigint,timestamptz,timestamptz) " + signatures[actor]).split(" ").map(s=>"mb03_a1."+s);
            await db.query("CREATE ROLE " + role + " NOLOGIN; GRANT USAGE ON SCHEMA mb03_a1 TO " + role +
                "; GRANT EXECUTE ON FUNCTION " + functions.join(",") + " TO " + role);
            clients[actor] = await connect();
            await clients[actor].query("SET ROLE " + role);
        }
        const now = Date.now();
        const launcher = "mb03-launcher@pbos-genesis-staging.iam.gserviceaccount.com";
        const observer = "mb03-observer@pbos-genesis-staging.iam.gserviceaccount.com";
        const worker = "pbos-mb03-playbook-codex@pbos-genesis-staging.iam.gserviceaccount.com";
        const image = "us-west1-docker.pkg.dev/pbos-genesis-staging/pbos-executor/mb03-playbook-controller@sha256:" + hash("image");
        const {writer,sandbox,makeArmedFixtureTask,metadataResponse}=require("./runtime-fixture.cjs");
        const task = makeArmedFixtureTask(image,hash("seed"),hash("key"));
        const template = {taskCount:1,parallelism:1,template:task};
        const job = {name:resource,uid:randomUUID(),generation:"26",observedGeneration:"26",executionCount:17,
            terminalCondition:{type:"Ready",state:"CONDITION_SUCCEEDED"},etag:"reviewed",template};
        const rt = {schema:"pbos.mb03.a1.cloud-run.v1",job:resource,jobUid:job.uid,generation:job.generation,
            etag:job.etag,executionCount:job.executionCount,taskSha:hash(json(task)),jobTemplateSha:hash(json(template)),
            image,launcher,observer,launcherDbRole:roles.launch,observerDbRole:roles.observe,validFrom:now-5000,expires:now+90000};
        const stateRevision = "pbos-mb03-a1-state-00001-abc";
        const cfg = readRuntime(Buffer.from(json({attempt,missionId:"MB03-MISSION-001",runtime:rt,credentials:{writer,sandbox},release:{custodianKeySha256:hash("key")},mutationPolicy:{seedSha256:hash("seed"),serviceRevision:stateRevision}})));
        await db.query("INSERT INTO mb03_a1.admission(attempt,manifest,package_sha,policy_sha,release_digest,job_generation,valid_from,expires,writer_ref,sandbox_ref) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
            [attempt,cfg.manifest,hash("package"),hash("policy"),image.split("@")[1],cfg.generation,new Date(cfg.validFrom),new Date(cfg.expires),writer,sandbox]);
        const operation = resource.split("/jobs/")[0]+"/operations/one";
        const name = resource+"/executions/pbos-mb03-playbook-rehearsal-abc12";
        const uid = randomUUID();
        const execution = {name,uid,job:"pbos-mb03-playbook-rehearsal",creator:launcher,generation:"1",
            createTime:new Date(now).toISOString(),parallelism:1,taskCount:1,template:task};
        let posts = 0, reads = 0, fault;
        function transport(actor) {
            const email = actor === "launch" ? launcher : observer;
            return async (input, options) => {
                const url = String(input);
                assert.equal(options.redirect,"error");
                assert(options.signal);
                if (url.startsWith("http://metadata.google.internal/computeMetadata/v1/")) {
                    assert.equal(options.headers["Metadata-Flavor"],"Google");
                    const value = url.includes("/identity?audience=") ? "fixture.identity.token" : url.endsWith("project-id") ? "pbos-genesis-staging" : url.endsWith("/email") ? email :
                        JSON.stringify({token_type:"Bearer",access_token:"token-"+actor,expires_in:300});
                    return new Response(value,{headers:{"Metadata-Flavor":"Google"}});
                }
                if (url==="https://pbos-mb03-a1-state-211508256780.us-west1.run.app/v1/ready") {
                    assert.equal(actor,"launch");
                    assert.equal(new Headers(options.headers).get("Authorization"),"Bearer fixture.identity.token");
                    return Response.json({manifest:cfg.manifest,revision:fault==="relay" ? stateRevision+"x" : stateRevision,status:"STATE_RELAY_READY"});
                }
                const root = "https://run.googleapis.com/v2/";
                assert.equal(options.headers.Authorization,"Bearer token-"+actor);
                if (url.startsWith("https://secretmanager.googleapis.com/")) return metadataResponse(url,fault!=="disabled");
                if (url === root+resource) return Response.json(job);
                if (url === root+resource+":run") {
                    assert.equal(actor,"launch");
                    assert.equal(options.method,"POST");
                    assert.deepEqual(JSON.parse(options.body),{etag:"reviewed"});
                    posts++;
                    await pause(2);
                    execution.createTime=new Date(fault === "older" ? cfg.validFrom : Date.now()).toISOString();
                    if (fault === "drop") throw Error("simulated lost response");
                    if (fault === "withdraw") await db.query("SELECT mb03_a1.revoke_attempt($1)", [attempt]);
                    return Response.json(fault === "terminal" ? {name:operation,done:true,error:{code:13}} : {name:operation});
                }
                assert.equal(actor,"observe");
                assert.equal(options.method,undefined);
                if (url === root+operation) {
                    if (++reads === 1) return Response.json({name:operation});
                    return Response.json({name:operation,metadata:{"@type":"type.googleapis.com/google.cloud.run.v2.Execution",name,uid}});
                }
                assert.equal(url,root+name);
                return Response.json(execution);
            };
        }
        const launch = () => runHost("launch",cfg,clients.launch,transport("launch"));
        const observe = () => runHost("observe",cfg,clients.observe,transport("observe"));
        const scenario = process.argv[2] || "bound";
        assert(["bound","lost","revoked-after-post","stale-observer","unready-publisher","wrong-state-relay","terminal-lro","predates-send","disabled-version"].includes(scenario));
        await assert.rejects(clients.launch.query("SELECT * FROM mb03_a1.observation_target($1,$2)", [attempt,cfg.manifest]),/permission denied/);
        await assert.rejects(clients.observe.query("SELECT mb03_a1.reserve($1,$2,$3,$4)", [attempt,cfg.manifest,image.split("@")[1],26]),/permission denied/);
        await assert.rejects(runHost("launch",cfg,clients.observe,transport("launch")), /HOST_DB_PRIVILEGES/);
        // Test the offset between independent lifecycles. No prerequisite here requires a future execution name.
        if (scenario !== "unready-publisher") await db.query("SELECT mb03_a1.publisher_ready($1)",[cfg.manifest]);
        if (scenario === "bound") {
            const observed = observe();
            observed.catch(()=>{});
            let ready = false;
            for (let i=0; i<50 && !ready; i++) {
                ready = (await db.query("SELECT observer_ready_at IS NOT NULL AS ok FROM mb03_a1.admission")).rows[0].ok;
                if (!ready) await pause(20);
            }
            assert(ready);
            const race = await Promise.allSettled([launch(),launch()]);
            assert.equal(race.filter(r=>r.status==="fulfilled").length,1);
            assert.equal(posts,1);
            assert.equal(await observed,"bound");
            assert.equal(await observe(),"binding-already-recorded");
            const row=(await db.query("SELECT operation,execution,execution_uid FROM mb03_a1.admission")).rows[0];
            assert.deepEqual(row,{operation,execution:name.split("/").pop(),execution_uid:uid});
        } else {
            await clients.observe.query("SELECT mb03_a1.observer_ready($1)",[cfg.manifest]);
            if (scenario === "stale-observer") await db.query("UPDATE mb03_a1.admission SET observer_ready_at=clock_timestamp()-interval '16 seconds'");
            if (scenario === "wrong-state-relay") fault="relay";
            if (scenario === "terminal-lro") fault="terminal";
            if (scenario === "predates-send") fault="older";
            if (scenario === "disabled-version") fault="disabled";
            if (scenario === "lost") fault="drop";
            if (scenario === "revoked-after-post") fault="withdraw";
            if (fault === "withdraw" || fault === "older") assert.equal(await launch(),"operation-persisted");
            else await assert.rejects(launch());
            await assert.rejects(launch());
            const row = (await db.query("SELECT reservation,sending_at,operation,execution FROM mb03_a1.admission")).rows[0];
            const sent = fault === "drop" || fault === "withdraw" || fault === "terminal" || fault === "older";
            assert.equal(posts,sent ? 1 : 0);
            assert.equal(Boolean(row.reservation),sent);
            assert.equal(Boolean(row.sending_at),sent);
            assert.equal(row.operation,fault === "withdraw" || fault === "terminal" || fault === "older" ? operation : null);
            assert.equal(row.execution,null);
            if (fault === "withdraw") await assert.rejects(observe(),/ADMISSION_INACTIVE/);
            if (fault === "older") {
                await assert.rejects(observe(),/DISPATCH_BINDING/);
                assert.equal((await db.query("SELECT execution FROM mb03_a1.admission")).rows[0].execution,null);
            }
        }
        console.log("PASS isolated A1 host",scenario,"RunJob POSTs:",posts);
    } finally {
        await Promise.all(connections.map(client=>client.end()));
        if (created) await admin.query("DROP DATABASE "+database);
        await admin.query("DROP ROLE IF EXISTS "+roles.launch+", "+roles.observe);
        await admin.end();
    }
}
test().catch(error=>{console.error(error);process.exitCode=1;});
