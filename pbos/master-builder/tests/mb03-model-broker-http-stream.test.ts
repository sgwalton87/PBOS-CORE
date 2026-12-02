import { once } from "node:events";
import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it, vi } from "vitest";
import { CodexModelLeaseBroker } from "../codex-model-lease-broker";
import { createStagingModelBrokerHandler } from "../../tools/mb03-staging-model-broker-http";

const modelOrigin = "https://model.fixture.invalid";
const adminOrigin = "https://admin.fixture.invalid";
const adminCredential = "a".repeat(32);

async function openFixture(upstream: typeof fetch, model = "fixture-model") {
  const broker = new CodexModelLeaseBroker({
    adminCredential, openAiCredential: "x".repeat(32), modelOrigin, model,
  }, upstream);
  const lease = await broker.administer(new Request(adminOrigin + "/v1/codex/leases", {
    method: "POST", headers: { authorization: "Bearer " + adminCredential },
    body: JSON.stringify({ fence: "1".repeat(36), bindingDigest: "a".repeat(64), audience: modelOrigin,
      permission: "responses:create", deadline: new Date(Date.now() + 90_000).toISOString() }),
  }));
  expect(lease.status).toBe(201);
  const { token } = await lease.json() as { token: string };
  const server = createServer(createStagingModelBrokerHandler(broker, adminOrigin, modelOrigin));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const client = request({ hostname: "127.0.0.1", port: (server.address() as AddressInfo).port,
    path: "/v1/responses", method: "POST", headers: { host: new URL(modelOrigin).host, authorization: "Bearer " + token } });
  client.on("error", () => {}); // An intentional disconnect may emit ECONNRESET.
  return { client, close: async () => {
    client.destroy();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  } };
}

it.each(["complete", "interrupt"])("streams the first event and preserves the %s outcome", async ending => {
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  const event = "data: first\n\n";
  const source = new ReadableStream<Uint8Array>({ start(c) { stream = c; c.enqueue(Buffer.from(event)); } });
  const { client, close } = await openFixture(async () => new Response(source, {
    headers: { "content-type": "text/event-stream" },
  }));
  let received = "";
  let completed = false;
  let interrupted = false;
  client.on("response", res => {
    res.on("data", chunk => { received += chunk; });
    res.on("end", () => { completed = true; });
    res.on("error", () => { interrupted = true; });
  });
  try {
    client.end(JSON.stringify({ model: "fixture-model", stream: true }));
    await vi.waitFor(() => expect(received).toBe(event));
    if (ending === "complete") {
      stream.close();
      await vi.waitFor(() => expect(completed).toBe(true));
    } else {
      stream.error(new Error("synthetic upstream interruption"));
      await vi.waitFor(() => expect(interrupted).toBe(true));
      expect(completed).toBe(false);
    }
  } finally {
    await close();
  }
});

it("aborts the upstream fetch when a worker disconnects before response headers", async () => {
  let signal: AbortSignal | null | undefined;
  let finish!: (response: Response) => void;
  const { client, close } = await openFixture(async (_url, init) => {
    signal = init?.signal;
    return new Promise<Response>(resolve => { finish = resolve; });
  });
  try {
    client.end(JSON.stringify({ model: "fixture-model", stream: true }));
    await vi.waitFor(() => expect(signal).toBeDefined());
    client.destroy();
    await vi.waitFor(() => expect(signal?.aborted).toBe(true));
  } finally {
    finish?.(new Response());
    await close();
  }
});

it.each(["gpt-4.1-mini", "fixture-reasoning-model"])("maps the real CLI request to %s capabilities", async model => {
  const upstream = vi.fn<typeof fetch>(async () => new Response("data: fixture\n\n", { headers: { "content-type": "text/event-stream" } }));
  const { client, close } = await openFixture(upstream, model);
  const reasoning = { summary: "auto" };
  const include = ["reasoning.encrypted_content", "message.output_text.logprobs"];
  try {
    const done = once(client, "response");
    client.end(JSON.stringify({ model, stream: true, reasoning, include }));
    const [response] = await done;
    response.resume();
    expect(response.statusCode).toBe(200);
    const forwarded = JSON.parse(String(upstream.mock.calls[0][1]?.body));
    expect(forwarded.stream).toBe(true);
    expect(forwarded.include).toEqual(model === "gpt-4.1-mini" ? include.slice(1) : include);
    expect(forwarded.reasoning).toEqual(model === "gpt-4.1-mini" ? undefined : reasoning);
  } finally {
    await close();
  }
});

it.each([
  ["no content", () => new Response(null, { status: 204 })],
  ["partial content", () => new Response("partial", { status: 206, headers: { "content-type": "text/event-stream" } })],
  ["unexpected JSON", () => Response.json({ detail: "synthetic upstream detail" })],
  ["empty event stream", () => new Response("", { headers: { "content-type": "text/event-stream" } })],
  ["failure before the first event", () => new Response(new ReadableStream({
    start(controller) { controller.error(new Error("synthetic upstream detail")); },
  }), { headers: { "content-type": "text/event-stream" } })],
] as const)("returns an empty 502 for %s on a streaming request", async (_label, reply) => {
  const { client, close } = await openFixture(async () => reply());
  try {
    const done = once(client, "response");
    client.end(JSON.stringify({ model: "fixture-model", stream: true }));
    const [response] = await done;
    expect(response.statusCode).toBe(502);
    const chunks = [];
    for await (const chunk of response) chunks.push(chunk);
    expect(Buffer.concat(chunks)).toHaveLength(0);
  } finally {
    await close();
  }
});
