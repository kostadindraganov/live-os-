// The door between the answer checks of the collector and 9Router. Runs on ops-scripts as its own service.
// 9Router names the underlying model in its answer, not the combo that was asked, so the collector cannot
// confirm the route. This program lets one tiny question through to one allowed combo, and confirms which one.
//
// Order of safety: key, the exact control question, allowlist and its cost, one slot a minute
// (a paid route also needs the operator's yes here and then one slot in six hours), and only then 9Router.
import { createHash, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { type IncomingMessage, type Server, createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { aliases } from "./answers.mts";
import { isPrivateHost } from "./config.mts";
import { ReadError, request } from "./http.mts";

export interface ProxyConfig { host: string; port: number; key: string; upstream: { url: string; key: string }; routes: Map<string, "free" | "metered">; allowMetered: boolean }

const PATH = "/v1/chat/completions";
const COMBO = "ninerouter/combo/";
const EVERY_MS = 60_000;
/** The same paid budget the collector keeps, kept here too: this door must not be a way around it. */
const PAID_EVERY_MS = 6 * 3600_000;
/** Shorter than the 10 seconds of the collector, so that it hears our answer and not a silence. */
const TIMEOUT_MS = 9_000;
const MAX_QUESTION = 4096;
const MAX_ANSWER = 16_384;

type Env = Record<string, string | undefined>;

/** Only from a file (systemd credentials), never from the environment. */
function keyFrom(env: Env, name: string): string {
  const file = env[name];
  if (!file) throw new Error(`${name} is missing`);
  const value = readFileSync(file, "utf8").trim();
  if (!value || /\s/.test(value)) throw new Error(`${name} must hold one line without spaces`);
  return value;
}

export function readProxyConfig(env: Env): ProxyConfig {
  const host = env.PROBE_PROXY_HOST?.trim() || "127.0.0.1";
  if (!isPrivateHost(host)) throw new Error("PROBE_PROXY_HOST must be one private or Tailscale address of this machine");
  const port = Number(env.PROBE_PROXY_PORT ?? 8788);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("PROBE_PROXY_PORT is not a port");

  const raw = env.PROBE_PROXY_UPSTREAM_URL?.trim() ?? "";
  if (!URL.canParse(raw)) throw new Error("PROBE_PROXY_UPSTREAM_URL is not an address");
  const url = new URL(raw);
  if (url.username || url.password || url.search || url.hash) throw new Error("PROBE_PROXY_UPSTREAM_URL must not carry a key or a query");
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isPrivateHost(url.hostname))) {
    throw new Error("PROBE_PROXY_UPSTREAM_URL must be https, or http on a private or Tailscale address");
  }
  if (!url.pathname.endsWith(PATH)) throw new Error(`PROBE_PROXY_UPSTREAM_URL must end with ${PATH}`);

  const key = keyFrom(env, "PROBE_PROXY_KEY_FILE");
  if (key.length < 32) throw new Error("PROBE_PROXY_KEY_FILE needs at least 32 characters");
  const upstreamKey = keyFrom(env, "PROBE_PROXY_UPSTREAM_KEY_FILE");
  if (upstreamKey === key) throw new Error("The two keys of the probe proxy must differ");

  let rows: unknown;
  try { rows = JSON.parse(readFileSync(env.PROBE_PROXY_ALLOWLIST_FILE ?? "", "utf8")); } catch { throw new Error("PROBE_PROXY_ALLOWLIST_FILE is not readable JSON"); }
  // The collector may share this file, so agents and single models can stand in it. They are never let through here.
  const routes = new Map(aliases(rows).filter((a) => a.node.startsWith(COMBO)).map((a) => [a.route, a.cost] as const));
  if (routes.size === 0) throw new Error(`PROBE_PROXY_ALLOWLIST_FILE has no ${COMBO}... route`);
  // A paid route is asked only with the operator's yes at this door too, not only in the collector.
  const allowMetered = env.PROBE_PROXY_ALLOW_METERED?.trim() === "yes";
  return { host, port, key, upstream: { url: url.href, key: upstreamKey }, routes, allowMetered };
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const only = (o: Record<string, unknown>, keys: string[]) => Object.keys(o).every((k) => keys.includes(k));

/** The question as the collector asks it, or null. A field we do not know is refused, not passed on. */
function question(text: string): { model: string; content: string; max_tokens: number } | null {
  let body: unknown;
  try { body = JSON.parse(text); } catch { return null; }
  if (!isObject(body) || !only(body, ["model", "messages", "max_tokens", "stream", "store", "temperature", "tool_choice"])) return null;
  const { model, messages, max_tokens } = body;
  if (typeof model !== "string" || !model || body.stream !== false) return null;
  if ((body.store ?? false) !== false || (body.temperature ?? 0) !== 0 || (body.tool_choice ?? "none") !== "none") return null;
  if (typeof max_tokens !== "number" || !Number.isInteger(max_tokens) || max_tokens < 1 || max_tokens > 8) return null;
  const message: unknown = Array.isArray(messages) && messages.length === 1 ? messages[0] : null;
  if (!isObject(message) || !only(message, ["role", "content"]) || message.role !== "user") return null;
  const { content } = message;
  // The control question of the collector, word for word. Anything else is a general question
  // bought with the upstream key, however tiny, and is refused here.
  if (typeof content !== "string" || !/^Reply only: OK[0-9a-f]{4}$/.test(content)) return null;
  return { model, content, max_tokens };
}

async function read(req: IncomingMessage): Promise<string | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_QUESTION) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

