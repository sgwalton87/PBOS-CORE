// Run only with a disposable Unix-socket PostgreSQL cluster. No external requests.
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {generateKeyPairSync, sign, randomUUID, createHash} = require('node:crypto');
const {Client} = require('pg');
const {reserveAndStart,observeAndBind} = require('./observer.ts');
const {runPublisher, loadPublisherContext} = require('./publisher-host.ts');
const {writerPrincipal,publisherPrincipal} = require('./publisher-credential.ts');
const {publishOne} = require('./publisher.ts');
const {enterMission001} = require('../../../pbos/production-runtime/mission001-a1.ts');
const {NeonFencedLeaseProvider} = require('../../../pbos/production-runtime/neon-fenced-lease-provider.ts');
const {NeonMissionApprovalNonceLedger} = require('../../../pbos/production-runtime/neon-mission-approval-nonce-ledger.ts');
const {previewProtectedRehearsalApproval,buildProtectedRehearsalFile} = require('../../../pbos/tools/mb03-mission-package.ts');
const {evidenceJson:json,evidenceDigest:hash,remoteKeyFingerprint,evidenceSignatureInput} = require('../../../pbos/master-builder/remote-attestation.ts');
const {a1SigningBytes} = require('../../../pbos/master-builder/storage-handoff.ts');
const roots = require('../../../pbos/master-builder/mb03-storage-trust.json');
const {REMOTE_PROVISION_DOMAIN,REMOTE_RETURN_DOMAIN,REMOTE_DISPOSAL_DOMAIN} = require('../../../pbos/master-builder/trusted-remote-worker.ts');
const read = path => readFileSync(path,'utf8');
const attempt='1de355a4-a25a-44bd-8086-ba546b5613b0';
const job='pbos-mb03-playbook-rehearsal', execution=job+'-abc12';
const parent='projects/pbos-genesis-staging/locations/us-west1';
const scenario=process.argv[2] || 'success';
const connected=scenario==='connected-hosts';
const hostedPublisher=connected || scenario==='publisher-host';
const generation='26', image='us-west1-docker.pkg.dev/pbos-genesis-staging/pbos-executor/mb03-playbook-controller@sha256:'+hash('controller');
const day=Date.now(), iso=n=>new Date(day+n).toISOString();
const template={maxRetries:0,serviceAccount:'pbos-mb03-playbook-codex@pbos-genesis-staging.iam.gserviceaccount.com',containers:[{image}]};
const keys=()=>generateKeyPairSync('ed25519');
const reviewer=keys(),validator=keys(),operator=keys(),provider=keys();
const root=(pair,owner)=>({owner,publicKey:Buffer.from(pair.publicKey.export({format:'jwk'}).x,'base64url').toString('hex'),validFrom:iso(-30000),validUntil:iso(1200000)});
assert.deepEqual(roots.keys,{});
roots.a1Keys={reviewer:root(reviewer,'github:359396399'),validator:root(validator,'github:368415379')};
Object.assign(process.env,{CLOUD_RUN_JOB:job,CLOUD_RUN_EXECUTION:execution,PBOS_REHEARSAL_STORAGE_ID:attempt});
const operatorPublicPem=operator.publicKey.export({type:'spki',format:'pem'});
const policy={schema:'mb03.a1.publisher-policy.v1',attempt,publisherPrincipal,writerPrincipal,databaseRole:'mb03_a1_rehearsal_publisher',
 operatorKeySha256:remoteKeyFingerprint(operator.publicKey),providerKeySha256:remoteKeyFingerprint(provider.publicKey),
 authorityId:'fixture',providerId:'fixture',isolationProfile:hash('isolation')};
const policySha=hash(json(policy));
const database='fixture_'+randomUUID().replaceAll('-','');
const combined=connected ? require('./connected-fixture.cjs').createConnectedFixture({custodianKeys:operator,policySha,
    start:day-5000,expires:day+800000,template,dbName:database}) : undefined;
