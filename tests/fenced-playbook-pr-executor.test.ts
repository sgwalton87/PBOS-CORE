import { describe,it,expect,vi } from "vitest";
import { createFencedPlaybookPr, type FencedPrInput } from "../pbos/production-runtime/fenced-playbook-pr-executor";
const lease={resource:"pbos:mission:sgwalton87/playbook-platform:smoke1",ownerId:"12345678-1234-1234-1234-123456789abc",fencingToken:2n};
const input:FencedPrInput={repository:"sgwalton87/playbook-platform",baseSha:"a".repeat(40),missionId:"smoke1",branch:"pbos/mission-smoke1",path:"docs/pbos-missions/smoke1.md",content:"Bounded mission evidence",title:"PBOS bounded mission smoke1",body:"Non-production test mission"};
function setup() {
 const api={
   getBranchSha:vi.fn(async (_repo:string,branch:string)=>{if(branch==="main")return input.baseSha;throw new Error("GITHUB_BRANCH_NOT_FOUND");}),
   getFileContent:vi.fn(async()=>input.content),
   createBranch:vi.fn(async()=>{}),
   getTrackedFileBlob:vi.fn(),
   assertSingleTrackedEdit:vi.fn(),
   updateTrackedFile:vi.fn(),
   createFile:vi.fn(async()=>{}),
   createPullRequest:vi.fn(async()=>({url:"https://github.com/sgwalton87/playbook-platform/pull/123",number:123})),
   findPullRequest:vi.fn(async():Promise<{url:string;number:number}|null>=>null)
 };
 return api;
}
describe("bounded Playbook PR executor",()=>{
 it("creates one isolated branch, one file and one PR with fence checks",async()=>{
   const api=setup(),fence=vi.fn(async()=>true);
   const result=await createFencedPlaybookPr(api,lease,fence,input);
   expect(result.number).toBe(123);
   expect(api.createBranch).toHaveBeenCalledOnce();
   expect(api.createFile).toHaveBeenCalledOnce();
   expect(api.createPullRequest).toHaveBeenCalledOnce();
   expect(fence.mock.calls.length).toBeGreaterThanOrEqual(5);
 });
 it("rejects a stale lease before any mutation",async()=>{
   const api=setup();
   await expect(createFencedPlaybookPr(api,lease,async()=>false,input)).rejects.toThrow("lease lost");
   expect(api.createBranch).not.toHaveBeenCalled();
 });
 it("rejects an advanced main and never creates a branch",async()=>{
   const api=setup();api.getBranchSha.mockImplementation(async()=> "b".repeat(40));
   await expect(createFencedPlaybookPr(api,lease,async()=>true,input)).rejects.toThrow("advanced");
   expect(api.createBranch).not.toHaveBeenCalled();
 });
 it("rejects arbitrary path and repository",async()=>{
   const api=setup();
   await expect(createFencedPlaybookPr(api,lease,async()=>true,{...input,path:"src/auth.ts"})).rejects.toThrow("invalid");
   expect(api.createBranch).not.toHaveBeenCalled();
 });
 it("reuses an existing matching PR without duplicate writes",async()=>{
   const api=setup();api.findPullRequest.mockImplementation(async()=>({url:"https://github.com/sgwalton87/playbook-platform/pull/123",number:123}));
   await createFencedPlaybookPr(api,lease,async()=>true,input);
   expect(api.createBranch).not.toHaveBeenCalled();
   expect(api.createFile).not.toHaveBeenCalled();
 });
 it.each(["stable", "base moved", "head moved", "draft disappeared", "draft replaced"] as const)(
   "reads back the tracked mission draft after verifying its bytes when %s", async scenario => {
     const api = setup();
     const id = "MB03-MISSION-001";
     const mission = {...input, missionId: id, branch: "pbos/mission-" + id, path: "docs/pbos-missions/" + id + ".md"};
     const held = {...lease, resource: "pbos:mission:" + mission.repository + ":" + id};
     const head = "b".repeat(40);
     const draft = {number: 123, url: "https://github.com/" + mission.repository + "/pull/123", headSha: head, baseSha: mission.baseSha};
     let bytesRead = false;
     api.getBranchSha.mockImplementation(async (_repo, ref) => {
       if (ref === "main") return bytesRead && scenario === "base moved" ? "c".repeat(40) : mission.baseSha;
       return bytesRead && scenario === "head moved" ? "d".repeat(40) : head;
     });
     api.getFileContent.mockImplementation(async () => { bytesRead = true; return mission.content; });
     api.findPullRequest.mockImplementation(async () => {
       if (bytesRead && scenario === "draft disappeared") return null;
       if (bytesRead && scenario === "draft replaced") return {...draft, number: 456, url: draft.url.replace("123", "456")};
       return draft;
     });
     const result = createFencedPlaybookPr(api, held, async () => true, mission);
     if (scenario === "stable") await expect(result).resolves.toMatchObject(draft);
     else await expect(result).rejects.toThrow("draft changed during reconciliation");
     expect(api.findPullRequest).toHaveBeenCalledTimes(2);
     expect(api.createPullRequest).not.toHaveBeenCalled();
     expect(api.createBranch).not.toHaveBeenCalled();
     expect(api.updateTrackedFile).not.toHaveBeenCalled();
   });
 it("rejects an existing PR whose file differs from the signed content",async()=>{
   const api=setup();api.findPullRequest.mockImplementation(async()=>({url:"https://github.com/sgwalton87/playbook-platform/pull/123",number:123}));
   api.getFileContent.mockImplementation(async()=>"stale content");
   await expect(createFencedPlaybookPr(api,lease,async()=>true,input)).rejects.toThrow("differs");
   expect(api.createBranch).not.toHaveBeenCalled();
 });
});
