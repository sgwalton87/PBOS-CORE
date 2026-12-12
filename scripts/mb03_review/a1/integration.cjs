// Run only with a disposable Unix-socket PostgreSQL cluster. No external requests.
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {generateKeyPairSync, sign, randomUUID, createHash} = require('node:crypto');
const {Client} = require('pg');
const {reserveAndStart,observeAndBind} = require('./observer.ts');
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
const manifest=hash('fixture'), generation='26', image='fixture@sha256:'+hash('controller');
const day=Date.now(), iso=n=>new Date(day+n).toISOString();
const template={maxRetries:0,serviceAccount:'pbos-mb03-playbook-codex@pbos-genesis-staging.iam.gserviceaccount.com',containers:[{image}]};
const pins={manifest,image,generation,etag:'fixture',creator:'fixture',taskSha:hash(json(template)),validFrom:day-10000,expires:day+800000};
const keys=()=>generateKeyPairSync('ed25519');
const reviewer=keys(),validator=keys(),operator=keys(),provider=keys();
const root=(pair,owner)=>({owner,publicKey:Buffer.from(pair.publicKey.export({format:'jwk'}).x,'base64url').toString('hex'),validFrom:iso(-30000),validUntil:iso(1200000)});
assert.deepEqual(roots.keys,{});
roots.keys={reviewer:root(reviewer,'github:359396399'),validator:root(validator,'fixture')};
Object.assign(process.env,{CLOUD_RUN_JOB:job,CLOUD_RUN_EXECUTION:execution,PBOS_REHEARSAL_STORAGE_ID:attempt});
const operatorPublicPem=operator.publicKey.export({type:'spki',format:'pem'});
const config={ackDrill:true,publicKeyPem:operatorPublicPem,storageId:attempt,writerBotId:365019426};
const preview=previewProtectedRehearsalApproval('rehearsal-custodian',config,new Date(day-5000));
const approval={payload:preview.payload,signatureBase64:sign(null,Buffer.from(preview.signingBytesBase64,'base64'),operator.privateKey).toString('base64')};
const file=buildProtectedRehearsalFile(approval,read('pbos/production-runtime/tests/fixtures/mission-001-reviewed-input.md'),config);
const packageBytes=Buffer.from(json(file)), packageSha=hash(packageBytes);
const scenario=process.argv[2] || 'success';
assert(['success','lost-response','revoke-during-token','stale-fence','wrong-digest'].includes(scenario));
const host=process.env.PGHOST;
assert(host?.startsWith('/') && !process.env.PGSERVICE);
const database='fixture_'+randomUUID().replaceAll('-','');
const admin=new Client({host,database:'postgres'});
const connections=[];
async function connect(){
 const client=new Client({host,database});
 await client.connect(); connections.push(client); return client;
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
 await db.query('INSERT INTO mb03_a1.admission(attempt,manifest,package_sha,release_digest,job_generation,valid_from,expires) VALUES($1,$2,$3,$4,$5,$6,$7)',[attempt,manifest,packageSha,image.split('@')[1],generation,iso(-5000),iso(800000)]);
 const runtime=await connect(), other=await connect(), publisher=await connect();
 await db.query(`CREATE ROLE ${database} NOLOGIN;
 CREATE ROLE ${database}_publisher NOLOGIN;
 GRANT USAGE ON SCHEMA mb03_a1 TO ${database}_publisher;
 GRANT EXECUTE ON FUNCTION mb03_a1.claim_bytes(text,text,text),mb03_a1.begin_upload(uuid,text),mb03_a1.complete_bytes(uuid,text,text) TO ${database}_publisher;
 GRANT USAGE ON SCHEMA mb03_a1,pbos_runner TO ${database};
 GRANT EXECUTE ON FUNCTION mb03_a1.binding_status(uuid,text,text),mb03_a1.enter_once(uuid,text,text,text),mb03_a1.entry_current(uuid,text,text,text,uuid),mb03_a1.submit_bytes(uuid,uuid,bigint,text),mb03_a1.delivery(uuid,text) TO ${database};
 GRANT SELECT,INSERT,UPDATE ON pbos_runner.execution_lease TO ${database};
 GRANT SELECT(nonce),INSERT ON pbos_runner.mission_approval_nonce TO ${database};`);
 for(const c of [runtime,other]) await c.query('SET ROLE '+database);
 await publisher.query('SET ROLE '+database+'_publisher');
 await assert.rejects(publisher.query('SELECT * FROM mb03_a1.evidence'),/permission denied/);
 await assert.rejects(runtime.query('SELECT * FROM mb03_a1.admission'),/permission denied/);
 await assert.rejects(runtime.query("SELECT * FROM mb03_a1.claim_bytes('a','b','c')"),/permission denied/);
 const launcher={db,approved:async()=>pins};
 let starts=0;
 const launch=async(name,opts)=>{assert.equal(name,parent+'/jobs/'+job);assert.deepEqual(opts,{etag:pins.etag});starts++;return {name:parent+'/operations/fixture'}};
 const ref=await reserveAndStart(launcher,launch);
 await assert.rejects(reserveAndStart(launcher,launch));
 assert.equal(starts,1);
 const input={attempt,manifest,packageSha,execution,expiresAt:approval.payload.expiresAt};
 await assert.rejects(enterMission001(runtime,{...input,packageSha:hash('wrong')}),/BINDING_DENIED/);
 const live={name:parent+'/jobs/'+job+'/executions/'+execution,uid:'fixture',job,creator:'fixture',createTime:iso(-2000),taskCount:1,parallelism:1,template};
 const readback={operation:async name=>({name,metadata:{...live,'@type':'type.googleapis.com/google.cloud.run.v2.Execution'}}),execution:async()=>live};
 assert.equal(await observeAndBind(launcher,ref,{operation:async name=>({name})}),'pending');
 await assert.rejects(observeAndBind(launcher,ref,{...readback,execution:async()=>({...live,taskCount:2})}));
 assert.equal(await observeAndBind(launcher,ref,readback),'bound');
 await assert.rejects(observeAndBind(launcher,ref,readback));
 const race=await Promise.allSettled([runtime,other].map(c=>enterMission001(c,input)));
 const entries=race.filter(x=>x.status==='fulfilled');
 if(!entries.length) throw race[0].reason;
 assert.equal(entries.length,1);
 const entry=entries[0].value;
 console.log('PASS restricted role, dispatch replay, observer drift, single entry under contention');
 await delivery(db,runtime,entry,publisher);
 } finally {
 await Promise.all(connections.map(c=>c.end()));
 await admin.query('DROP DATABASE '+database);
 await admin.query('DROP ROLE IF EXISTS '+database+', '+database+'_publisher');
 await admin.end();
 }
}
run().catch(e=>{console.error(e);process.exitCode=1});

