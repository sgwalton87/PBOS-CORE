/**
 * Staging-only HTTP adapter for the in-process CodexModelLeaseBroker.
 * Host-header isolation is additional defense; admin Bearer auth remains mandatory.
 * All credential material is read only from protected, regular mounted secret files.
 * No mission execution, Genesis access or Cloud Run resource creation.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { once } from "node:events";
import { readFileSync, lstatSync } from "node:fs";
import { resolve } from "node:path";
import { CodexModelLeaseBroker, type RehearsalBrokerStream } from "../master-builder/codex-model-lease-broker";

const MAX_BODY = 1024 * 1024;
const UNSUCCESSFUL_RESPONSES = new Set(["response.failed", "response.incomplete", "response.cancelled", "response.canceled", "error"]);
// Cloud Run Secret Manager volumes are provider-managed and are commonly
// presented read-only (0444); unlike a user-created file, their mode cannot
// be changed with `gcloud run deploy`. Keep the mount root dedicated so a
// caller cannot point this adapter at arbitrary runtime files.
const SECRET_MOUNT_ROOT = "/var/run/secrets/mb03/";
export function isAllowedSecretMountPath(path: string): boolean {
  return resolve(path).startsWith(SECRET_MOUNT_ROOT);
}
export function isReadOnlySecretMode(mode: number): boolean {
  return (mode & 0o222) === 0;
}
function origin(name: string): string {
  const value = process.env[name];
  if (!value) throw Error(`Missing ${name}`);
  const url = new URL(value);
  if (url.protocol !== "https:" || url.origin !== value || url.port || url.username || url.password ||
      !/^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$/.test(url.hostname)) throw Error(`Invalid ${name}`);
  return value;
}
function privateSecret(name: string, minimum: number): string {
  const path = process.env[name];
  const resolved = path ? resolve(path) : "";
  if (!resolved || !isAllowedSecretMountPath(resolved)) throw Error(`Missing protected ${name}`);
  const meta = lstatSync(resolved);
  // Accept both a conventional 0400 file and Cloud Run's read-only managed
  // secret volume (0444). Any writable mode remains rejected.
  if (!meta.isFile() || meta.isSymbolicLink() || !isReadOnlySecretMode(meta.mode) || meta.size > 16384) {
    throw Error(`Invalid protected ${name}`);
  }
  const value = readFileSync(resolved, "utf8").trim();
  if (value.length < minimum) throw Error(`Invalid protected ${name}`);
  return value;
}

// Observe bounded SSE frames without rewriting response bytes. A well-formed
// terminal event distinguishes completion from a clean close after partial data.
class RehearsalStreamCompletion {
  private readonly decoder = new TextDecoder("utf-8", { fatal: true });
  private pending = "";
  private invalid = false;
  private completed = false;

  get sawCompletion(): boolean { return this.completed; }

  observe(chunk: Uint8Array): void {
    if (this.invalid) return;
    try { this.inspect(this.decoder.decode(chunk, { stream: true })); }
    catch { this.invalid = true; }
  }

  succeeded(): boolean {
    if (this.invalid) return false;
    try { this.inspect(this.decoder.decode()); }
    catch { return false; }
    return this.completed && !this.invalid && this.pending.trim() === "";
  }

  private inspect(text: string): void {
    const frames = (this.pending + text).split(/\r?\n\r?\n/);
    this.pending = frames.pop()!;
    if (this.pending.length > MAX_BODY) this.invalid = true;
    for (const frame of frames) {
      if (this.invalid) break;
      if (frame.length > MAX_BODY) {
        this.invalid = true;
        break;
      }
      const fields = frame.split(/\r?\n/);
      const event = fields.filter(line => line.startsWith("event:")).at(-1)?.slice(6).trim();
      const data = fields.filter(line => line.startsWith("data:")).map(line => line.slice(5).trimStart()).join("\n");
      if (!data && (!event || event === "ping" || event === "keepalive")) continue;
      if (!event && data === "[DONE]") {
        if (!this.completed) this.invalid = true;
        continue;
      }
      if (this.completed || (event && UNSUCCESSFUL_RESPONSES.has(event))) {
        this.invalid = true;
        break;
      }
      const result = JSON.parse(data) as { type?: string; response?: { status?: unknown } } | null;
      if (typeof result?.type !== "string" || !result.type || (event && event !== result.type) ||
          UNSUCCESSFUL_RESPONSES.has(result.type)) {
        this.invalid = true;
      } else if (result?.type === "response.completed") {
        this.completed = result.response?.status === "completed";
        this.invalid = !this.completed;
      }
    }
  }
}

function logRehearsalStream(evidence: RehearsalBrokerStream): void {
  process.stdout.write(JSON.stringify(evidence) + "\n");
}

export function createStagingModelBrokerHandler(broker: CodexModelLeaseBroker, adminOrigin: string, modelOrigin: string,
  recordRehearsalStream = logRehearsalStream) {
  if (adminOrigin === modelOrigin) throw Error("Distinct broker origins required");
  return async (req: IncomingMessage, res: ServerResponse) => {
    const worker = new AbortController();
    const onClose = () => {
      if (!res.writableFinished) worker.abort();
    };
    res.once("close", onClose);
    try {
      // Never trust forwarded-host headers for origin selection.
      const host = req.headers.host?.toLowerCase();
      const adminHost = new URL(adminOrigin).host;
      const modelHost = new URL(modelOrigin).host;
      if (host !== adminHost && host !== modelHost) { res.writeHead(403).end(); return; }
      if (req.method !== "POST" || !req.url || req.url.includes("?")) { res.writeHead(403).end(); return; }
      const path = new URL(req.url, `https://${host}`).pathname;
      const isAdmin = host === adminHost && (path === "/v1/codex/leases" || path === "/v1/codex/leases/revoke");
      const isModel = host === modelHost && path === "/v1/responses";
      if (!isAdmin && !isModel) { res.writeHead(403).end(); return; }
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req) {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        size += bytes.length;
        if (size > MAX_BODY) { res.writeHead(413).end(); return; }
        chunks.push(bytes);
      }
      const request = new Request(`https://${host}${req.url}`, {
        method: "POST",
        headers: { authorization: req.headers.authorization ?? "", "content-type": req.headers["content-type"] ?? "" },
        body: Buffer.concat(chunks), signal: worker.signal,
      });
      let rehearsal: { evidence: RehearsalBrokerStream; signal: AbortSignal } | undefined;
      const response = isAdmin ? await broker.administer(request) : await broker.respond(request, (evidence, signal) => {
        rehearsal = { evidence, signal };
      });
      res.statusCode = response.status;
      for (const key of ["content-type", "cache-control"] as const) {
        const value = response.headers.get(key);
        if (value) res.setHeader(key, value);
      }
      res.setHeader("cache-control", "no-store");
      if (response.body) {
        const source = Readable.fromWeb(response.body, { signal: worker.signal });
        const completion = rehearsal && new RehearsalStreamCompletion();
        const terminalChunks: Buffer[] = [];
        let terminalBytes = 0;
        let sentBytes = false;
        for await (const chunk of source) {
          if (!chunk.length) continue;
          completion?.observe(chunk);
          sentBytes = true;
          // Codex drops the stream as soon as it reads response.completed.
          // Hold the chunk completing that frame so it reaches Codex together
          // with HTTP EOF, after the upstream closes without invalid trailing data.
          if (completion?.sawCompletion) {
            terminalBytes += chunk.length;
            if (terminalBytes > MAX_BODY) throw Error("Rehearsal event stream tail is too large");
            terminalChunks.push(chunk);
          } else if (!res.write(chunk)) {
            await once(res, "drain", { signal: worker.signal });
          }
        }
        if (!sentBytes && response.headers.get("content-type")?.split(";")[0].trim().toLowerCase() === "text/event-stream") {
          throw Error("Empty upstream event stream");
        }
        if (rehearsal && terminalChunks.length) {
          if (!completion?.succeeded() || rehearsal.signal.aborted) throw Error("Unconfirmed rehearsal event stream completion");
          const finished = once(res, "finish", { signal: worker.signal });
          res.end(Buffer.concat(terminalChunks, terminalBytes));
          await finished;
          if (res.writableFinished && !rehearsal.signal.aborted) recordRehearsalStream(rehearsal.evidence);
        } else {
          res.end();
        }
      } else {
        res.end();
      }
    } catch {
      // Fail closed without request, credential, or upstream body disclosure.
      if (res.headersSent) res.destroy();
      else if (!res.destroyed) {
        res.removeHeader("content-type");
        res.writeHead(502, { "cache-control": "no-store" }).end();
      }
    } finally {
      res.off("close", onClose);
    }
  };
}

if (require.main === module) {
  const adminOrigin = origin("PBOS_MODEL_ADMIN_ORIGIN");
  const modelOrigin = origin("PBOS_MODEL_ORIGIN");
  const port = Number(process.env.PORT ?? "8080");
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error("Invalid PORT");
  const broker = new CodexModelLeaseBroker({
    adminCredential: privateSecret("PBOS_MODEL_BROKER_ADMIN_FILE", 32),
    openAiCredential: privateSecret("PBOS_MODEL_UPSTREAM_KEY_FILE", 16),
    modelOrigin,
    model: process.env.PBOS_WORKER_MODEL ?? "",
  });
  const server = createServer(createStagingModelBrokerHandler(broker, adminOrigin, modelOrigin));
  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;
  server.listen(port, "0.0.0.0");
}
