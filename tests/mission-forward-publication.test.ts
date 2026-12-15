import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { verifyForwardDraftProvenance } from "../pbos/tools/mb03-verify-terminal-delivery";
import { describe, expect, it } from "vitest";
import candidate from "../infra/mb03/mission-001-forward-candidate.json";
import { GitHubAppPlaybookPrApi } from "../pbos/production-runtime/github-app-playbook-pr-api";
import { createFencedPlaybookPr } from "../pbos/production-runtime/fenced-playbook-pr-executor";

const {repository, missionId, publication} = candidate;
const {branch, path, candidatePublicationBase: baseSha, expectedHeadTree} = publication;
const content = readFileSync("pbos/production-runtime/tests/fixtures/mission-001-reviewed-output.md","utf8");
const head = "c".repeat(40);
const blob = createHash("sha1").update("blob "+Buffer.byteLength(content)+"\0"+content).digest("hex");
const body = "Forward candidate evidence: " + "d".repeat(64);
const repo = {full_name:repository,id:1273877600};
const lease = {resource:"pbos:mission:"+repository+":"+missionId,ownerId:"fixture",fencingToken:1n};

function fixture(scenario:string) {
    const writes:string[]=[];
    let tip:string|undefined;
    let created=false;
    const draft=()=>({number:7,html_url:"https://github.com/"+repository+"/pull/7",state:"open",draft:true,
        head:{ref:branch,sha:scenario==="foreign head"?"a".repeat(40):head,repo},
        base:{ref:"main",sha:baseSha,repo:scenario==="foreign repo"?{...repo,id:1481857849}:repo},
        body:scenario==="wrong evidence"?"other":body,
        user:{type:"Bot",login:"pbos-mb03-staging-writer[bot]",id:scenario==="wrong writer"?365019426:362845364}});
    const request:typeof fetch=async(url,options)=>{
        const u=new URL(String(url)), method=options?.method??"GET";
        const json=Response.json;
        if(method!=="GET") writes.push(method+" "+u.pathname);
        if(u.pathname==="/installation/repositories") return json({total_count:1,repositories:[repo]});
        const root="/repos/"+repository;
        if(u.pathname===root) return json({...repo,archived:false,disabled:false,default_branch:"main",has_pull_requests:true});
        if(u.pathname==="/graphql"){
            const input=JSON.parse(String(options?.body)).variables.input;
            expect(input.expectedHeadOid).toBe(baseSha);
            expect(input.branch).toEqual({branchName:branch,repositoryNameWithOwner:repository});
            expect(input.fileChanges.additions).toEqual([{path,contents:Buffer.from(content).toString("base64")}]);
            tip=head;
            return json({data:{createCommitOnBranch:{commit:{oid:head}}}});
        }
        expect(u.pathname.startsWith(root+"/")).toBe(true);
        const route=u.pathname.slice(root.length);
        if(route==="/git/refs"){
            tip=baseSha;
            return json({ref:"refs/heads/"+branch,object:{type:"commit",sha:scenario==="bad ref"?head:baseSha}});
        }
        if(route.startsWith("/git/ref/heads/")){
            const ref=route.slice("/git/ref/heads/".length);
            const sha=ref==="main"?baseSha:tip;
            return sha?json({ref:"refs/heads/"+ref,object:{type:"commit",sha}}):new Response(null,{status:404});
        }
        if(route.startsWith("/git/trees/")) return json({truncated:false,tree:[{path,type:"blob",mode:"100644",
            sha:route.endsWith(head)?blob:"7e046b0a3b1526a8a683eef2e3a9991c40325094"}]});
        if(route==="/commits/"+head)return json({sha:head,parents:[{sha:baseSha}],files:[{filename:path,sha:blob,status:"modified"}]});
        if(route==="/git/commits/"+head)return json({sha:head,tree:{sha:expectedHeadTree}});
        if(route==="/contents/"+path)return json({encoding:"base64",content:Buffer.from(content).toString("base64")});
        if(route==="/pulls" && method==="POST"){
            expect(JSON.parse(String(options?.body))).toMatchObject({head:branch,base:"main",body,draft:true});
            created=true;
            if(scenario==="rejected")return new Response(null,{status:422});
            if(["success","wrong writer","duplicate after POST","revoked"].includes(scenario))return json(draft(),{status:201});
            throw Error("lost response");
        }
        if(route==="/pulls"){
            expect(u.searchParams.get("state")).toBe("all");
            expect(u.searchParams.get("head")).toBe("sgwalton87:"+branch);
            return json(!created||scenario==="absent"?[]:["multiple","duplicate after POST"].includes(scenario)?[draft(),draft()]:[draft()]);
        }
        throw Error("Unexpected fixture request");
    };
    async function publish(){
        const grant=JSON.stringify({token:"fixture",expires_at:new Date(Date.now()+180_000).toISOString(),
            permissions:{contents:"write",pull_requests:"write",metadata:"read"},repositories:[repo]});
        const client=await GitHubAppPlaybookPrApi.fromForwardWriterGrant(grant,new Date(Date.now()+90_000).toISOString(),request);
        return createFencedPlaybookPr(client,lease,async()=>!(created&&scenario==="revoked"),
            {repository:"sgwalton87/playbook-platform",missionId,baseSha,branch,path,content,title:"Review "+missionId+" bounded change",body},
            {verifyHeadTree:sha=>client.assertCommitTree(repository,sha,expectedHeadTree)});
    }
    return {writes,publish,draft};
}

describe("Mission 001 Platform publication",()=>{
    it.each(["success","lost"])("identifies one verified draft after %s with one POST",async scenario=>{
        const f=fixture(scenario);
        const result=await f.publish();
        expect(result).toMatchObject({headSha:head,baseSha,branch,number:7});
        if(scenario==="lost")expect(result.creationAcknowledgment).toBe("RECOVERED_BY_READ_BACK");
        expect(f.writes).toEqual(["POST /repos/"+repository+"/git/refs","POST /graphql","POST /repos/"+repository+"/pulls"]);
    });
    it("refuses a mismatched branch receipt before committing",async()=>{
        const f=fixture("bad ref");
        await expect(f.publish()).rejects.toThrow("FORWARD_BRANCH_UNCONFIRMED");
        expect(f.writes).toEqual(["POST /repos/"+repository+"/git/refs"]);
    });
    it("independently matches the author, repository IDs and signed worker evidence",()=>{
        const digest="d".repeat(64);
        verifyForwardDraftProvenance(fixture("success").draft(),digest);
        for(const key of ["wrong writer","wrong evidence","foreign repo"])
            expect(()=>verifyForwardDraftProvenance(fixture(key).draft(),digest)).toThrow();
    });
    it.each(["absent","multiple","duplicate after POST","wrong writer","wrong evidence","foreign head","foreign repo","rejected","revoked"])(
        "never adopts or retries on %s",async scenario=>{
            const f=fixture(scenario);
            await expect(f.publish()).rejects.toThrow();
            expect(f.writes.filter(x=>x.endsWith("/pulls"))).toHaveLength(1);
        });
});