const digest = (value: string) => createHash("sha256").update(value).digest();

export function serveProxy(config: ProxyConfig, log: (line: string) => void = console.error, clock = () => performance.now()): Server {
  const expected = digest(`Bearer ${config.key}`);
  let last: number | undefined;
  let lastPaid: number | undefined;
  return createServer({ requestTimeout: 10_000, maxHeaderSize: 8192 }, async (req, res) => {
    const send = (status: number, body: string, headers: Record<string, string> = {}) => {
      // An unread rest of a question must not be taken for the next one.
      if (!req.complete) res.setHeader("Connection", "close");
      res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...headers }).end(body);
    };
    try {
      if (!timingSafeEqual(digest(req.headers.authorization ?? ""), expected)) return send(401, '{"error":"unauthorized"}');
      if (req.url !== PATH) return send(404, '{"error":"not_found"}');
      if (req.method !== "POST") return send(405, '{"error":"post_only"}');
      const text = await read(req);
      const asked = text === null ? null : question(text);
      if (!asked) return send(400, '{"error":"bad_request"}');
      const route = asked.model;
      const cost = config.routes.get(route);
      if (cost === undefined || (cost === "metered" && !config.allowMetered)) return send(403, '{"error":"route_not_allowed"}');
      const now = clock();
      if (last !== undefined && now - last < EVERY_MS) {
        return send(429, '{"error":"rate_limited"}', { "Retry-After": String(Math.ceil((EVERY_MS - now + last) / 1000)) });
      }
      if (cost === "metered" && lastPaid !== undefined && now - lastPaid < PAID_EVERY_MS) {
        return send(429, '{"error":"rate_limited"}', { "Retry-After": String(Math.ceil((PAID_EVERY_MS - now + lastPaid) / 1000)) });
      }
      last = now; // Taken before sending: a failed question has cost its minute too.
      if (cost === "metered") lastPaid = now;

      const started = performance.now();
      const note = (result: string) => log(`[probe-proxy] ${route}: ${result}, ${Math.round(performance.now() - started)} ms`);
      try {
        // Built anew. `store` and `tool_choice` stay here: without tools some providers refuse the whole question over them.
        const reply = await request(config.upstream.url, { Authorization: `Bearer ${config.upstream.key}`, "X-LiveOS-Probe": "1" },
          { model: route, messages: [{ role: "user", content: asked.content }], max_tokens: asked.max_tokens, temperature: 0, stream: false },
          MAX_ANSWER, AbortSignal.timeout(TIMEOUT_MS));
        let body: unknown;
        try { body = JSON.parse(reply.text); } catch { /* not an answer, see below */ }
        if (!isObject(body) || body.error) throw new ReadError("unreadable", "no usable answer");
        note("answered");
        return send(200, reply.text, { "X-LiveOS-Route": route });
      } catch (error) {
        // Our own words only, see ReadError. The text of 9Router never gets out of here.
        const known = error instanceof ReadError ? error : new ReadError("unreachable", "failed");
        note(`${known.trouble}, ${known.message}`);
        // "Not supported" is no broken route. The collector knows 501 as such and keeps it unknown.
        if (known.status === 501) return send(501, '{"error":"unsupported"}');
        // "refused": 9Router works, but said no (key, limit, unknown route). That is no proof that the route is down.
        return send(502, '{"error":"upstream"}', known.trouble === "unreachable" ? {} : { "X-LiveOS-Upstream": "refused" });
      }
    } catch {
      // The caller went away in the middle of its question.
      res.destroy();
    }
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const config = readProxyConfig(process.env);
    const server = serveProxy(config);
    server.once("error", (error: NodeJS.ErrnoException) => {
      console.error(`[probe-proxy] cannot listen: ${error.code}`);
      process.exit(1);
    });
    server.listen(config.port, config.host, () => console.error(`[probe-proxy] listening, ${config.routes.size} routes`));
    const stop = () => { server.close(); process.exit(0); };
    process.on("SIGTERM", stop).on("SIGINT", stop);
  } catch (error) {
    console.error(`[probe-proxy] cannot run: ${(error as Error).message}`);
    process.exit(1);
  }
}
