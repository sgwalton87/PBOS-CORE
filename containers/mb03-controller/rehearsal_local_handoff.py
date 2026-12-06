from custody import *

from contextlib import suppress

# The generated private setup directory supplies custody, decisions and adapters.
# start_setup.py validates the owner/reviewer comments before entering this helper.
from rehearsal_receipt_storage import RetirementReserve, publish as publish_receipt
PACKET = HERE / 'replacement.json'
review = json.loads(PACKET.read_bytes())['verification']
HASH = json.loads((HERE / 'local-owner-setup.json').read_bytes())['replacementSha256']
DRILL = review['attemptNonce']
refs = review['credentialVersions']
writer_ref = refs['PBOS_REHEARSAL_WRITER_GRANT_JSON']
VERSION = writer_ref.rsplit('/', 1)[-1]
need(VERSION.isdigit() and str(int(VERSION)) == VERSION and int(VERSION) > 0
     and writer_ref == 'projects/211508256780/secrets/'+WRITER+'/versions/'+VERSION
     and refs['PBOS_VERCEL_SANDBOX_TOKEN'] == 'projects/211508256780/secrets/'+VERCEL+'/versions/'+VERSION,
     'Unexpected numbered rehearsal credentials')
reserve = RetirementReserve(HERE)
RUNHOST='us-west1-run.googleapis.com'
JOB='/apis/run.googleapis.com/v1/namespaces/211508256780/jobs/pbos-mb03-playbook-rehearsal'
sys.path.insert(0,str(CORE))
from rehearsal_readiness import update_baseline, require_matching_job_spec
from rehearsal_gate import digest
start=0
vt=gt=vid=None
versions={}
deadline=0
def event(s):
    print(datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='seconds'),s,flush=True)
def checked_baseline(auth):
    export=successful(call(RUNHOST,JOB,'GET',auth),'Cloud Run baseline')
    packet=json.loads(PACKET.read_text())
    observed=update_baseline(export)
    need(digest(packet['replacement'])==HASH==packet['verification']['replacementSha256'] and
         all(packet['verification'][k]==v for k,v in observed.items()),'Live baseline or exact replacement differs')
    return packet['replacement'],observed
def confirm_scope(meta,now,limit):
    expiry = meta.get('expiresAt')
    for field, expected, label in [('name', NAME, 'name'), ('projectId', PRJ, 'project ID'), ('teamId', TEAM, 'team ID')]:
        need(meta.get(field) is not None, 'Vercel inventory omitted ' + label)
        need(meta[field] == expected, 'Vercel inventory returned a different ' + label)
    need(not meta.get('revokedAt'), 'Vercel inventory reports token revoked')
    need(type(expiry) is int, 'Vercel inventory omitted a numeric expiration')
    need(expiry >= now + 600_000, 'Vercel remaining lifetime below ten minutes')
    need(expiry <= limit + 2000, 'Vercel token lifetime exceeds the one-hour bound')
def pinned_token(rows, pin, approval_ms, now):
    need(len(rows)==1, 'Expected exactly one existing authorized replacement token')
    meta=rows[0]
    need(isinstance(meta.get('id'),str) and hashlib.sha256(meta['id'].encode()).hexdigest()==pin['idSha256'],
         'Replacement inventory identity changed')
    created=meta.get('createdAt')
    need(type(created) is int and created==pin['createdAt'] and approval_ms<=created<=now, 'Replacement creation time differs')
    need(meta.get('expiresAt')==pin['expiresAt'], 'Replacement expiry changed')
    need(meta.get('kind')=='access-token' and [(s.get('type'),s.get('teamId')) for s in meta.get('scopes',[])]==[('team',TEAM)], 'Unexpected token scope or type')
    confirm_scope(meta,now,created+3600000)
    need(isinstance(meta.get('suffix'),str) and len(meta['suffix'])>=6, 'Missing token metadata')
    return meta

def grant_ok(g):
    need(g.get('permissions')==PERM and [(q.get('id'),q.get('full_name')) for q in g.get('repositories',[])]==[(RID,REPO)],'GitHub issued scope differs')
    expiry=datetime.datetime.fromisoformat(g['expires_at'].replace('Z','+00:00')).timestamp()
    need(time.time()+600<=expiry<=time.time()+3650,'GitHub writer expiry differs');return expiry
