// Real TLS on loopback, ephemeral test-only key. No cloud, credentials or DNS.
"use strict";
const assert = require("node:assert/strict");
const { spawn, execFileSync } = require("node:child_process");
const { mkdtempSync, readFileSync, rmSync } = require("node:fs");
const https = require("node:https");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { once } = require("node:events");
const { oneShotFetch } = require("../../../pbos/master-builder/one-shot-fetch.cjs");

async function client(origin) {
    const body = "single action ✓";
    const send = path => oneShotFetch(origin + path, {method:"POST", body, signal:AbortSignal.timeout(5000)});
    const first = await send("/misdirected");
    assert.equal(first.status,421);
    assert.equal(await first.text(),"first rejection");
    assert.equal(first.headers.get("x-request-id"),"fixture");
    await assert.rejects(send("/lost"));
    await assert.rejects(send("/redirect"), /REDIRECT/);
    const success = await send("/success");
    assert.equal(success.status,201);
    assert.equal(await success.text(),"received");
    const empty = await oneShotFetch(origin+"/empty",{method:"DELETE"});
    assert.equal(empty.status,204);
    assert.equal(empty.body,null);
    await assert.rejects(oneShotFetch(origin+"/mismatch",{method:"POST",headers:{"content-length":"2"},body:"a"}),/LENGTH/);
    await assert.rejects(oneShotFetch(origin+"/aborted",{method:"PUT",signal:AbortSignal.abort()}),/abort/i);
    await assert.rejects(oneShotFetch(origin,{method:"GET"}),/HTTPS_MUTATION/);
    await assert.rejects(oneShotFetch("http://127.0.0.1/",{method:"POST"}),/HTTPS_MUTATION/);
}

async function server() {
    const dir = mkdtempSync(join(tmpdir(),"a1-tls-fixture-"));
    const key=join(dir,"tls.key"), cert=join(dir,"tls.crt"), counts={};
    let socket;
    try {
        execFileSync("openssl", ["req","-x509","-newkey","rsa:2048","-keyout",key,"-out",cert,"-days","1",
            "-nodes","-subj","/CN=localhost","-addext","subjectAltName=IP:127.0.0.1"],{stdio:"ignore"});
        socket = https.createServer({key:readFileSync(key),cert:readFileSync(cert)}, async(req,res)=>{
            counts[req.url] = (counts[req.url] ?? 0) + 1;
            const parts = [];
            for await (const part of req) parts.push(part);
            assert.equal(req.headers["content-length"],String(Buffer.concat(parts).length));
            if (req.url==="/lost") return req.socket.destroy();
            if (req.url==="/redirect") return res.writeHead(307,{location:"/unexpected"}).end();
            if (req.url==="/misdirected") return res.writeHead(421,{"x-request-id":"fixture"}).end("first rejection");
            if (req.url==="/empty") return res.writeHead(204).end();
            assert.equal(req.url,"/success"); assert.equal(Buffer.concat(parts).toString(),"single action ✓");
            res.writeHead(201).end("received");
        });
        socket.listen(0,"127.0.0.1"); await once(socket,"listening");
        const child = spawn(process.execPath,[__filename,"https://127.0.0.1:"+socket.address().port],
            {env:{...process.env,NODE_EXTRA_CA_CERTS:cert},stdio:"inherit"});
        assert.equal((await once(child,"close"))[0],0);
        assert.deepEqual(counts,{"/misdirected":1,"/lost":1,"/redirect":1,"/success":1,"/empty":1});
        console.log("PASS TLS loopback, 421, lost response, redirect, success, empty response and pre-send denials");
    } finally {
        if (socket?.listening) await new Promise(done=>socket.close(done));
        rmSync(dir,{recursive:true,force:true});
    }
}
(process.argv[2] ? client(process.argv[2]) : server()).catch(error=>{console.error(error);process.exitCode=1;});
