// Coordinates the real issuer, launcher, observer and mutation path on the same disposable DB and manifest.
// Network responses and signers are synthetic. This module is never imported by a role image.
const assert = require("node:assert/strict");
const {randomUUID,createHash} = require("node:crypto");
const {setTimeout:pause} = require("node:timers/promises");
const {issue,readIssuerProvider} = require("./issuer.ts");
const {readRuntime,runHost} = require("./cloud-run-host.ts");
const {verifyHostDbRole} = require("./host-db.ts");
const {resource,attempt} = require("./observer.ts");
const {makeIssuerFixture,issuerReadbackFixture} = require("./issuer-fixture.cjs");
const {mutationPolicy,applyMutation} = require("./mutation-service.ts");
const {sendMutation,route} = require("../../../pbos/genesis-state/a1-mutation-client.cjs");
const {evidenceDigest:hash,evidenceJson:json} = require("../../../pbos/master-builder/remote-attestation.ts");
const {rehearsalWorker} = require("../../../pbos/master-builder/vercel-remote-provider.ts");

function createConnectedFixture({custodianKeys,policySha,start,expires,template,dbName}) {
    const seedDoc={disposableNamespace:"mb03-rehearsal-"+attempt,missionQueue:[{
        systemId:"PLAYBOOK-SYSTEM-001",missionId:"MB03-MISSION-001",approvalRequired:true}]};
    const seed = json(seedDoc);
    const {ed25519PublicPemFingerprint}=require("../../../pbos/master-builder/remote-attestation");
    const {makeArmedFixtureTask,metadataResponse}=require("./runtime-fixture.cjs");
    template=makeArmedFixtureTask(template.containers[0].image,hash(seed),
        ed25519PublicPemFingerprint(custodianKeys.publicKey.export({type:"spki",format:"pem"})));
    const job = {name:resource,uid:randomUUID(),generation:"26",observedGeneration:"26",etag:"reviewed",
        terminalCondition:{type:"Ready",state:"CONDITION_SUCCEEDED"},executionCount:10,
        template:{taskCount:1,parallelism:1,template}};
    const rawRuntime={schema:"pbos.mb03.a1.cloud-run.v1",job:resource,jobUid:job.uid,generation:job.generation,
        etag:job.etag,executionCount:job.executionCount,taskSha:hash(json(template)),jobTemplateSha:hash(json(job.template)),
        image:template.containers[0].image,validFrom:start,expires,
        launcher:"a1-launcher@pbos-genesis-staging.iam.gserviceaccount.com",observer:"a1-observer@pbos-genesis-staging.iam.gserviceaccount.com",
        launcherDbRole:"mb03_a1_rehearsal_launcher",observerDbRole:"mb03_a1_rehearsal_observer"};
    const statePolicy={seedGeneration:"7",seedSha256:hash(seed),maxReplacements:3,sourceSha:rehearsalWorker.source,
        deadline:expires,serviceRevision:"pbos-mb03-a1-state-00001-tst"};
    const {projectActivation}=require("./activation-projection.ts");
    const inert=structuredClone(job);
    inert.generation=inert.observedGeneration=String(Number(job.generation)-1);
    inert.etag="inert-review";
    const c=inert.template.template.containers[0];
    c.args[2]="--verify-rehearsal-bindings";
    c.env.find(entry=>entry.name==="PBOS_REHEARSAL_EXECUTION_APPROVED").value="false";
    assert.equal(c.env.pop().name,"PBOS_REHEARSAL_DRAFT_ACK_DRILL");
    const activationProjection=projectActivation(inert);
    const fixture=makeIssuerFixture({runtime:rawRuntime,custodianKeys,policySha,mutationPolicy:statePolicy,activationProjection});
    const cfg=readRuntime(fixture.bytes), policy=mutationPolicy(fixture.bytes,fixture.packageBytes);
    const createdRoles = [];
    let relay, launcher, observer, fixtureExecution;
    let postCount=0, receiptChecks=0;
    async function admit(db, connect) {
        async function actor(role, grants) {
            assert(/^[a-z][a-z0-9_]{0,62}$/.test(role));
            await db.query("CREATE ROLE "+role+" NOLOGIN");
            createdRoles.push(role);
            await db.query("GRANT USAGE ON SCHEMA mb03_a1 TO "+role+"; "+grants+" TO "+role);
            const client=await connect();
            await client.query("SET SESSION AUTHORIZATION "+role);
            return client;
        }
        await db.query(require("node:fs").readFileSync("scripts/mb03_review/a1/mutations.sql","utf8"));
        const issuer=await actor("mb03_a1_rehearsal_issuer",
            "GRANT INSERT(attempt,manifest,package_sha,policy_sha,release_digest,job_generation,valid_from,expires,writer_ref,sandbox_ref) ON mb03_a1.admission");
        const fn = names=>"GRANT EXECUTE ON FUNCTION "+names.split(" ").map(name=>"mb03_a1."+name).join(",");
        const base="host_current(uuid,text,text,bigint,timestamptz,timestamptz) ";
        launcher=await actor(cfg.launcherDbRole,fn(base+"reserve(uuid,text,text,bigint) begin_launch(uuid) attach_operation(uuid,text)"));
        observer=await actor(cfg.observerDbRole,fn(base+"observer_ready(text) observation_target(uuid,text) bind_execution(uuid,text,text,text,text,bigint,uuid,timestamptz)"));
        relay=await actor("pbos_mb03_a1_state",fn("reserve_mutation(uuid,text,text,uuid,bigint,text,text,text,text,integer,text) advance_mutation(uuid,text,text,text) retain_mutation_response(uuid,text,text,text)"));
        await db.query("GRANT EXECUTE ON FUNCTION mb03_a1.issuer_available(uuid) TO mb03_a1_rehearsal_issuer");
        await issue(issuer,fixture.bytes,fixture.packageBytes,fixture.pem,fixture.fp,12,"fixture",fixture.request,
            config=>readIssuerProvider(config,issuerReadbackFixture(job)));
    }
    function http(actor) {
        const email=actor==="launch"?cfg.creator:cfg.observer;
        const op=resource.split("/jobs/")[0]+"/operations/connected-1";
        return async (input, options)=>{
            const target=String(input);
            assert.equal(options.redirect,"error");
            if(target.startsWith("http://metadata.google.internal/computeMetadata/v1/")){
                const value=target.endsWith("/project-id")?"pbos-genesis-staging":target.endsWith("/email")?email:
                    target.includes("/identity?audience=")?"test.identity.token":JSON.stringify({access_token:"mock-"+actor,token_type:"Bearer",expires_in:300});
                return new Response(value,{headers:{"Metadata-Flavor":"Google"}});
            }
            if (target===route+"/v1/ready"){
                assert.equal(actor,"launch");
                await verifyHostDbRole(relay,["reserve_mutation","advance_mutation","retain_mutation_response"]);
                receiptChecks++;
                return Response.json({manifest:policy.manifest,revision:policy.revision,status:"STATE_RELAY_READY"});
            }
            assert.equal(new Headers(options.headers).get("Authorization"),"Bearer mock-"+actor);
            if (target.startsWith("https://secretmanager.googleapis.com/")) return metadataResponse(target);
            const base="https://run.googleapis.com/v2/";
            if(target===base+resource) return Response.json(job);
            if(target===base+resource+":run"){
                assert.equal(actor,"launch");
                assert.equal(++postCount,1);
                assert.deepEqual(JSON.parse(options.body),{etag:"reviewed"});
                await pause(3);
                fixtureExecution={name:resource+"/executions/pbos-mb03-playbook-rehearsal-abc12",uid:randomUUID(),creator:email,
                    job:"pbos-mb03-playbook-rehearsal",createTime:new Date().toISOString(),generation:"1",taskCount:1,parallelism:1,template};
                return Response.json({name:op});
            }
            assert.equal(actor,"observe");
            if(target===base+op) return Response.json({name:op,metadata:{"@type":"type.googleapis.com/google.cloud.run.v2.Execution",
                name:fixtureExecution.name,uid:fixtureExecution.uid}});
            assert.equal(target,base+fixtureExecution.name);
            return Response.json(fixtureExecution);
        };
    }
    async function startAndBind(db) {
        const observing=runHost("observe",cfg,observer,http("observe"));
        observing.catch(()=>{});
        for(let i=0;i<100;i++){
            const r=await db.query("SELECT observer_ready_at IS NOT NULL AS ok FROM mb03_a1.admission");
            if(r.rows[0].ok) break;
            await Promise.race([observing,pause(20)]);
        }
        assert.equal(await runHost("launch",cfg,launcher,http("launch")),"operation-persisted");
        assert.equal(await observing,"bound");
        assert.equal(postCount,1);
        assert.equal(receiptChecks,2);
    }
    async function mutate(entry, bindingDigest, runId, leaseId, approvalDigest, scopeDigest) {
        const proof=entry.mutationProof();
        const next=json({...seedDoc,productionRuns:[{runId,authorizationArtifactId:"hosted-approval:"+attempt,
            systemId:"PLAYBOOK-SYSTEM-001",startingCommit:rehearsalWorker.source,repository:"sgwalton87/playbook-platform",
            autonomousContinuation:false,status:"AUTHORIZED",disposableAttempt:{attemptId:attempt,namespace:seedDoc.disposableNamespace,
                missionId:"MB03-MISSION-001",approvalDigest,scopeDigest}}],
            executionLeases:[{runId,leaseId,repository:"sgwalton87/playbook-platform"}]});
        const calls=[];
        async function storage(input,opts) {
            const url=new URL(input), method=opts.method??"GET";
            const name=url.searchParams.get("name");
            calls.push(method);
            if(method==="GET"){
                if(url.searchParams.has("fields")) return Response.json({retentionPolicy:{isLocked:true,retentionPeriod:"31536000"},
                    iamConfiguration:{publicAccessPrevention:"enforced",uniformBucketLevelAccess:{enabled:true}}});
                return new Response(seed,{headers:{"x-goog-generation":"7","content-length":String(Buffer.byteLength(seed))}});
            }
            if(method==="DELETE") {
                assert.equal(url.searchParams.get("ifGenerationMatch"),"8");
                return new Response(null,{status:204});
            }
            assert.equal(method,"POST");
            const bucket=url.pathname.split("/b/")[1].split("/o")[0];
            assert.equal(url.searchParams.get("ifGenerationMatch"),name.endsWith("genesis-state.json")?"7":"0");
            return Response.json({name,bucket,generation:name.endsWith(".lock")?"8":name.endsWith("genesis-state.json")?"9":"10",
                size:String(Buffer.byteLength(opts.body)),md5Hash:createHash("md5").update(opts.body).digest("base64")});
        }
        const relayHttp=async(input,opts)=>{
            if(String(input).startsWith("http://metadata.google.internal/")) return new Response("fixture.state.id",{headers:{"metadata-flavor":"Google"}});
            assert.equal(String(input),route+"/v1/mutation");
            return Response.json(await applyMutation(JSON.parse(opts.body),policy,relay,
                async()=>({value:"fixture",expires}),storage));
        };
        assert.equal(await sendMutation({kind:"state",expected:"7",body:next,proof},relayHttp),"9");
        assert.equal(await sendMutation({kind:"journal",expected:"0",body:json({sourceSha:rehearsalWorker.source,bindingDigest}),proof},relayHttp),"10");
        assert.deepEqual(calls,["GET","POST","POST","DELETE","GET","POST"]);
    }
    return {...fixture,admit,startAndBind,mutate,createdRoles};
}
module.exports={createConnectedFixture};
