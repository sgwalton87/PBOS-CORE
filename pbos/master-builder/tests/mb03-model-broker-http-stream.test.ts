import { once } from "node:events";
import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as wait } from "node:timers/promises";
import { expect, it, vi } from "vitest";
import { CodexModelLeaseBroker, type RehearsalBrokerStream } from "../codex-model-lease-broker";
import { createStagingModelBrokerHandler } from "../../tools/mb03-staging-model-broker-http";

const modelOrigin = "https://model.fixture.invalid";
const adminOrigin = "https://admin.fixture.invalid";
const adminCredential = "a".repeat(32);
const bindingSha256 = "c".repeat(64);
const sse = { "content-type": "text/event-stream" };
const completedEvent = 'event: response.completed\r\ndata: {"type":"response.completed","response":{"status":"completed","output":"private fixture content"}}\r\n\r\n';
const firstEvent = 'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"private fixture content"}\n\n';

async function openFixture(upstream: typeof fetch, model = "fixture-model", maxResponses?: 1 | 2 | 3, toolChoicePolicy?: "worker") {
  const broker = new CodexModelLeaseBroker({
    adminCredential, openAiCredential: "x".repeat(32), modelOrigin, model,
  }, upstream);
  const lease = await broker.administer(new Request(adminOrigin + "/v1/codex/leases", {
    method: "POST", headers: { authorization: "Bearer " + adminCredential },
    body: JSON.stringify({ fence: "1".repeat(36), bindingDigest: bindingSha256, audience: modelOrigin,
      permission: "responses:create", deadline: new Date(Date.now() + 90_000).toISOString(), maxResponses, toolChoicePolicy }),
  }));
  expect(lease.status).toBe(201);
  const { token } = await lease.json() as { token: string };
  const evidence = vi.fn<(entry: RehearsalBrokerStream) => void>();
  const server = createServer(createStagingModelBrokerHandler(broker, adminOrigin, modelOrigin, evidence));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const newRequest = () => {
    const req = request({ hostname: "127.0.0.1", port: (server.address() as AddressInfo).port,
      path: "/v1/responses", method: "POST", headers: { host: new URL(modelOrigin).host, authorization: "Bearer " + token } });
    req.on("error", () => {}); // An intentional disconnect may emit ECONNRESET.
    return req;
  };
  const client = newRequest();
  const revoke = async () => {
    const revoked = await broker.administer(new Request(adminOrigin + "/v1/codex/leases/revoke", {
      method: "POST", headers: { authorization: "Bearer " + adminCredential },
      body: JSON.stringify({ fence: "1".repeat(36), bindingDigest: bindingSha256 }),
    }));
    expect(revoked.status).toBe(204);
  };
  return { client, newRequest, evidence, revoke, close: async () => {
    client.destroy();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  } };
}

async function finishRequest(client: ReturnType<typeof request>, stream = true, fields: Record<string, unknown> = {}) {
  const received = once(client, "response");
  client.end(JSON.stringify({ model: "fixture-model", stream, ...fields }));
  const [response] = await received;
  const chunks: Buffer[] = [];
  for await (const chunk of response) chunks.push(chunk);
  return { status: response.statusCode, body: Buffer.concat(chunks).toString("utf8") };
}

function completionEvidence(responseOrdinal: 1 | 2 | 3): RehearsalBrokerStream {
  return { event: "pbos.mb03.rehearsal-broker-stream.v1", bindingSha256, responseOrdinal };
}

it.each(["function_call_output", "custom_tool_call_output"])("reserves the rehearsal response after %s for the final answer", async type => {
  const upstream = vi.fn<typeof fetch>(async () => new Response(completedEvent, { headers: sse }));
  for (const [limit, policy] of [[2, undefined], [undefined, undefined], [2, "worker"]] as const) {
    const fixture = await openFixture(upstream, "fixture-model", limit, policy);
    try {
      upstream.mockClear();
      const toolFields = { tool_choice: "auto", tools: [{ type: "function", name: "exec_command" }] };
      expect((await finishRequest(fixture.client, true, toolFields)).status).toBe(200);
      expect((await finishRequest(fixture.newRequest(), true, { ...toolFields,
        input: [{ type, call_id: "fixture_call", output: "fixture result" }] })).status).toBe(200);
      const choices = upstream.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).tool_choice);
      expect(choices).toEqual(["auto", limit === 2 && !policy ? "none" : "auto"]);
      if (limit === 2) expect((await finishRequest(fixture.newRequest())).status).toBe(403);
    } finally {
      await fixture.close();
    }
  }
});

