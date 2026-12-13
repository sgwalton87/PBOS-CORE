import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GcsHostedEvidence } from "../gcs-hosted-evidence";
import { evidenceDigest, evidenceJson } from "../remote-attestation";
import { claimEvidence, storageAdmission, type StorageBinding } from "../storage-handoff";
import trust from "../mb03-storage-trust.json";

const sample = JSON.parse(execFileSync("python3", ["-B", "-c", `
from test_provider_evidence_review import *
p = fixture()
key = v.digest(p)
a = dict(packet=key, time=STAMP, verdict="AUTHENTICATED_ALL_24_AND_5")
vk, a["signature"] = sign("validator", a)
d = dict(reviewer=v.REVIEWER, issue=95, comment=42, packet=key, validator=v.digest(a),
         verdict="ACCEPT_STORAGE_EVIDENCE", time=STAMP)
rk, d["signature"] = sign("reviewer", d)
v.TRUSTED_KEYS.update(validator=vk, reviewer=rk)
receipts=dict(validator=a, reviewer=d)
assert v.review(p,SOURCE,NOW,BODY,receipts)["status"]=="STORAGE_REVIEW_ONLY"
print(json.dumps(dict(keys=v.TRUSTED_KEYS, candidate=v.handoff(p,receipts,BODY), scope=v.SCOPE, now=NOW*1000)))
`], {cwd:join(__dirname,"../../../scripts/mb03_review"), encoding:"utf8", timeout:15000}));
const {candidate,scope,keys,now} = sample;
const value = {fixture:true};
function fixture() {
    let used = false;
    return {
        load:vi.fn(async () => ({body:candidate.body,proof:candidate.proof})),
        claim:vi.fn(async (binding:StorageBinding) => {
            expect(evidenceDigest(evidenceJson(binding))).toBe(candidate.bindingSha256);
            if (used) return false;
            used = true;
            return true;
        }),
        current:vi.fn(async () => true)
    };
}
let directory: string;
beforeEach(() => {
    directory = realpathSync(mkdtempSync(join(tmpdir(),"mb03-test-")));
    vi.stubEnv("CLOUD_RUN_JOB",scope.job);
    vi.stubEnv("CLOUD_RUN_EXECUTION",candidate.binding.execution);
    vi.stubEnv("PBOS_REHEARSAL_STORAGE_ID",scope.attempt);
    vi.stubEnv("PBOS_EXPECTED_RUNTIME_SERVICE_ACCOUNT",scope.principal);
    vi.spyOn(Date,"now").mockReturnValue(now);
    trust.keys = structuredClone(keys);
});
afterEach(() => {
    trust.keys = {};
    trust.revoked = [];
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(directory,{recursive:true});
});

it("delivers only the approved bytes and refuses a concurrent second claim",async () => {
    const host = fixture();
    const http = vi.fn<typeof fetch>(async (input,init) => {
        expect(init?.body).toBe(candidate.body);
        const {name,bucket,evidence} = candidate.binding;
        expect(new URL(String(input)).searchParams.get("name")).toBe(name);
        writeFileSync(join(directory,evidence),candidate.body,{mode:0o600});
        return Response.json({name,bucket,generation:"1",size:String(Buffer.byteLength(candidate.body))});
    });
    const writer = new GcsHostedEvidence(directory,async()=>"fixture",http,host);
    await expect(writer.preservePrepared(candidate.body,candidate.binding.evidence)).rejects.toThrow(/disabled/);
    const results = await Promise.allSettled([writer.preserve(value),writer.preserve(value)]);
    expect(results.map(r=>r.status).sort()).toEqual(["fulfilled","rejected"]);
    expect(http).toHaveBeenCalledTimes(1);
    expect(host.current).toHaveBeenCalledTimes(1);
});

it.each(["untrusted","revoked","expired","wrong-value","substitution","signature","duplicate","execution"])(
    "rejects %s before credentials",async fault => {
        const host = fixture(), token = vi.fn(), http = vi.fn();
        const {body,proof} = candidate;
        if (fault==="untrusted") trust.keys = {};
        if (fault==="revoked") trust.revoked = [keys.reviewer.publicKey] as never[];
        if (fault==="expired") vi.mocked(Date.now).mockReturnValue(now+900000);
        if (fault==="substitution") host.load.mockResolvedValue({body:body+" ",proof});
        if (fault==="signature") host.load.mockResolvedValue({body,proof:proof.replace('"comment":42','"comment":43')});
        if (fault==="duplicate") host.load.mockResolvedValue({body,proof:'{"packet":{},'+proof.slice(1)});
        if (fault==="execution") vi.stubEnv("CLOUD_RUN_EXECUTION",scope.job+"-other");
        const writer = new GcsHostedEvidence(directory,token,http,host);
        await expect(writer.preserve(fault==="wrong-value" ? {} : value)).rejects.toThrow();
        expect(host.claim).not.toHaveBeenCalled();
        expect(token).not.toHaveBeenCalled();
        expect(http).not.toHaveBeenCalled();
    });

it.each(["withdrawn","expired","key-change"])("rechecks %s after token lookup",async fault=>{
    const host = fixture(), http = vi.fn();
    const writer = new GcsHostedEvidence(directory,async()=>{
        if (fault==="withdrawn") host.current.mockResolvedValue(false);
        if (fault==="expired") vi.mocked(Date.now).mockReturnValue(now+900000);
        if (fault==="key-change") trust.keys = {};
        return "fixture";
    },http,host);
    await expect(writer.preserve(value)).rejects.toThrow();
    expect(host.claim).toHaveBeenCalledOnce();
    expect(http).not.toHaveBeenCalled();
});

it("requires a matching database binding and a fresh affirmative decision",async()=>{
    const query = vi.fn().mockResolvedValueOnce({rows:[{...candidate,slot:"test"}]})
        .mockResolvedValueOnce({rows:[{ok:true}]}).mockResolvedValueOnce({rows:[{ok:false}]});
    const host = storageAdmission({query},scope.attempt,candidate.binding.execution);
    const claim = await claimEvidence(value,host);
    await expect(claim.beforePost()).rejects.toThrow(/WITHDRAWN/);
    expect(query.mock.calls.slice(1).map(c=>c[1])).toEqual([
        ["test",candidate.bindingSha256,true],["test",candidate.bindingSha256,false]]);
});
