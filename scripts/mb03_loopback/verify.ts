import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { GcsHostedEvidence } from "../../pbos/master-builder/gcs-hosted-evidence";
import { prepareHostedEvidence } from "../../pbos/master-builder/prepared-evidence";
import { GcsRemoteDispatchJournal } from "../../pbos/master-builder/remote-dispatch-journal";
import { createRemotePlaybookMission } from "../../pbos/master-builder/playbook-remote-mission";
import { evidenceDigest } from "../../pbos/master-builder/remote-attestation";
const { stateRequest } = require("../../pbos/genesis-state/gcs-state-request.cjs");
const { storageRoutes } = require("../../pbos/genesis-state/mb03-storage-routes.cjs");

const [, , port, directory] = process.argv;
assert.match(port, /^[1-9][0-9]{3,4}$/);
const origin = "http://127.0.0.1:" + port;
const attempt = "00000000-0000-4000-8000-000000000001";
const job = "pbos-mb03-playbook-rehearsal";
Object.assign(process.env, { CLOUD_RUN_JOB:job, CLOUD_RUN_EXECUTION:job + "-local",
    PBOS_REHEARSAL_STORAGE_ID:attempt, PBOS_MISSION_EXECUTION_APPROVED:"false",
    PBOS_REHEARSAL_EXECUTION_APPROVED:"false" });
const { bucket, journalBucket, statePrefix } = storageRoutes();
const state = statePrefix + "/genesis-state.json";
const journal = "pbos-dispatch/rehearsals/" + attempt;
const token = "offline-fixture";
const prepared = prepareHostedEvidence({ text:"local résumé" });
const denied = prepareHostedEvidence({ text:"denied" });
const trace: {name:string; method:string; match:string|null; status:number}[] = [];

// Keep even accidental default fetch calls off the network. Only the local transport below can send.
const send = globalThis.fetch;
globalThis.fetch = async () => { throw Error("Unexpected network request"); };
function local(path: string, init: RequestInit = {}) {
    const url = new URL(path, origin);
    assert.equal(url.origin, origin);
    return send(url, { ...init, redirect:"error", signal:AbortSignal.timeout(4000) });
}
async function read(name: string, b = bucket) {
    const res = await local("/storage/v1/b/" + b + "/o/" + encodeURIComponent(name) + "?alt=media");
    const bytes = await res.text();
    if (res.status === 404) return null;
    assert.equal(res.status, 200);
    const generation = res.headers.get("x-goog-generation") ?? "";
    assert.match(generation, /^[1-9][0-9]*$/);
    return { generation, bytes };
}

let dropAck = false;
const transport: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    assert.equal(url.origin, "https://storage.googleapis.com");
    assert.equal(init?.redirect, "error");
    assert.equal(new Headers(init.headers).get("authorization"), "Bearer " + token);
    const method = init.method!;
    if (method === "GET" && url.pathname === "/storage/v1/b/" + journalBucket) {
        // The emulator cannot certify bucket policy. Supply only this synthetic metadata response.
        return Response.json({ retentionPolicy:{isLocked:true, retentionPeriod:"31536000"},
            iamConfiguration:{publicAccessPrevention:"enforced", uniformBucketLevelAccess:{enabled:true}} });
    }
    const match = url.searchParams.get("ifGenerationMatch");
    const name = method === "POST" ? url.searchParams.get("name")! : decodeURIComponent(url.pathname.split("/o/")[1]);
    assert.ok([state, state+".lock", prepared.name, denied.name, journal].includes(name));
    const b = name === journal ? journalBucket : bucket;
    if (method === "POST") {
        assert.equal(url.pathname, "/upload/storage/v1/b/" + b + "/o");
        assert.deepEqual(url.searchParams.getAll("uploadType"), ["media"]);
        assert.deepEqual(url.searchParams.getAll("name"), [name]);
        assert.deepEqual(url.searchParams.getAll("ifGenerationMatch"), [match]);
        if (name !== state) assert.equal(match, "0");
    } else {
        assert.equal(url.pathname, "/storage/v1/b/" + b + "/o/" + encodeURIComponent(name));
        assert.ok((method === "DELETE" && name === state+".lock") ||
                  (method === "GET" && name === prepared.name && url.searchParams.get("alt") === "media"));
    }
    // Strip synthetic authorization. No IAM simulation is attributed to the emulator.
    const headers = new Headers(init.headers);
    headers.delete("authorization");
    const res = name === denied.name ? new Response(null,{status:403}) :
        await local(url.pathname + url.search, {...init, headers});
    trace.push({name, method, match, status:res.status});
    if (method === "POST" && name === prepared.name && res.status === 200) {
        const stored = await read(name);
        assert.equal(stored?.bytes, prepared.body);
        writeFileSync(join(directory, prepared.digest), stored.bytes, {mode:0o600, flag:"wx"});
        if (dropAck) {
            await res.body?.cancel();
            throw Error("Synthetic lost acknowledgment");
        }
    }
    return res;
};