const manifest=combined?.digest ?? hash('fixture');
const pins={manifest,image,generation,etag:'fixture',creator:'fixture',taskSha:hash(json(template)),validFrom:day-10000,expires:day+800000};
const config={ackDrill:true,a1ManifestSha256:manifest,publicKeyPem:operatorPublicPem,storageId:attempt,writerBotId:365019426};
const preview=previewProtectedRehearsalApproval(connected?'viveca-walton':'rehearsal-custodian',config,new Date(day-5000));
const approval={payload:preview.payload,signatureBase64:sign(null,Buffer.from(preview.signingBytesBase64,'base64'),operator.privateKey).toString('base64')};
const file=buildProtectedRehearsalFile(approval,read('pbos/production-runtime/tests/fixtures/mission-001-reviewed-input.md'),config);
const packageBytes=combined?.packageBytes ?? Buffer.from(json(file)), packageSha=hash(packageBytes);
if(connected) assert.equal(json(file), packageBytes.toString('utf8'));
const trust={authorityId:'fixture',providerId:'fixture',publicKey:provider.publicKey,isolationProfile:hash('isolation')};
const rule={policySha,issued:day-6000,expires:day+800000};
const bucket='pbos-genesis-staging-mb03-rehearsal',evidencePrefix='rehearsals/'+attempt+'/evidence';
const payload={schema:'mb03.a1.rule.v1',attempt,...rule,bucket,evidencePrefix,job,authority:trust.authorityId,provider:trust.providerId,
   providerKey:remoteKeyFingerprint(trust.publicKey),isolationProfile:trust.isolationProfile,operation:'objects.insert/media',ifGenerationMatch:'0',limit:1};
rule.signature=sign(null,a1SigningBytes('reviewer',payload),reviewer.privateKey).toString('hex');