def claim_handoff():
    global start
    claimed_at=int(time.time()*1000)
    with (HERE/'started').open('x') as f:
        f.write(str(claimed_at))
    start=claimed_at

def put_version(n,raw,auth):
    check_secret(n,auth)
    payload={'payload':{'data':base64.b64encode(raw).decode()}}
    # Preserve an uncertain outcome even when the provider accepted the request before a timeout.
    with (HERE/(n+'.add-attempted')).open('x') as marker:
        marker.write(VERSION)
    row=gc(n,':addVersion','POST',payload,auth)
    expected='projects/211508256780/secrets/'+n+'/versions/'+VERSION
    actual=row.get('name','')
    need(actual==expected,'Secret version allocation mismatch; reconcile the returned allocation')
    versions[n]=VERSION
    need(row.get('state')=='ENABLED','Expected enabled credential version')
    current=gc(n,'/versions/'+VERSION,auth=auth)
    need(current.get('name')==expected and current.get('state')=='ENABLED','Secret version read-back differs')
def issue_github_grant():
    global gt
    from receipt_io import publish
    auth = jwt()
    publish(HERE/'github-issuance-attempted.json', {
        'attempt': DRILL, 'installation': INSTALL, 'repositoryId': RID,
        'requestedAt': datetime.datetime.now(datetime.timezone.utc).isoformat()
    })
    response = call('api.github.com', f'/app/installations/{INSTALL}/access_tokens',
                    'POST', auth, {'repository_ids': [RID], 'permissions': PERM})
    if response[0] in (400, 401, 403, 404, 422, 429):
        publish(HERE/'github-issuance-rejected.json', {'attempt': DRILL, 'status': response[0]})
    grant = successful(response, 'GitHub credential issuance')
    value = grant.get('token')
    need(isinstance(value,str) and len(value)>20, 'Incomplete GitHub issuance response')
    gt = value
    return grant

def mint_and_stage():
    global start,vt,gt,vid,deadline
    need(not sys.stdin.isatty(),'Use the private dialog launcher')
    # All cloud state and prior reviews must match before offering the next input.
    from setup_admission import check_before_issuance
    check_before_issuance()
    from admission_diagnostics import checking
    with checking(HERE, "credential slots, GitHub installation and Vercel project"):
        preflight()
    with checking(HERE, "final rehearsal baseline"):
        checked_baseline(gauth())
    with checking(HERE, "Vercel token name availability"):
        need(not inventory(),'Named token already exists; reconcile its immutable identity before proceeding')
    need(not sys.argv[1:], 'Unexpected setup argument')
    reserve.acquire()
    claim_handoff()
    event('Ready for one PBOS Genesis / pbos-mb03-canary token named '+NAME+' with expiration 1 Hour. Waiting for provider metadata.')
    event('Open https://vercel.com/account/settings/tokens and choose Create Token. Keep the value for the private PBOS dialog. Leave this Terminal open.')
    subprocess.run(['/usr/bin/open','https://vercel.com/account/settings/tokens'],check=False)
    until=time.monotonic()+1200
    rows=[]
    while time.monotonic()<until:
        rows=inventory()
        if rows:break
        time.sleep(3)
    need(len(rows)==1,'Expected one named token in the handoff window')
    meta=rows[0]
    created=meta.get('createdAt')
    need(type(created) is int and start-2000<=created<=int(time.time()*1000)+2000 and meta.get('name')==NAME and isinstance(meta.get('id'),str),'Token creation or inventory identity differs')
    vid=meta['id']
    pin={'idSha256':hashlib.sha256(vid.encode()).hexdigest(),'createdAt':created,'expiresAt':meta.get('expiresAt')}
    approval_ms=start-2000
    pinned_token(rows,pin,approval_ms,int(time.time()*1000))
    checked_baseline(gauth())
    event('Project, team, lifetime and staging baseline verified. Opening private PBOS rehearsal credential dialog.')
    from secure_input import read_token
    candidate=read_token()

    need(candidate.endswith(meta['suffix']),'Entered value does not match the verified token')
    from project_readback import verify_project
    verify_project(candidate,meta['suffix'])
    vt=candidate
    pinned_token(inventory(),pin,approval_ms,int(time.time()*1000))
    access=gauth()
    checked_baseline(access)
    for n in (WRITER,VERCEL):check_secret(n,access)
    grant=issue_github_grant()
    expiry=grant_ok(grant)
    repos=successful(call('api.github.com','/installation/repositories?per_page=2','GET',gt),'GitHub grant read-back')
    need(repos.get('total_count')==1 and [(r.get('id'),r.get('full_name'),r.get('private')) for r in repos.get('repositories',[])]==[(RID,REPO,True)],'GitHub grant effective repository differs')
    deadline=min(expiry,meta['expiresAt']/1000)-120
    publish_receipt(HERE/'retirement-window.json', {
        'deadlineUtc':datetime.datetime.fromtimestamp(deadline,datetime.timezone.utc).isoformat(),
        'githubExpiresAt':grant['expires_at'], 'attempt':DRILL, 'credentialVersion':int(VERSION)})
    for n in (WRITER,VERCEL):check_secret(n,access)
    put_version(WRITER,json.dumps({k:grant[k] for k in ('expires_at','token','permissions','repositories')}).encode(),access)
    put_version(VERCEL,vt.encode(),access)
    event('Both version-'+VERSION+' credentials verified. Credential setup complete. Cleanup monitor active. Retirement deadline UTC '+datetime.datetime.fromtimestamp(deadline,datetime.timezone.utc).isoformat(timespec='seconds'))
    from apply_config import apply
    apply(sys.modules[__name__])
    while time.time()<deadline and not (HERE/'retire').exists():time.sleep(3)
