// Use a disposable local PostgreSQL installation with pg available to Node.
// Arguments are a Playbook checkout and a PostgreSQL binary directory. No external database is accepted.
const {Client}=require('pg'),assert=require('node:assert/strict'),fs=require('node:fs');
const {execFileSync}=require('node:child_process');
const {resolve,join}=require('node:path');
const {tmpdir}=require('node:os');
assert(process.argv[2] && process.argv[3]);
const bin=resolve(process.argv[3]),root=resolve(process.argv[2]);
const dir=fs.mkdtempSync(join(tmpdir(),'pbos-race-'));
const cluster=join(dir,'data');
const run=(name,args)=>execFileSync(join(bin,name),args,{cwd:dir,encoding:'utf8'});
const stop=()=>run('pg_ctl',['-D',cluster,'-m','fast','stop']);
const sql=n=>fs.readFileSync(join(root,'supabase/migrations',n+'.sql'),'utf8');
const client=()=>new Client({host:dir,user:'isolated',database:'postgres',port:5432,ssl:false,statement_timeout:10000});
const [a,b,c]=[client(),client(),client()];
const uuid=()=>crypto.randomUUID(),owner=uuid(),key=uuid();
(async()=>{
 run('initdb',['-D',cluster,'-U','isolated','--no-locale','-E','UTF8','-A','trust']);
 run('pg_ctl',['-D',cluster,'-o',`-k ${dir} -h ''`,'-l',join(dir,'postgres.log'),'start']);
 process.once('exit',stop);
 await Promise.all([a.connect(),b.connect(),c.connect()]);
 await a.query(`create role anon; create role authenticated; create schema auth; create schema private;
 grant usage on schema auth,private to authenticated;
 create function auth.uid() returns uuid language sql as $$ select '${owner}'::uuid $$;
 create table public.profiles(id uuid primary key,role text,profile_mode text,onboarding_data jsonb);
 insert into public.profiles values ('${owner}','scholar',null,'{}');
 grant select, update(onboarding_data) on public.profiles to authenticated;
 alter table public.profiles enable row level security;
 create policy owner_only on public.profiles using(id=auth.uid()) with check(id=auth.uid());`);
 await a.query(sql('20261214230000_confirm_profile_changes'));
 for(const x of [b,c]) await x.query('set role authenticated');
 const edit=(x,id,value)=>x.query("select public.confirm_profile_changes($1,null,$2,'role',$3,true) result",
   [owner,id,{onboarding_data:{name:value}}]);
 const trySave=(actor,patch,consent)=>c.query("select public.confirm_profile_changes($1,null,$2,'role',$3,$4)",
   [actor,uuid(),patch,consent]);
 for (const consent of [false,null]) {
   await assert.rejects(trySave(owner,{onboarding_data:{}},consent),{code:'22023'});
 }
 await assert.rejects(trySave(uuid(),{onboarding_data:{}},true),{code:'42501'});
 await assert.rejects(trySave(owner,{onboarding_data:[],role:'admin'},true),{code:'22023'});
 await assert.rejects(trySave(owner,{onboarding_data:{},role:'admin'},true),{code:'22023'});
 assert.deepEqual((await a.query('select role,onboarding_data,editor_revision from profiles')).rows,
   [{role:'scholar',onboarding_data:{},editor_revision:null}]);
 assert.equal((await a.query('select count(*) from private.profile_edit_receipts')).rows[0].count,'0');
 console.log('False and null consent, wrong owner, malformed answers and restricted field rejected. No writes.');
 await b.query('begin');
 const first=(await edit(b,key,'First')).rows[0].result;
 assert.ok(first.saved && first.revision);
 const pending=edit(c,uuid(),'Second').then(()=>null,e=>e.message);
 await a.query('select pg_sleep(0.15)');
 const blocked=(await a.query('select cardinality(pg_blocking_pids($1)) n',[c.processID])).rows[0].n;
 await b.query('commit');
 assert.ok(blocked>0);
 assert.equal(await pending,'Profile changed');
 assert.deepEqual((await edit(c,key,'First')).rows[0].result,first);
 await assert.rejects(edit(c,key,'Other'),/Conflicting retry/);
 assert.deepEqual((await c.query('select onboarding_data from profiles')).rows,[{onboarding_data:{name:'First'}}]);
 assert.equal((await a.query('select count(*) from private.profile_edit_receipts')).rows[0].count,'1');
 const fresh=client();
 await fresh.connect();
 try {
   await fresh.query('set role authenticated');
   assert.deepEqual((await fresh.query('select onboarding_data,editor_revision from profiles')).rows,
     [{onboarding_data:{name:'First'},editor_revision:first.revision}]);
   assert.deepEqual((await edit(fresh,key,'First')).rows[0].result,first);
   assert.equal((await fresh.query('select count(*) from private.profile_edit_receipts')).rows[0].count,'1');
   console.log('New connection confirmed original answers and revision. Replay still returned one receipt.');
 } finally {await fresh.end();}
 console.log((await a.query('show server_version')).rows,'Competing edit blocked then rejected. Original retained. One receipt after replay. Changed retry rejected.');
})().catch(e=>{console.error(e.message);process.exitCode=1}).finally(()=>Promise.all([a.end(),b.end(),c.end()]));