assert(['success','connected-hosts','publisher-host','expired-token','withdraw-after-post','provider-denied','lost-response','revoke-during-token','stale-fence','wrong-digest'].includes(scenario));
const host=process.env.PGHOST;
assert(host?.startsWith('/') && !process.env.PGSERVICE);
const admin=new Client({host,database:'postgres'});
const connections=[];
async function connect(){
 const client=new Client({host,database});
 await client.connect(); connections.push(client); return client;
}
async function preparePublisher(db,runtime,publisher){
    const files={
      'approval.json':json({manifest,rule,policy}), 'package.json':packageBytes,
      'operator-public.pem':operatorPublicPem, 'provider-public.pem':provider.publicKey.export({type:'spki',format:'pem'}),
      'validator.pem':validator.privateKey.export({type:'pkcs8',format:'pem'})
    };
    const load=(updates={})=>loadPublisherContext(name=>Buffer.from((({...files,...updates})[name])));
    assert.throws(()=>load({'approval.json':json({manifest,rule,policy:{...policy,writerPrincipal:publisherPrincipal}})}),/POLICY/);
    assert.throws(()=>load({'validator.pem':operator.privateKey.export({type:'pkcs8',format:'pem'})}),/VALIDATOR_IDENTITY/);
    const mount=load(), calls={iam:0,sts:0};
    const identity=async(input,options)=>{
      const url=new URL(String(input)), headers={'Metadata-Flavor':'Google'};
      if(url.hostname==='metadata.google.internal'){
        if(url.pathname.endsWith('/email')) return new Response(publisherPrincipal,{headers});
        if(url.pathname.endsWith('/project-id')) return new Response('pbos-genesis-staging',{headers});
        assert(url.pathname.endsWith('/token'));
        return Response.json({access_token:'workload',expires_in:3599,token_type:'Bearer'},{headers});
      }
      if (url.hostname==='storage.googleapis.com') return global.fetch(url,options);
      const data=url.hostname==='sts.googleapis.com' ? Object.fromEntries(new URLSearchParams(options.body)) : JSON.parse(options.body);
      if(url.hostname==='iamcredentials.googleapis.com'){
        ++calls.iam;
        assert(url.pathname.endsWith(writerPrincipal+':generateAccessToken'));
        return Response.json({accessToken:'writer',expireTime:new Date(Date.now()+20000).toISOString()});
      }
      ++calls.sts; assert.equal(url.href,'https://sts.googleapis.com/v1/token');
      assert.equal(data.subject_token,'writer');
      const candidate=(await db.query('SELECT digest FROM mb03_a1.evidence')).rows[0].digest;
      assert.equal(JSON.parse(data.options).accessBoundary.accessBoundaryRules[0].availabilityCondition.expression,
        "resource.name == 'projects/_/buckets/"+bucket+"/objects/"+evidencePrefix+"/"+candidate+"'");
      return Response.json({access_token:'exact-child',issued_token_type:'urn:ietf:params:oauth:token-type:access_token',token_type:'Bearer',expires_in:18});
    };
    await assert.rejects(runPublisher(mount,runtime,identity),/DB_PRIVILEGES/);
    const task=runPublisher(mount,publisher,identity);
    task.catch(()=>{});
    // The real host must announce readiness before the launcher spends a reservation.
    for(let n=0;n<100;n++){
      const ready=(await db.query('SELECT publisher_ready_at IS NOT NULL AS ok FROM mb03_a1.admission')).rows[0].ok;
      if(ready){assert.deepEqual(calls,{iam:0,sts:0}); return {mount,calls,identity,task};}
      await Promise.race([task,new Promise(r=>setTimeout(r,20))]);
    }
    throw Error('Publisher pre-launch readiness missing');
}
async function run(){
 await admin.connect();
 assert.equal((await admin.query('SELECT inet_server_addr() AS address')).rows[0].address,null);
 await admin.query('CREATE DATABASE '+database);
 try {
 const db=await connect();
 await db.query('CREATE SCHEMA pbos_runner;'+read('infra/neon/mb03-rehearsal-clean-bootstrap.sql').match(/CREATE TABLE pbos_runner.execution_lease [^;]+;/)[0]);
 for(const f of ['infra/neon/mb03-fenced-execution-lease.sql','infra/neon/mb03-durable-mission-approval-nonce.sql','scripts/mb03_review/storage-slots.sql','scripts/mb03_review/test_slots.sql','scripts/mb03_review/a1/reservation.sql']) await db.query(read(f));
 console.log('PASS PostgreSQL schemas and legacy slot tests');
 if (!connected) await db.query('INSERT INTO mb03_a1.admission(attempt,manifest,package_sha,release_digest,job_generation,valid_from,expires,policy_sha,writer_ref,sandbox_ref) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',[attempt,manifest,packageSha,image.split('@')[1],generation,iso(-5000),iso(800000),policySha,'projects/pbos-genesis-staging/secrets/mb03-rehearsal-writer-grant/versions/12','projects/pbos-genesis-staging/secrets/mb03-rehearsal-vercel-token/versions/12']);
 const runtime=await connect(), other=await connect(), publisher=await connect();
 await db.query(`CREATE ROLE ${database} NOLOGIN;
 CREATE ROLE ${database}_publisher NOLOGIN;
 CREATE ROLE ${database}_reader NOLOGIN;
 GRANT USAGE ON SCHEMA mb03_a1 TO ${database}_reader;
 GRANT EXECUTE ON FUNCTION mb03_a1.review_evidence(text,text) TO ${database}_reader;
 GRANT USAGE ON SCHEMA mb03_a1 TO ${database}_publisher;
 GRANT EXECUTE ON FUNCTION mb03_a1.publisher_ready(text),mb03_a1.publisher_context(text,text,text),mb03_a1.archive_response(uuid,text,text),mb03_a1.claim_bytes(text,text,text),mb03_a1.begin_upload(uuid,text),mb03_a1.complete_bytes(uuid,text,text) TO ${database}_publisher;
 GRANT USAGE ON SCHEMA mb03_a1,pbos_runner TO ${database};
 GRANT EXECUTE ON FUNCTION mb03_a1.runtime_credentials(uuid,text),mb03_a1.binding_status(uuid,text,text),mb03_a1.enter_once(uuid,text,text,text),mb03_a1.entry_current(uuid,text,text,text,uuid),mb03_a1.worker_current(uuid,text,text,text,uuid,uuid,bigint),mb03_a1.submit_bytes(uuid,uuid,bigint,text),mb03_a1.delivery(uuid,text) TO ${database};
 GRANT SELECT,INSERT,UPDATE ON pbos_runner.execution_lease TO ${database};
 GRANT SELECT(nonce),INSERT ON pbos_runner.mission_approval_nonce TO ${database};`);
 for(const c of [runtime,other]) await c.query('SET ROLE '+database);
 await publisher.query('SET ROLE '+database+'_publisher');
 await assert.rejects(publisher.query('SELECT * FROM mb03_a1.evidence'),/permission denied/);
 await assert.rejects(runtime.query('SELECT * FROM mb03_a1.admission'),/permission denied/);
 await assert.rejects(runtime.query("SELECT * FROM mb03_a1.claim_bytes('a','b','c')"),/permission denied/);
 const input={attempt,manifest,packageSha,execution,expiresAt:approval.payload.expiresAt};
 let warmPublisher;
 if(connected) {
   await combined.admit(db,connect);
   warmPublisher=await preparePublisher(db,runtime,publisher);
   await combined.startAndBind(db);
 } else {
   const launcher={db,approved:async()=>pins};
   let starts=0;
   const launch=async(name,opts)=>{assert.equal(name,parent+'/jobs/'+job);assert.deepEqual(opts,{etag:pins.etag});starts++;return {name:parent+'/operations/fixture'}};
   await assert.rejects(reserveAndStart(launcher,launch));
   assert.equal(starts,0);
   assert.equal((await db.query('SELECT mb03_a1.observer_ready($1) AS ok',[manifest])).rows[0].ok,true);
   await assert.rejects(reserveAndStart(launcher,launch));
   warmPublisher=hostedPublisher ? await preparePublisher(db,runtime,publisher) : undefined;
   if(!warmPublisher) assert.equal((await publisher.query('SELECT mb03_a1.publisher_ready($1) AS ok',[manifest])).rows[0].ok,true);
   const ref=await reserveAndStart(launcher,launch);
   await assert.rejects(reserveAndStart(launcher,launch));
   assert.equal(starts,1);
   const live={name:parent+'/jobs/'+job+'/executions/'+execution,uid:randomUUID(),job,creator:'fixture',createTime:new Date().toISOString(),taskCount:1,parallelism:1,template};
   const readback={operation:async name=>({name,metadata:{...live,'@type':'type.googleapis.com/google.cloud.run.v2.Execution'}}),execution:async()=>live};
   assert.equal(await observeAndBind(launcher,ref,{operation:async name=>({name})}),'pending');
   await assert.rejects(observeAndBind(launcher,ref,{...readback,execution:async()=>({...live,taskCount:2})}));
   assert.equal(await observeAndBind(launcher,ref,readback),'bound');
   await assert.rejects(observeAndBind(launcher,ref,readback));
 }
 await assert.rejects(enterMission001(runtime,{...input,packageSha:hash('wrong')}),/BINDING_DENIED/);
 await assert.rejects(enterMission001(runtime,{...input,manifest:hash('wrong')}),/BINDING_DENIED/);
 const race=await Promise.allSettled([runtime,other].map(c=>enterMission001(c,input)));
 const entries=race.filter(x=>x.status==='fulfilled');
 if(!entries.length) throw race[0].reason;
 assert.equal(entries.length,1);
 const entry=entries[0].value;
 console.log('PASS restricted role, dispatch replay, observer drift, single entry under contention');
 await delivery(db,runtime,entry,publisher,warmPublisher);
 } finally {
 await Promise.all(connections.map(c=>c.end()));
 await admin.query('DROP DATABASE '+database);
 await admin.query('DROP ROLE IF EXISTS '+[database,database+'_publisher',database+'_reader',...(combined?.createdRoles ?? [])].join(','));
 await admin.end();
 }
}
run().catch(e=>{console.error(e);process.exitCode=1});

