/** Three loopback identities, one per review route. Never forward caller-supplied text or raw RPC. */
import { createHash, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { isReview } from "./jarvis-dispatch.mts";
import { AGENTS, reportFor, reviewParams, taskRequest } from "./repair-archestra.mts";
import { checkService, type Service } from "./repair-board.mts";
import { localJson } from "./repair-scope.mts";

export interface A2aRoute { owner: typeof AGENTS[number]; agent: string; key: string }
const digest = (s: string) => createHash("sha256").update(s).digest();
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

export function a2aProxy(db: DatabaseSync, upstream: Service, routes: A2aRoute[]) {
  checkService(upstream);
  const origin = new URL(upstream.url).origin;
  if ((upstream.url !== origin && upstream.url !== `${origin}/`) || routes.length !== AGENTS.length ||
      !AGENTS.every(owner => routes.some(r => r.owner === owner))) throw Error("Expected the Archestra origin and three review routes");
  const seenAgents = new Set<string>(), seenKeys = new Set<string>([upstream.key]);
  const bound = routes.map(({ owner, agent, key }) => {
    if (!UUID.test(agent) || key.length < 32 || /\s/.test(key) || seenAgents.has(agent.toLowerCase()) || seenKeys.has(key))
      throw Error("Each A2A identity needs its own agent and key");
    seenAgents.add(agent.toLowerCase()); seenKeys.add(key);
    const path = `/v2/a2a/${agent.toLowerCase()}`;
    return { owner, path, service: { url: origin + path, key: upstream.key }, auth: digest(`Bearer ${key}`) };
  });

  // A route may read only runs it actually started. Never persist an instruction, response or key.
  db.exec(`PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS review_runs (
      incident TEXT PRIMARY KEY, taskId TEXT NOT NULL UNIQUE, owner TEXT NOT NULL, path TEXT NOT NULL, run TEXT UNIQUE
    ) STRICT;`);
  const claim = db.prepare("INSERT OR IGNORE INTO review_runs(incident,taskId,owner,path) VALUES(?,?,?,?)");
  const confirm = db.prepare("UPDATE review_runs SET run=? WHERE incident=? AND run IS NULL");
  const lookup = db.prepare("SELECT incident,taskId FROM review_runs WHERE run=? AND owner=? AND path=?");

  return createServer({ requestTimeout: 15_000, maxHeaderSize: 8192 }, async (req, res) => {
    const reply = (code: number, data: object = {}) =>
      res.writeHead(code, { "Cache-Control": "no-store", "Content-Type": "application/json" }).end(JSON.stringify(data));
    const route = bound.find(r => r.path === req.url);
    if (req.method !== "POST" || !route) return reply(404);
    if (req.headersDistinct.authorization?.length !== 1 || !timingSafeEqual(route.auth, digest(req.headers.authorization ?? ""))) return reply(401);
    try {
      const input = await localJson(req);
      if ("error" in input) return reply(input.error);
      const rpc = input.value;
      if (!object(rpc) || Object.keys(rpc).length !== 4 || rpc.jsonrpc !== "2.0" || typeof rpc.id !== "string" ||
          !UUID.test(rpc.id) || !object(rpc.params)) return reply(400);
      const { id, method, params } = rpc;
      if (method === "SendMessage") {
        const message = params.message;
        const part = object(message) && Array.isArray(message.parts) ? message.parts[0] : null;
        const job = object(part) ? part.data : null;
        if (!isReview(job) || job.owner !== route.owner || !isDeepStrictEqual(params, reviewParams(job, id, "proxy"))) return reply(403);
        // An uncertain send is never permission to send again, not even via another route or after restart.
        if (!claim.run(job.incident, job.taskId, route.owner, route.path).changes) return reply(409);
        const task = await taskRequest(route.service, id, method, reviewParams(job, id, "agent"));
        if (!["TASK_STATE_SUBMITTED", "TASK_STATE_WORKING", "TASK_STATE_COMPLETED"].includes(task.state) ||
            !confirm.run(task.id, job.incident).changes) return reply(502);
        return reply(200, { jsonrpc: "2.0", id, result: { task: { id: task.id, status: { state: task.state } } } });
      }
      if (method !== "GetTask" || typeof params.id !== "string" || params.historyLength !== 0 || Object.keys(params).length !== 2)
        return reply(403);
      const job = lookup.get(params.id, route.owner, route.path);
      if (!job || typeof job.incident !== "string" || typeof job.taskId !== "string") return reply(404);
      const task = await taskRequest(route.service, id, method, { id: params.id, historyLength: 0 });
      if (task.id !== params.id) return reply(502);
      const report = task.state === "TASK_STATE_COMPLETED" && reportFor(task.artifacts, { incident: job.incident, taskId: job.taskId });
      const artifacts = report ? [{ name: "agent-response", parts: [{ text: JSON.stringify(report) }] }] : [];
      return reply(200, { jsonrpc: "2.0", id, result: { id: task.id, status: { state: task.state }, artifacts } });
    } catch { return reply(502); }
  });
}

export function a2aSettings(env: Record<string, string | undefined>,
  read = (p: string) => readFileSync(p, "utf8").trim()) {
  const { A2A_PROXY_HOST: host = "127.0.0.1", A2A_PROXY_UPSTREAM_URL: url,
    A2A_PROXY_UPSTREAM_FILE: upstreamFile, A2A_PROXY_STORE: store } = env;
  const port = Number(env.A2A_PROXY_PORT ?? 8791);
  if (host !== "127.0.0.1" || port !== 8791 || !url || !upstreamFile?.startsWith("/") ||
      !store?.startsWith("/") || store !== `${env.STATE_DIRECTORY}/reviews.db`)
    throw Error("Loopback A2A proxy with private storage and separate upstream credential required");
  const route = (owner: A2aRoute["owner"], name: string): A2aRoute => {
    const agent = env[`A2A_PROXY_${name}_AGENT`], file = env[`A2A_PROXY_${name}_FILE`];
    if (!agent || !file?.startsWith("/")) throw Error("Missing pinned A2A route");
    return { owner, agent, key: read(file) };
  };
  return { host, port, store, upstream: { url, key: read(upstreamFile) },
    routes: [route("DevOps", "DEVOPS"), route("Ops Watcher", "WATCHER"), route("Jarvis", "JARVIS")] };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const cfg = a2aSettings(process.env);
  process.umask(0o077);
  a2aProxy(new DatabaseSync(cfg.store), cfg.upstream, cfg.routes).listen(cfg.port, cfg.host);
}