def cleanup():
    failures=[]
    if gt:
        try:
            successful(call('api.github.com','/installation/token','DELETE',gt),'GitHub grant retirement')
            need(call('api.github.com','/installation/repositories','GET',gt)[0]==401,'GitHub grant retirement unconfirmed')
            event('GitHub grant retired.')
        except Exception: failures.append('GitHub retirement')
    if start:
        try:
            matches=inventory()
            if vid or vt or matches:
                if matches:
                    need(vid and len(matches)==1 and matches[0].get('id')==vid and matches[0].get('name')==NAME,'Ambiguous Vercel issuance')
                    run([VC,'tokens','revoke',matches[0]['id'],'--yes'])
                need(not inventory(),'Vercel retirement unconfirmed')
            event('Verified no remaining Vercel handoff token.')
        except Exception: failures.append('Vercel retirement')
    for n,num in versions.items():
        try:
            gc(n,'/versions/'+num+':disable','POST',{})
            need(gc(n,'/versions/'+num)['state']=='DISABLED','Secret retirement unconfirmed')
            event(n+' version '+num+' disabled.')
        except Exception:failures.append('Secret retirement '+n)
    for n in (WRITER,VERCEL):
        if (HERE/(n+'.add-attempted')).exists() and n not in versions:
            failures.append('uncertain allocation '+n)
    if start and not gt and (HERE/'github-issuance-attempted.json').exists() and not (HERE/'github-issuance-rejected.json').exists():
        failures.append('unknown GitHub writer issuance')
    if failures:
        raise ValueError('Reconciliation required for '+', '.join(failures))
    if gt and start and set(versions)=={WRITER,VERCEL} and all(num==VERSION for num in versions.values()):
        publish_receipt(HERE/'issuer-retirement.json',{'attempt':DRILL,'version':int(VERSION),'githubRevocationHttp':401,
                'vercelTokenName':NAME,'disabled':['projects/211508256780/secrets/'+n+'/versions/'+VERSION for n in (WRITER,VERCEL)]})
if __name__=='__main__':
    os.umask(0o077)
    def stopping(*_):raise KeyboardInterrupt()
    for sig in (signal.SIGTERM,signal.SIGINT,signal.SIGHUP):signal.signal(sig,stopping)
    try:mint_and_stage()
    except Exception as e:
        event(str(e) if type(e) is ValueError and len(str(e))<220 else type(e).__name__+'; reconcile')
        sys.exit(1)
    finally:
        try:
            try:reserve.release()
            finally:cleanup()
        except ValueError as e:
            event(str(e))
            sys.exit(2)