it("records only completed rehearsal streams with ordinals assigned in charge order", async () => {
  let firstStream!: ReadableStreamDefaultController<Uint8Array>;
  const first = new ReadableStream<Uint8Array>({ start(controller) {
    firstStream = controller;
    controller.enqueue(Buffer.from(firstEvent));
  } });
  const upstream = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(first, { headers: sse }))
    .mockResolvedValueOnce(new Response(completedEvent, { headers: sse }));
  const { client, newRequest, close, evidence } = await openFixture(upstream, "fixture-model", 2);
  let received = "";
  let completed = false;
  client.on("response", response => {
    response.on("data", chunk => { received += chunk; });
    response.on("end", () => { completed = true; });
  });
  try {
    client.end(JSON.stringify({ model: "fixture-model", stream: true }));
    await vi.waitFor(() => expect(received).toBe(firstEvent));
    expect(evidence).not.toHaveBeenCalled();
    await expect(finishRequest(newRequest())).resolves.toEqual({ status: 200, body: completedEvent });
    expect(evidence.mock.calls).toEqual([[completionEvidence(2)]]);
    const terminalFrame = Buffer.from(completedEvent);
    firstStream.enqueue(terminalFrame.subarray(0, 17));
    firstStream.enqueue(terminalFrame.subarray(17, -1));
    firstStream.enqueue(terminalFrame.subarray(-1));
    firstStream.close();
    await vi.waitFor(() => expect(completed).toBe(true));
    expect(received).toBe(firstEvent + completedEvent);
    expect(evidence.mock.calls).toEqual([[completionEvidence(2)], [completionEvidence(1)]]);
    await expect(finishRequest(newRequest())).resolves.toEqual({ status: 403, body: "" });
    expect(upstream).toHaveBeenCalledTimes(2);
    expect(evidence).toHaveBeenCalledTimes(2);
  } finally {
    await close();
  }
});

it.each([undefined, 1] as const)("does not record ordinary stream completions (maxResponses=%s)", async maxResponses => {
  const { client, close, evidence } = await openFixture(
    async () => new Response(completedEvent, { headers: sse }), "fixture-model", maxResponses);
  try {
    await expect(finishRequest(client)).resolves.toEqual({ status: 200, body: completedEvent });
    expect(evidence).not.toHaveBeenCalled();
  } finally {
    await close();
  }
});

it.each([
  ["clean EOF after a partial response", firstEvent],
  ["premature stream terminator", "data: [DONE]\n\n" + completedEvent],
  ["a data event without a response type", "data: {}\n\n" + completedEvent],
  ["a failed payload with a nonterminal event label", firstEvent.replace(
    '"type":"response.output_text.delta"', '"type":"response.failed"') + completedEvent],
  ["invalid terminal response", completedEvent.replace('"completed","output"', '"incomplete","output"')],
] as const)("does not record a rehearsal stream with %s", async (_label, body) => {
  const { client, close, evidence } = await openFixture(async () => new Response(body, { headers: sse }), "fixture-model", 2);
  try {
    await expect(finishRequest(client)).resolves.toEqual({ status: 200, body });
    expect(evidence).not.toHaveBeenCalled();
  } finally {
    await close();
  }
});

it.each([
  ["provider failure event", 'event: response.failed\ndata: {"type":"response.failed"}\n\n'],
  ["data-only cancellation", 'data: {"type":"response.cancelled"}\n\n'],
  ["output", firstEvent],
  ["an oversized tail of keepalives", ": keepalive\n\n".repeat(90_000)],
] as const)("withholds completion when it is followed by %s", async (_label, tail) => {
  const { client, close, evidence } = await openFixture(
    async () => new Response(completedEvent + tail, { headers: sse }), "fixture-model", 2);
  try {
    await expect(finishRequest(client)).resolves.toEqual({ status: 502, body: "" });
    expect(evidence).not.toHaveBeenCalled();
  } finally {
    await close();
  }
});

it("delivers the terminal frame only after upstream EOF for a client that stops at response.completed", async () => {
  let upstream!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({ start(controller) {
    upstream = controller;
    controller.enqueue(Buffer.from(firstEvent));
  } });
  const { client, close, evidence } = await openFixture(
    async () => new Response(stream, { headers: sse }), "fixture-model", 2);
  let received = "";
  let sawTerminal!: () => void;
  const terminal = new Promise<void>(resolve => { sawTerminal = resolve; });
  client.on("response", response => {
    response.on("data", chunk => {
      received += chunk;
      if (received.includes(completedEvent)) {
        sawTerminal();
        response.destroy();
      }
    });
  });
  try {
    client.end(JSON.stringify({ model: "fixture-model", stream: true }));
    await vi.waitFor(() => expect(received).toBe(firstEvent));
    upstream.enqueue(Buffer.from(completedEvent));
    const delivered = terminal.then(() => true);
    expect(await Promise.race([delivered, wait(100, false)])).toBe(false);
    expect(evidence).not.toHaveBeenCalled();
    upstream.close();
    expect(await Promise.race([delivered, wait(1000, false)])).toBe(true);
    expect(received).toBe(firstEvent + completedEvent);
    expect(evidence.mock.calls).toEqual([[completionEvidence(1)]]);
  } finally {
    await close();
  }
});