async function delivery(db,runtime,entry,publisher){
 const leases=new NeonFencedLeaseProvider(runtime), ledger=new NeonMissionApprovalNonceLedger(runtime);
 const guarded=entry.guard({acquireFencedLease:leases.acquire.bind(leases),assertFencedLease:leases.assert.bind(leases),
  recordApprovalNonce:ledger.consume.bind(ledger)});
 const resource='pbos:mission:sgwalton87/playbook-platform:MB03-MISSION-001:rehearsal:'+attempt;
 const lease=await guarded.acquireFencedLease(resource,randomUUID());
 assert(await entry.workerCurrent());
 const nonceArgs=[attempt,file.mission.missionId,file.mission.repository,approval.payload.expiresAt];
 assert(await guarded.recordApprovalNonce(...nonceArgs));
 assert.equal(await guarded.recordApprovalNonce(...nonceArgs),false);
 const trust={authorityId:'fixture',providerId:'fixture',publicKey:provider.publicKey,isolationProfile:hash('isolation')};
 const binding={authorityId:trust.authorityId,fence:lease.ownerId,approvalDigest:hash(approval.signatureBase64),mission:file.mission,deadline:iso(60000)};
 const identity={bindingDigest:hash(json(binding)),providerId:trust.providerId,sandboxId:'fixture'};
 const signed=(domain,fields)=>{const payload={...identity,...fields};return {payload,signature:sign(null,evidenceSignatureInput(domain,payload),provider.privateKey).toString('hex')}};
 const outputs=[{path:file.scope.path,digest:file.scope.contentSha256}];
 const value={schema:'pbos.mb03.hosted-remote-worker.v1',binding,manifest:outputs,
   provision:signed(REMOTE_PROVISION_DOMAIN,{isolationProfile:trust.isolationProfile,issuedAt:iso(-1000),expiresAt:iso(50000),credentialExpiresAt:iso(45000)}),
   receipt:signed(REMOTE_RETURN_DOMAIN,{completedAt:iso(-500),status:'SUCCEEDED',outputsDigest:hash(json(outputs))}),
   disposal:signed(REMOTE_DISPOSAL_DOMAIN,{disposedAt:iso(-100),status:'STOPPED_AND_REVOKED'})};
 const rule={policySha:hash('policy'),issued:day-6000,expires:day+800000};
 const bucket='pbos-genesis-staging-mb03-rehearsal',evidencePrefix='rehearsals/'+attempt+'/evidence';
 const payload={schema:'mb03.a1.rule.v1',attempt,...rule,bucket,evidencePrefix,job,authority:trust.authorityId,provider:trust.providerId,
   providerKey:remoteKeyFingerprint(trust.publicKey),isolationProfile:trust.isolationProfile,operation:'objects.insert/media',ifGenerationMatch:'0',limit:1};
 rule.signature=sign(null,a1SigningBytes('reviewer',payload),reviewer.privateKey).toString('hex');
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
   if(scenario==='lost-response') throw Error('synthetic lost response');
   if(scenario==='wrong-digest') return Response.json({bucket,name,generation:'333',size:String(Buffer.byteLength(req.body)),md5Hash:'changed'});
   return Response.json({bucket,name,generation:'333',size:String(Buffer.byteLength(req.body)),md5Hash});
 };
 const service={db:publisher,manifest,execution,executionStartedAt:day-2000,packageBytes,operatorPublicPem,trust,rule,
  authorize:async(m,p,e,h)=>m===manifest && p===packageSha && e===execution && h===rule.policySha,
  sign:async b=>sign(null,b,validator.privateKey).toString('hex'),retain:async r=>hash(await r.text()),token:async()=>{
    if(scenario==='revoke-during-token') await db.query('SELECT mb03_a1.revoke_attempt($1::uuid)',[attempt]);
    if(scenario==='stale-fence') await db.query('UPDATE pbos_runner.execution_lease SET fencing_token=fencing_token+1');
    return 'fixture';
  }};
 const retained=entry.preserve(value);
 retained.catch(()=>{});
 try {
  for(let i=0;i<50;i++){
   if((await db.query('SELECT 1 FROM mb03_a1.evidence')).rowCount)break;
   await new Promise(r=>setTimeout(r,20));
  }
  await assert.rejects(publishOne({...service,rule:{...rule,signature:'0'.repeat(128)}}));
  await assert.rejects(publishOne({...service,authorize:async()=>false}));
  if(scenario!=='success'){
   await assert.rejects(publishOne(service),scenario==='lost-response'?/synthetic lost response/:/A1_PUBLISHER_DENIED/);
   assert.equal(await publishOne(service),null);
   assert.equal(posts,['lost-response','wrong-digest'].includes(scenario)?1:0);
   assert.equal((await db.query('SELECT receipt FROM mb03_a1.evidence')).rows[0].receipt,null);
   await db.query('SELECT mb03_a1.revoke_attempt($1::uuid)',[attempt]);
   await assert.rejects(retained,/A1_DELIVERY_DENIED/);
   console.log('PASS',scenario,'posts',posts,'no receipt or replay');
   return;
  }
  const result=await publishOne(service);
  assert.ok(result);
  assert.equal(result,await retained);assert.equal(result,delivered);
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
