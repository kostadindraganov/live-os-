/** Private Node 24 service. No shell, model, general tool access or approval writer. */
import { createHash, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { isPrivateHost } from "../collector/config.mts";
import { FACTORY_OPS_PROJECT } from "../collector/work.mts";
import { PROBLEM_KINDS, REPAIR_LABEL, type Receipt } from "../src/lib/repair.ts";
import { type Board, type Order, type Service, checkService, exchange, KaneoBoard, NotConnected } from "./repair-board.mts";
import { BOARD_API, DISPATCH_URL } from "./repair-scope.mts";

type Job = Omit<Order, "mode" | "recipe" | "reportRequired"> & { approval: boolean };
interface Rule { node: string; reason: string; owner: string; recipe: string; safe: boolean; reversible: boolean; confidence: number }
export function dispatch(job: Job, rules: Rule[]) {
  const allowed = !job.approval && ["DevOps", "Ops Watcher"].includes(job.owner) && job.kind === "node" && job.status === "blocked" &&
    rules.find((r) => r && r.node === job.id && r.reason === job.description && job.owner === r.owner && r.safe === true &&
      r.reversible === true && typeof r.confidence === "number" && r.confidence > 0.70 && r.confidence <= 1 &&
      typeof r.recipe === "string" && /^[a-z][a-z0-9_-]{0,63}$/.test(r.recipe) && !/stop|delete|drop|remove|revoke|disable|destroy|grant|purge|pay/.test(r.recipe));
  return allowed ? { mode: "run_and_report" as const, recipe: allowed.recipe, reportRequired: true as const }
    : { mode: "approval_required" as const, reportRequired: true as const };
}
const digest = (s: string) => createHash("sha256").update(s).digest();
const valid = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
const ticket = (v: unknown): v is string => typeof v === "string" && /^[a-z0-9._:#-]{1,80}$/i.test(v);

/** Existing scoped board adapter. It must support PUT separately; never fall back to POST for a deferral. */
function external(service: Service): Board {
  checkService(service);
  const call = async (id: string, order?: Order) => {
    const url = new URL(service.url);
    if (!order) url.searchParams.set("incident", id);
    const result = await exchange({ ...service, url: url.href }, !order ? "GET" : order.mode === "defer" ? "PUT" : "POST", id, order);
    if (!result) return null;
    if (result.incident !== id || !ticket(result.id) || typeof result.url !== "string" || typeof result.status !== "string" ||
      !Object.hasOwn(REPAIR_LABEL, result.status)) throw Error("No confirmed task");
    return { incident: id, id: result.id, url: result.url, status: result.status as Receipt["status"] };
  };
  return { find: (id) => call(id), put: async (order) => (await call(order.incident, order))! };
}

export function repairServer(board: Board, receive: string, rules: Rule[]) {
  if (receive.length < 32 || /\s/.test(receive) || !Array.isArray(rules)) throw Error("Invalid relay configuration");
  const expected = digest(`Bearer ${receive}`);
  return createServer({ requestTimeout: 10_000, maxHeaderSize: 8192 }, async (req, res) => {
    const reply = (code: number, data: object = {}) => res.writeHead(code, { "Cache-Control": "no-store", "Content-Type": "application/json" }).end(JSON.stringify(data));
    if (!timingSafeEqual(expected, digest(req.headers.authorization ?? ""))) return reply(401);
    try {
      const here = new URL(req.url ?? "/", "http://localhost");
      if (here.pathname !== "/repairs" || !["GET", "POST", "PUT"].includes(req.method ?? "")) return reply(404);
      const id = req.method === "GET" ? here.searchParams.get("incident") : req.headers["idempotency-key"];
      if (!valid(id)) return reply(400);
      if (req.method === "GET") {
        const result = await board.find(id);
        return result ? reply(200, result) : reply(404);
      }
      if (!(Number(req.headers["content-length"]) <= 32768)) return reply(413);
      const parts: Buffer[] = [];
      for await (const chunk of req) parts.push(chunk);
      const job = JSON.parse(Buffer.concat(parts).toString("utf8")) as Job & { action?: string; plain?: unknown };
      const defer = req.method === "PUT";
      if (job.incident !== id || (job.action ?? "fix") !== (defer ? "later" : "fix") || !PROBLEM_KINDS.includes(job.kind) ||
        typeof job.approval !== "boolean" || !["DevOps", "Ops Watcher", "Jarvis", "Kostadin"].includes(job.owner) ||
        ![job.title, job.source, job.description].every((s) => typeof s === "string" && s.length && s.length <= 4000) ||
        typeof job.id !== "string" || !/^#?[a-z0-9][a-z0-9._:/-]{0,119}$/i.test(job.id) || !Number.isFinite(Date.parse(job.since)) ||
        !["error", "suspicious", "blocked"].includes(job.status) || !["blocked", "attention"].includes(job.severity) ||
        (job.ticket !== undefined && !ticket(job.ticket))) return reply(400);
      const plan = defer ? { mode: "defer" as const, reportRequired: true as const } : dispatch(job, rules);
      const result = await board.put({ incident: id, kind: job.kind, id: job.id, title: job.title, description: job.description,
        source: job.source, since: job.since, severity: job.severity, status: job.status, ticket: job.ticket,
        owner: job.approval ? "Kostadin" : job.owner, ...(defer && job.plain === true && { plain: true as const }), ...plan });
      if (result.incident !== id || (job.ticket && job.ticket !== result.id) || (defer && result.status !== "deferred")) return reply(502);
      return reply(200, result);
    } catch (e) { return e instanceof NotConnected ? reply(503, { error: "not_connected" }) : reply(502); }
  });
}

export function serveRepairs(url: string, receive: string, send: string, rules: Rule[]) {
  if (receive === send) throw Error("Separate credentials required");
  return repairServer(external({ url, key: send }), receive, rules);
}

/** The installed profile never falls back to a generic board, a second ledger or an executable recipe. */
export function relaySettings(env: Record<string, string | undefined>, factory: boolean,
  read = (p: string) => readFileSync(p, "utf8").trim()) {
  const { REPAIR_HOST: host = "127.0.0.1", REPAIR_BOARD_URL: url, REPAIR_KANEO_API: api,
    REPAIR_READ_FILE: incoming, REPAIR_BOARD_FILE: outgoing, REPAIR_RULES_FILE: list,
    REPAIR_PROJECT: project, REPAIR_TASK_LINK: taskLink, REPAIR_STORE: path,
    REPAIR_DISPATCH_URL: route, REPAIR_DISPATCH_FILE: agent } = env;
  const port = Number(env.REPAIR_PORT ?? 8789);
  if (!incoming || !outgoing || !isPrivateHost(host) || !Number.isInteger(port) || port < 1 || port > 65535 || !!api === !!url)
    throw Error("Private listener and one board route required");
  if (factory && (api !== BOARD_API || project !== FACTORY_OPS_PROJECT || !taskLink?.endsWith(`/project/${project}/task/{id}`) ||
      route !== DISPATCH_URL || list || !env.STATE_DIRECTORY || path !== `${env.STATE_DIRECTORY}/deliveries.db`))
    throw Error("Factory Ops requires a pinned project, state directory and review-only Jarvis dispatch");
  if (!!route !== !!agent || (url && route)) throw Error("Incomplete or unused dispatcher route");
  const receive = read(incoming), send = read(outgoing), rules = list ? JSON.parse(read(list)) as Rule[] : [];
  if (receive === send || receive.length < 32 || /\s/.test(receive)) throw Error("Separate relay credential required");
  const config = { host, port, receive, rules };
  if (url) return { ...config, external: { url, key: send } };
  if (!api || !project || !taskLink || !path?.startsWith("/")) throw Error("Incomplete Kaneo mapping");
  const dispatch = route && agent ? { url: route, key: read(agent) } : undefined;
  if (dispatch && (dispatch.key === receive || dispatch.key === send)) throw Error("Separate dispatcher credential required");
  return { ...config, path, kaneo: { api: { url: api, key: send }, project, taskLink, dispatch } };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.slice(2).some((arg) => arg !== "--factory")) throw Error("Unknown repair profile");
  const cfg = relaySettings(process.env, process.argv.includes("--factory"));
  process.umask(0o077);
  const board = "external" in cfg ? external(cfg.external) : new KaneoBoard(new DatabaseSync(cfg.path), cfg.kaneo);
  repairServer(board, cfg.receive, cfg.rules).listen(cfg.port, cfg.host);
}
