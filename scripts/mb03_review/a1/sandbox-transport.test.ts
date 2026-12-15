import { describe, expect, it, vi } from "vitest";
import { Sandbox } from "@vercel/sandbox";
import { a1SandboxTransport } from "../../../pbos/master-builder/a1-sandbox-transport";

const base = "https://api.vercel.com/v2/sandboxes";
describe("A1 single-shot Vercel operations", () => {
    it("returns the original 503 through the installed SDK with one mutation attempt", async () => {
        const wire = vi.fn<typeof fetch>(async () => new Response("busy",{status:503}));
        const reader = vi.fn<typeof fetch>();
        await expect(Sandbox.create({teamId:"team_fixture",projectId:"prj_fixture",token:"fixture",
            persistent:false,name:"a1-fixture",image:"fixture/image@sha256:"+"a".repeat(64),
            fetch:a1SandboxTransport(async () => true,wire,reader)}))
            .rejects.toThrow("A1_SANDBOX_MUTATION_HTTP_503");
        expect(wire).toHaveBeenCalledTimes(1);
        expect(reader).not.toHaveBeenCalled();
    });
    it("keeps an ambiguous create terminal in the installed SDK", async () => {
        const wire = vi.fn<typeof fetch>(async () => { throw Error("lost reply"); });
        await expect(Sandbox.create({teamId:"team_fixture",projectId:"prj_fixture",token:"fixture",persistent:false,
            fetch:a1SandboxTransport(async () => true,wire)})).rejects.toThrow("A1_SANDBOX_MUTATION_UNCERTAIN");
        expect(wire).toHaveBeenCalledTimes(1);
    });
    it("refuses automatic resume and fresh effects after withdrawal while allowing stop and readback", async () => {
        const wire = vi.fn<typeof fetch>(async () => new Response(null,{status:204}));
        const read = vi.fn<typeof fetch>(async () => new Response("{}"));
        const current = vi.fn(async () => false);
        const transport = a1SandboxTransport(current,wire,read);
        await expect(transport(base+"/a1?resume=true")).rejects.toThrow("ROUTE_DENIED");
        await expect(transport(base+"/a1?resume=false&resume=true")).rejects.toThrow("ROUTE_DENIED");
        await expect(transport("https://other.example/v2/sandboxes",{method:"POST"})).rejects.toThrow("ROUTE_DENIED");
        await expect(transport(base+"/sessions/session-fixture/extend-timeout",{method:"POST"})).rejects.toThrow("OPERATION_DENIED");
        for (const path of ["/sessions/session-fixture/cmd","/sessions/session-fixture/network-policy",""]) {
            await expect(transport(base+path,{method:"POST"})).rejects.toThrow("WITHDRAWN");
        }
        expect(wire).not.toHaveBeenCalled();
        await transport(base+"/sessions/session-fixture/stop",{method:"POST"});
        await transport(base+"/a1?resume=false");
        expect(wire).toHaveBeenCalledTimes(1);
        expect(read).toHaveBeenCalledTimes(1);
    });
});