async function verify() {
    for (const name of [bucket, journalBucket]) {
        const res = await local("/storage/v1/b", {method:"POST", headers:{"content-type":"application/json"},
            body:JSON.stringify({name})});
        assert.equal(res.status, 200);
        await res.body?.cancel();
    }
    assert.equal(await read(state), null);
    const seed = await local("/upload/storage/v1/b/" + bucket + "/o?" +
        new URLSearchParams({name:state,uploadType:"media",ifGenerationMatch:"0"}),
        {method:"POST", body:'{"version":1}',headers:{"content-type":"application/json"}});
    assert.equal(seed.status, 200);
    const first = await read(state);
    assert.equal(first?.generation, (await seed.json() as {generation: string}).generation);
    assert.equal(first?.bytes, '{"version":1}');
    const replace = (bytes:string) => stateRequest({object:"synthetic/genesis-state.json",op:"replace",
        generation:first!.generation,bytes,token},transport);
    const updated = await replace('{"version":2}');
    const current = await read(state);
    assert.notEqual(updated.generation, first!.generation);
    assert.deepEqual(current,{generation:updated.generation,bytes:'{"version":2}'});
    assert.equal(await read(state+".lock"), null);
    await assert.rejects(replace('{"version":3}'), /STATE_STALE_GENERATION/);
    assert.deepEqual(await read(state), current);
    assert.equal(await read(state+".lock"), null);
    assert.deepEqual(trace.filter(r=>r.name===state).map(r=>[r.match,r.status]),
        [[first!.generation,200],[first!.generation,412]]);
    assert.deepEqual(trace.filter(r=>r.name===state+".lock").map(r=>r.method),["POST","DELETE","POST","DELETE"]);

    // A different owner holds the lock. No state POST or lock DELETE may follow.
    const hold = await local("/upload/storage/v1/b/" + bucket + "/o?" +
        new URLSearchParams({name:state+".lock",uploadType:"media",ifGenerationMatch:"0"}),
        {method:"POST", body:'{"other":true}',headers:{"content-type":"application/json"}});
    assert.equal(hold.status,200);
    await hold.body?.cancel();
    const held = await read(state+".lock");
    assert.equal(held?.bytes, '{"other":true}');
    const checkpoint = trace.length;
    await assert.rejects(replace('{"version":4}'), /STATE_LOCK_HELD/);
    assert.deepEqual(trace.slice(checkpoint), [{method:"POST",name:state+".lock",match:"0",status:412}]);
    assert.deepEqual(await read(state+".lock"),held);
    assert.deepEqual(await read(state),current);

    const writer = new GcsHostedEvidence(directory,async()=>token,transport);
    const publish = () => writer.preservePrepared(prepared.body, prepared.digest);
    assert.equal(await read(prepared.name), null);
    dropAck = true;
    assert.equal(await publish(), prepared.digest);
    dropAck = false;
    const stored = await read(prepared.name);
    assert.equal(stored?.bytes,prepared.body);
    assert.deepEqual(trace.filter(r=>r.name===prepared.name).map(r=>r.status),[200,200]);
    assert.equal(await publish(), prepared.digest);
    assert.deepEqual(await read(prepared.name),stored);
    assert.deepEqual(trace.filter(r=>r.name===prepared.name).map(r=>[r.method,r.status]),
        [["POST",200],["GET",200],["POST",412],["GET",200]]);
    assert.equal(await read(denied.name),null);
    await assert.rejects(writer.preservePrepared(denied.body,denied.digest),/creation refused/);
    assert.equal(await read(denied.name),null);
    assert.deepEqual(trace.filter(r=>r.name===denied.name).map(r=>r.status),[403]);

    const reservations = new GcsRemoteDispatchJournal(journalBucket, async()=>token,transport).forRehearsal();
    const mission = createRemotePlaybookMission("a".repeat(40),"fixture-worker","mb03-rehearsal-"+attempt,attempt,
        {missionId:"MB03-MISSION-001",before:"reviewed input",after:"fixture output"});
    const reserve = () => reservations.reserve({mission,authorityId:"fixture",fence:"fixture",approvalDigest:"b".repeat(64),
        deadline:new Date(Date.now()+60000).toISOString()},AbortSignal.timeout(4000));
    assert.equal(await read(journal,journalBucket),null);
    await reserve();
    const reservation = await read(journal,journalBucket);
    assert.ok(reservation);
    await assert.rejects(reserve(),/already reserved/);
    assert.deepEqual(await read(journal,journalBucket),reservation);
    assert.deepEqual(trace.filter(r=>r.name===journal).map(r=>r.status),[200,412]);
    assert.equal(trace.length,14);
    console.log(JSON.stringify({heldLockPreserved:true,scope:"LOCAL_EMULATOR_ONLY",effectiveObjectWriteVerified:false,
        authorizedToExecute:false,synthetic:["403 denial","journal policy metadata","mount mirror","lost acknowledgment"],
        before:first!.generation,after:current!.generation,evidenceSha256:evidenceDigest(stored!.bytes),
        journalGeneration:reservation.generation,trace}));
}
verify().catch(error=>{console.error(error);process.exitCode=1;});