it("accepts keepalives and the stream terminator after a completed response", async () => {
  const body = completedEvent + ": keepalive\n\nevent: ping\n\ndata: [DONE]\n\n";
  const { client, close, evidence } = await openFixture(async () => new Response(body, { headers: sse }), "fixture-model", 2);
  try {
    expect(await finishRequest(client)).toEqual({ status: 200, body });
    expect(evidence.mock.calls).toEqual([[completionEvidence(1)]]);
  } finally {
    await close();
  }
});

it("does not record non-SSE or unsuccessful upstream attempts and counts their charged ordinal", async () => {
  const upstream = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ status: "completed" }))
    .mockResolvedValueOnce(new Response(completedEvent, { headers: sse }));
  const { client, newRequest, close, evidence } = await openFixture(upstream, "fixture-model", 2);
  try {
    await expect(finishRequest(client)).resolves.toEqual({ status: 502, body: "" });
    expect(evidence).not.toHaveBeenCalled();
    await expect(finishRequest(newRequest())).resolves.toEqual({ status: 200, body: completedEvent });
    expect(evidence.mock.calls).toEqual([[completionEvidence(2)]]);
  } finally {
    await close();
  }
});

it("does not record a completed event served without the requested streaming mode", async () => {
  const { client, close, evidence } = await openFixture(
    async () => new Response(completedEvent, { headers: sse }), "fixture-model", 2);
  try {
    await expect(finishRequest(client, false)).resolves.toEqual({ status: 200, body: completedEvent });
    expect(evidence).not.toHaveBeenCalled();
  } finally {
    await close();
  }
});

it.each(["disconnect", "upstream interrupt", "revocation"] as const)("does not record a rehearsal on %s before flushing its terminal event", async ending => {
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  let signal: AbortSignal | null | undefined;
  const source = new ReadableStream<Uint8Array>({ start(controller) {
    stream = controller;
    controller.enqueue(Buffer.from(firstEvent));
  } });
  const { client, close, evidence, revoke } = await openFixture(async (_url, init) => {
    signal = init?.signal;
    return new Response(source, { headers: sse });
  }, "fixture-model", 2);
  let received = "";
  let interrupted = false;
  client.on("response", response => {
    response.on("data", chunk => { received += chunk; });
    response.on("error", () => { interrupted = true; });
  });
  try {
    client.end(JSON.stringify({ model: "fixture-model", stream: true }));
    await vi.waitFor(() => expect(received).toBe(firstEvent));
    stream.enqueue(Buffer.from(completedEvent));
    await expect(wait(20).then(() => received)).resolves.toBe(firstEvent);
    if (ending === "disconnect") {
      client.destroy();
      await vi.waitFor(() => expect(signal?.aborted).toBe(true));
    } else if (ending === "upstream interrupt") {
      stream.error(new Error("synthetic provider error"));
      await vi.waitFor(() => expect(interrupted).toBe(true));
    } else {
      await revoke();
      expect(signal?.aborted).toBe(true);
      stream.close();
      await vi.waitFor(() => expect(interrupted).toBe(true));
    }
    expect(received).toBe(firstEvent);
    expect(evidence).not.toHaveBeenCalled();
  } finally {
    await close();
  }
});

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

it("reserves a tool-free closing response after two full rehearsal tool turns", async () => {
  const upstream = vi.fn<typeof fetch>(async () => new Response(completedEvent, { headers: sse }));
  const fixture = await openFixture(upstream, "fixture-model", 3, "worker");
  try {
    const fields = { tool_choice: "auto", tools: [{ type: "function", name: "exec_command" }] };
    for (const request of [fixture.client, fixture.newRequest(), fixture.newRequest()]) {
      expect((await finishRequest(request, true, fields)).status).toBe(200);
    }
    expect((await finishRequest(fixture.newRequest())).status).toBe(403);
    expect(upstream.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).tool_choice))
      .toEqual(["auto", "auto", "none"]);
    expect(fixture.evidence.mock.calls).toEqual([[completionEvidence(1)], [completionEvidence(2)], [completionEvidence(3)]]);
  } finally {
    await fixture.close();
  }
});