async function delivery(db,runtime,entry,publisher,warmPublisher){
 const leases=new NeonFencedLeaseProvider(runtime), ledger=new NeonMissionApprovalNonceLedger(runtime);
 const guarded=entry.guard({acquireFencedLease:leases.acquire.bind(leases),assertFencedLease:leases.assert.bind(leases),
  recordApprovalNonce:ledger.consume.bind(ledger)});
 const resource='pbos:mission:sgwalton87/playbook-platform:MB03-MISSION-001:rehearsal:'+attempt;
 const lease=await guarded.acquireFencedLease(resource,randomUUID());
 const nonceArgs=[attempt,file.mission.missionId,file.mission.repository,approval.payload.expiresAt];
 assert(!await guarded.recordApprovalNonce(attempt,"MB03-MISSION-002",file.mission.repository,approval.payload.expiresAt));
 assert(await guarded.recordApprovalNonce(...nonceArgs));
 assert(await entry.workerCurrent());
 assert.equal(await guarded.recordApprovalNonce(...nonceArgs),false);
 const binding={authorityId:trust.authorityId,fence:lease.ownerId,approvalDigest:hash(approval.signatureBase64),mission:file.mission,deadline:iso(60000)};
 const identity={bindingDigest:hash(json(binding)),providerId:trust.providerId,sandboxId:'fixture'};
 if (connected) await combined.mutate(entry,identity.bindingDigest,randomUUID(),lease.ownerId,binding.approvalDigest,approval.payload.scopeDigest);
 const signed=(domain,fields)=>{const payload={...identity,...fields};return {payload,signature:sign(null,evidenceSignatureInput(domain,payload),provider.privateKey).toString('hex')}};
 const outputs=[{path:file.scope.path,digest:file.scope.contentSha256}];
 const value={schema:'pbos.mb03.hosted-remote-worker.v1',binding,manifest:outputs,
   provision:signed(REMOTE_PROVISION_DOMAIN,{isolationProfile:trust.isolationProfile,issuedAt:hostedPublisher ? new Date().toISOString() : iso(-1000),expiresAt:iso(50000),credentialExpiresAt:iso(45000)}),
   receipt:signed(REMOTE_RETURN_DOMAIN,{completedAt:hostedPublisher ? new Date().toISOString() : iso(-500),status:'SUCCEEDED',outputsDigest:hash(json(outputs))}),
   disposal:signed(REMOTE_DISPOSAL_DOMAIN,{disposedAt:hostedPublisher ? new Date().toISOString() : iso(-100),status:'STOPPED_AND_REVOKED'})};
 let posts=0, delivered;
 const port=process.env.MB03_TEST_GCS_PORT;
 const send=global.fetch;
 const origin='http://127.0.0.1:'+port;
 if(port){
   assert.match(port,/^[1-9][0-9]{3,4}$/);
   assert.equal(scenario,'success');
   const created=await send(origin+'/storage/v1/b',{method:'POST',redirect:'error',
     headers:{'content-type':'application/json'},body:json({name:bucket})});
   assert.equal(created.status,200);
 }
 global.fetch=async(url,req)=>{
   posts++;
   assert.equal(req.method,'POST');assert.equal(url.origin,'https://storage.googleapis.com');
   assert.equal(url.pathname,'/upload/storage/v1/b/'+bucket+'/o');
   assert.equal(url.searchParams.get('ifGenerationMatch'),'0');
   delivered=hash(req.body);
   const name=evidencePrefix+'/'+delivered;
   assert.equal(url.searchParams.get('name'),name);
   assert.deepEqual(JSON.parse(req.body).value,value);
   if(scenario==='publisher-host') assert.equal(req.headers.authorization,'Bearer exact-child');
   const md5Hash=createHash('md5').update(req.body).digest('base64');
   assert.equal(req.headers['content-md5'],md5Hash);
   if(port){
     const response=await send(origin+url.pathname+url.search,{...req,headers:{'content-type':'application/json','content-md5':md5Hash}});
     const stored=await send(origin+'/storage/v1/b/'+bucket+'/o/'+encodeURIComponent(name)+'?alt=media',{redirect:'error'});
     assert.equal(stored.status,200);
     assert.equal(await stored.text(),req.body);
     console.log('PASS loopback POST and byte-for-byte GET',response.status,delivered);
     return response;
   }
   if(scenario==='withdraw-after-post') await db.query('SELECT mb03_a1.revoke_attempt($1::uuid)',[attempt]);
   if(scenario==='lost-response') throw Error('synthetic lost response');
   if(scenario==='provider-denied') return Response.json({error:{message:'sensitive-staging-error'}},
     {status:403,headers:{'x-guploader-uploadid':'test-correlation','set-cookie':'unexpected'}});
   if(scenario==='wrong-digest') return Response.json({bucket,name,generation:'333',size:String(Buffer.byteLength(req.body)),md5Hash:'changed'});
   return Response.json({bucket,name,generation:'333',size:String(Buffer.byteLength(req.body)),md5Hash});
 };
 const service={db:publisher,upload:global.fetch,manifest,execution,executionStartedAt:day-2000,packageBytes,operatorPublicPem,trust,rule,
  authorize:async(m,p,e,h)=>m===manifest && p===packageSha && e===execution && h===rule.policySha,
  sign:async b=>sign(null,b,validator.privateKey).toString('hex'),retain:async (record,ticket,digest)=>{
    const original=JSON.parse(record);
    if(scenario==='provider-denied') {
      assert.equal(original.status,403);
      assert.equal(original.headers['x-guploader-uploadid'],'test-correlation');
      assert.equal(original.bodyBase64,undefined);
      assert(!record.includes('sensitive-staging-error'));assert(!record.includes('set-cookie'));
    } else if(scenario!=='wrong-digest') assert.equal(original.metadata.name,evidencePrefix+'/'+digest);
    const sql='SELECT mb03_a1.archive_response($1::uuid,$2::text,$3::text) AS reference';
    const stored=await publisher.query(sql,[ticket,digest,record]);
    assert.equal((await publisher.query(sql,[ticket,digest,record])).rows[0].reference,null);
    return stored.rows[0].reference;
  },token:async(digest,deadline)=>{
    assert.match(digest,/^[0-9a-f]{64}$/);
    if(scenario==='revoke-during-token') await db.query('SELECT mb03_a1.revoke_attempt($1::uuid)',[attempt]);
    if(scenario==='stale-fence') await db.query('UPDATE pbos_runner.execution_lease SET fencing_token=fencing_token+1');
    return {value:'fixture',expires:scenario==='expired-token' ? Date.now()-1 : deadline};
  }};
 assert.throws(()=>entry.evidenceGeneration(hash('unacknowledged')),/A1_DELIVERY_UNVERIFIED/);
 const retained=entry.preserve(value);
 retained.catch(()=>{});
 try {
  for(let i=0;i<50;i++){
   if((await db.query('SELECT 1 FROM mb03_a1.evidence')).rowCount)break;
   await new Promise(r=>setTimeout(r,20));
  }
  await assert.rejects(publishOne({...service,rule:{...rule,signature:'0'.repeat(128)}}));
  await assert.rejects(publishOne({...service,authorize:async()=>false}));
  if(scenario!=='success' && !hostedPublisher){
   await assert.rejects(publishOne(service),scenario==='lost-response'?/A1_GCS_SUBMISSION_OUTCOME_UNKNOWN/:
     scenario==='provider-denied'?/A1_GCS_UPLOAD_HTTP_403/:scenario==='wrong-digest'?/A1_GCS_RECEIPT_MISMATCH/:/A1_PUBLISHER_DENIED/);
   assert.equal(await publishOne(service),null);
   assert.equal(posts,['lost-response','provider-denied','wrong-digest','withdraw-after-post'].includes(scenario)?1:0);
   const row=(await db.query('SELECT receipt,provider_record,digest FROM mb03_a1.evidence')).rows[0];
   assert.equal(row.receipt,null);
   assert.equal(typeof row.provider_record==='string',['provider-denied','wrong-digest','withdraw-after-post'].includes(scenario));
   await db.query('SELECT mb03_a1.revoke_attempt($1::uuid)',[attempt]);
   await assert.rejects(retained,/A1_DELIVERY_DENIED/);
   const reader=await connect();
   await reader.query('SET ROLE '+database+'_reader');
   await assert.rejects(reader.query('SELECT claim FROM mb03_a1.evidence'),/permission denied/);
   const receipt=await reader.query('SELECT * FROM mb03_a1.review_evidence($1,$2)',[manifest,row.digest]);
   assert.equal(receipt.rowCount,1);
   assert(Object.keys(receipt.rows[0]).every(k=>!['claim','entry_id','reservation','ticket'].includes(k)));
   assert.equal(receipt.rows[0].receipt,null);
   assert.equal(receipt.rows[0].provider_record,row.provider_record);
   assert.equal(receipt.rows[0].manifest,manifest);
   assert.equal(receipt.rows[0].digest,row.digest);
   assert.match(receipt.rows[0].writer_ref,/\/versions\/[1-9]\d*$/);
   assert.match(receipt.rows[0].sandbox_ref,/\/versions\/[1-9]\d*$/);
   assert(receipt.rows[0].revoked_at);
   console.log('PASS',scenario,'posts',posts,'no receipt or replay; independent private read after revocation');
   return;
  }
  let result;
  if(hostedPublisher){
    const {mount, calls, identity, task}=warmPublisher;
    result=await task;
    await assert.rejects(runPublisher(mount,publisher,identity),/A1_PUBLISHER_SPENT/);
    assert.deepEqual(calls,{iam:1,sts:1});
    console.log('PASS independent publisher host, restricted login, digest-specific STS credential, private archive, no replay (provider simulated)');
  } else result=await publishOne(service);
  assert.ok(result);
  assert.equal(result,await retained);assert.equal(result,delivered);
  const savedReceipt=JSON.parse((await db.query('SELECT receipt FROM mb03_a1.evidence')).rows[0].receipt);
  assert.equal(entry.evidenceGeneration(result),savedReceipt.generation);
  assert.throws(()=>entry.evidenceGeneration(hash('other artifact')),/A1_DELIVERY_UNVERIFIED/);
  assert.equal(await publishOne(service),null);
  await assert.rejects(entry.preserve(value));
  assert.equal(posts,1);
  console.log('PASS nonce replay, signed output, digest target, storage response, signed receipt, replay suppression');
 } finally {
  await db.query('SELECT mb03_a1.revoke_attempt($1::uuid)',[attempt]);
  await retained.catch(()=>{});
  assert.equal(await entry.current(),false);
  assert.equal(await guarded.assertFencedLease(lease),false);
  if(scenario==='stale-fence') {
    await assert.rejects(leases.release(lease),/release was not confirmed/);
    assert.equal((await db.query('SELECT expires_at>clock_timestamp() AS valid FROM pbos_runner.execution_lease')).rows[0].valid,true);
  }
  else await leases.release(lease);
 }
 console.log('PASS revocation with lease cleanup');
}
