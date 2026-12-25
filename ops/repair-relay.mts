/** Standalone Node 24 service for ops-scripts. Board creation and lookup only. No shell, no tools, no approval writer. */
import { createHash, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { isPrivateHost } from "../collector/config.mts";
import { isAllowedSourceUrl } from "../src/server/source-url.ts";

type Job = { incident: string; kind: "node" | "task"; id: string; owner: string; description: string; title: string; approval: boolean };
interface Rule { node: string; reason: string; owner: string; recipe: string; safe: boolean; reversible: boolean; confidence: number }
export function dispatch(job: Job, rules: Rule[]) {
  // Confidence may only come from the operator's own rule for the exact incident class, never from chat.
  const allowed = !job.approval && ["DevOps", "Ops Watcher"].includes(job.owner) && job.kind === "node" && rules.find((r) => r &&
    r.node === job.id && r.reason === job.description && job.owner === r.owner && r.safe === true && r.reversible === true &&
    typeof r.confidence === "number" && r.confidence > 0.70 && r.confidence <= 1 && typeof r.recipe === "string" && /^[a-z][a-z0-9_-]{0,63}$/.test(r.recipe));
  return allowed ? { mode: "run_and_report", recipe: allowed.recipe, reportRequired: true }
    : { mode: "approval_required", reportRequired: true };
}
const digest = (s: string) => createHash("sha256").update(s).digest();
const valid = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);

export function serveRepairs(url: string, receive: string, send: string, rules: Rule[]) {
  if (!isAllowedSourceUrl(url) || new URL(url).search || new URL(url).hash || receive.length < 32 || send.length < 32 || send === receive) throw Error("Invalid relay configuration");
  return createServer(async (req, res) => {
    const reply = (code: number, data: object = {}) => res.writeHead(code, { "Cache-Control": "no-store", "Content-Type": "application/json" }).end(JSON.stringify(data));
    if (!timingSafeEqual(digest(`Bearer ${receive}`), digest(req.headers.authorization ?? ""))) return reply(401);
    try {
      const here = new URL(req.url ?? "/", "http://localhost");
      if (here.pathname !== "/repairs" || !["GET", "POST"].includes(req.method ?? "")) return reply(404);
      const upstream = new URL(url);
      let body: string | undefined;
      const headers: Record<string, string> = { Authorization: `Bearer ${send}`, "Content-Type": "application/json" };
      const id = req.method === "POST" ? req.headers["idempotency-key"] : here.searchParams.get("incident");
      if (!valid(id)) return reply(400);
      if (req.method === "POST") {
        if (!(Number(req.headers["content-length"]) <= 8192)) return reply(413);
        const parts: Buffer[] = []; for await (const chunk of req) parts.push(chunk);
        const job = JSON.parse(Buffer.concat(parts).toString("utf8")) as Job;
        if (job.incident !== id || !["node", "task"].includes(job.kind) || typeof job.approval !== "boolean" ||
          ![job.id, job.owner, job.description, job.title].every((s) => typeof s === "string" && s.length && s.length <= 600)) return reply(400);
        headers["Idempotency-Key"] = id;
        body = JSON.stringify({ incident: id, kind: job.kind, id: job.id, title: job.title, description: job.description,
          owner: job.approval ? "Kostadin" : job.owner, ...dispatch(job, rules) });
      } else upstream.searchParams.set("incident", id);
      const result = await fetch(upstream, { method: req.method, headers, body, redirect: "error", signal: AbortSignal.timeout(5000) });
      if (result.status === 404 && req.method === "GET") return reply(404);
      if (!result.ok) return reply(502);
      const ticket = await result.json() as Record<string, unknown>;
      if (ticket.incident !== id) return reply(502);
      return reply(200, { incident: id, id: ticket.id, status: ticket.status, url: ticket.url });
    } catch { return reply(502); }
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { REPAIR_HOST: host = "127.0.0.1", REPAIR_PORT: port = "8789", REPAIR_BOARD_URL: url = "",
    REPAIR_READ_FILE: incoming, REPAIR_BOARD_FILE: outgoing, REPAIR_RULES_FILE: list } = process.env;
  if (!incoming || !outgoing || !isPrivateHost(host)) throw Error("Private listener and two separate credentials required");
  const read = (p: string) => readFileSync(p, "utf8").trim();
  serveRepairs(url, read(incoming), read(outgoing), list ? JSON.parse(read(list)) as Rule[] : []).listen(Number(port), host);
}
