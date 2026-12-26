/** Isolated A2A identities for the repair dispatcher.
 *
 * Archestra agents are org-scoped, so one Archestra key could call every
 * agent. The dispatcher therefore never holds that key. This loopback proxy
 * holds it and issues three local keys, each bound to exactly one pinned
 * agent UUID: a key for DevOps cannot reach the Ops Watcher or Jarvis
 * route, and only SendMessage/GetTask JSON-RPC passes. No other path,
 * method or agent is reachable through a dispatcher identity.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { checkService, type Service } from "./repair-board.mts";

export interface A2aRoute { agent: string; key: string }
const digest = (s: string) => createHash("sha256").update(s).digest();
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export function a2aProxy(upstream: Service, routes: A2aRoute[],
  forward: typeof fetch = fetch) {
  checkService(upstream);
  const origin = new URL(upstream.url);
  if (origin.pathname !== "/" || routes.length !== 3) throw Error("Expected the Archestra origin and three routes");
  const seenAgents = new Set<string>(), seenKeys = new Set<string>([upstream.key]);
  const bound = routes.map((route) => {
    if (!UUID.test(route.agent) || route.key.length < 32 || /\s/.test(route.key) ||
        seenAgents.has(route.agent.toLowerCase()) || seenKeys.has(route.key))
      throw Error("Each A2A identity needs its own agent and key");
    seenAgents.add(route.agent.toLowerCase()); seenKeys.add(route.key);
    return { agent: route.agent.toLowerCase(), auth: digest(`Bearer ${route.key}`) };
  });

  return createServer({ requestTimeout: 15_000, maxHeaderSize: 8192 }, async (req, res) => {
    const reply = (code: number, data: object = {}) =>
      res.writeHead(code, { "Cache-Control": "no-store", "Content-Type": "application/json" }).end(JSON.stringify(data));
    const here = new URL(req.url ?? "/", "http://localhost");
    const match = /^\/v2\/a2a\/([0-9a-f-]{36})$/i.exec(here.pathname);
    if (req.method !== "POST" || !match || here.search) return reply(404);
    const route = bound.find((r) => r.agent === match[1]!.toLowerCase());
    if (!route) return reply(404); // no other agent exists through this proxy
    if (!timingSafeEqual(route.auth, digest(req.headers.authorization ?? ""))) return reply(401);
    try {
      if (!(Number(req.headers["content-length"]) <= 32768)) return reply(413);
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = Buffer.concat(chunks);
      const rpc: unknown = JSON.parse(body.toString("utf8"));
      if (!rpc || typeof rpc !== "object" || Array.isArray(rpc)) return reply(400);
      const { method } = rpc as { method?: unknown };
      if (method !== "SendMessage" && method !== "GetTask") return reply(403);
      const answer = await forward(`${origin.origin}/v2/a2a/${route.agent}`, {
        method: "POST", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(10_000),
        headers: { Authorization: `Bearer ${upstream.key}`, "A2A-Version": "1.0",
          "Content-Type": "application/json", Accept: "application/json" },
        body,
      });
      const parts: Buffer[] = [];
      let size = 0;
      for await (const chunk of answer.body ?? []) {
        if ((size += chunk.length) > 256 * 1024) { await answer.body?.cancel(); return reply(502); }
        parts.push(Buffer.from(chunk));
      }
      res.writeHead(answer.status, { "Cache-Control": "no-store", "Content-Type": "application/json" })
        .end(Buffer.concat(parts));
    } catch {
      return reply(502);
    }
  });
}

export function a2aSettings(env: Record<string, string | undefined>,
  read = (p: string) => readFileSync(p, "utf8").trim()) {
  const { A2A_PROXY_HOST: host = "127.0.0.1", A2A_PROXY_UPSTREAM_URL: url,
    A2A_PROXY_UPSTREAM_FILE: upstreamFile } = env;
  const port = Number(env.A2A_PROXY_PORT ?? 8791);
  if (host !== "127.0.0.1" || !Number.isInteger(port) || port < 1 || port > 65535 || !url || !upstreamFile)
    throw Error("Loopback A2A proxy with a separate upstream credential required");
  const route = (name: string): A2aRoute => {
    const agent = env[`A2A_PROXY_${name}_AGENT`], file = env[`A2A_PROXY_${name}_FILE`];
    if (!agent || !file) throw Error("Missing pinned A2A route");
    return { agent, key: read(file) };
  };
  return { host, port, upstream: { url, key: read(upstreamFile) },
    routes: [route("DEVOPS"), route("WATCHER"), route("JARVIS")] };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const cfg = a2aSettings(process.env);
  process.umask(0o077);
  a2aProxy(cfg.upstream, cfg.routes).listen(cfg.port, cfg.host);
}
