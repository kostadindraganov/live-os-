/** Restricted Kaneo gateway on the operator host.
 *
 * The relay and the dispatcher never hold a general Kaneo credential. This
 * process is the only holder of the upstream Archestra identity, whose MCP
 * gateway exposes exactly kaneo create_task + get_task. Even that identity
 * cannot widen the surface here: the gateway pins one project, accepts only
 * an unassigned backlog create with title/description/status/priority, and
 * reads back only tasks it created itself (recorded durably, by id).
 *
 * Two inbound identities, both local random keys:
 *   board-key  POST /task/{project} + GET /task/{id}   (the relay)
 *   verify-key GET /task/{id} only                     (the dispatcher)
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { FACTORY_OPS_PROJECT } from "../collector/work.mts";
import { callEach } from "../collector/readers.mts";
import { checkService, type Service } from "./repair-board.mts";

export interface GatewayTools { create: string; get: string }
export interface GatewayConfig {
  boardKey: string; verifyKey: string; upstream: Service; project: string; tools: GatewayTools;
}
type Call = (name: string, args: Record<string, unknown>) => Promise<unknown>;

const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const digest = (s: string) => createHash("sha256").update(s).digest();
const opaque = (v: unknown): v is string => typeof v === "string" && /^[a-z0-9][a-z0-9_-]{0,95}$/i.test(v);

/** Kaneo answers may wrap the task; only the fields the relay verifies leave here. */
function normalize(raw: unknown, project: string) {
  let task = raw;
  for (let i = 0; i < 3 && object(task); i++) {
    const inner = task.task ?? task.result ?? task.data;
    if (!object(inner)) break;
    task = inner;
  }
  if (!object(task) || !opaque(task.id) || typeof task.number !== "number" ||
      !Number.isSafeInteger(task.number) || task.number <= 0 ||
      task.projectId !== project || typeof task.status !== "string" ||
      typeof task.description !== "string") throw Error("Upstream task not confirmed");
  return {
    id: task.id, number: task.number, projectId: project, status: task.status,
    title: typeof task.title === "string" ? task.title : "",
    description: task.description,
    userId: typeof task.userId === "string" ? task.userId : null,
    assigneeId: typeof task.assigneeId === "string" ? task.assigneeId : null,
    ...(opaque(task.workspaceId) ? { workspaceId: task.workspaceId } : {}),
  };
}

export function kaneoGateway(db: DatabaseSync, cfg: GatewayConfig, call?: Call) {
  const { boardKey, verifyKey, upstream, project, tools } = cfg;
  checkService(upstream);
  if (project !== FACTORY_OPS_PROJECT) throw Error("Gateway is pinned to Factory Ops");
  for (const key of [boardKey, verifyKey])
    if (key.length < 32 || /\s/.test(key)) throw Error("Separate gateway credential required");
  if (boardKey === verifyKey || boardKey === upstream.key || verifyKey === upstream.key)
    throw Error("Separate gateway credential required");
  if (!/^[a-z0-9_]+__create_task$/.test(tools.create) || !/^[a-z0-9_]+__get_task$/.test(tools.get))
    throw Error("Expected only the Kaneo create/get task tools");
  const upstreamCall: Call = call ?? (async (name, args) => {
    const [result] = await callEach(upstream, [{ name, args }]);
    if (result instanceof Error) throw result;
    return result;
  });
  db.exec(`PRAGMA busy_timeout = 3000; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;
    CREATE TABLE IF NOT EXISTS created_tasks (
      idempotency TEXT PRIMARY KEY, task TEXT UNIQUE, phase TEXT NOT NULL
    ) STRICT;`);
  const boardDigest = digest(`Bearer ${boardKey}`), verifyDigest = digest(`Bearer ${verifyKey}`);

  return createServer({ requestTimeout: 15_000, maxHeaderSize: 8192 }, async (req, res) => {
    const reply = (code: number, data: object = {}) =>
      res.writeHead(code, { "Cache-Control": "no-store", "Content-Type": "application/json" }).end(JSON.stringify(data));
    const auth = digest(req.headers.authorization ?? "");
    const isBoard = timingSafeEqual(boardDigest, auth), isVerify = timingSafeEqual(verifyDigest, auth);
    if (!isBoard && !isVerify) return reply(401);
    try {
      const here = new URL(req.url ?? "/", "http://localhost");
      const parts = here.pathname.split("/").filter(Boolean);
      if (parts.length !== 2 || parts[0] !== "task" || here.search) return reply(404);

      if (req.method === "POST") {
        if (!isBoard) return reply(403); // verify identity is read-only
        if (parts[1] !== project) return reply(403); // one pinned project, no other
        const idempotency = req.headers["idempotency-key"];
        if (typeof idempotency !== "string" || !/^[a-f0-9]{64}$/.test(idempotency)) return reply(400);
        if (!(Number(req.headers["content-length"]) <= 32768)) return reply(413);
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk);
        const body: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (!object(body)) return reply(400);
        const keys = Object.keys(body).sort().join(",");
        if (keys !== "description,priority,status,title" || body.status !== "backlog" ||
            !["medium", "high"].includes(String(body.priority)) ||
            typeof body.title !== "string" || !body.title || body.title.length > 300 ||
            typeof body.description !== "string" || !body.description || body.description.length > 8000)
          return reply(400); // no assignment, dates, labels or automation fields pass
        const prior = db.prepare("SELECT task, phase FROM created_tasks WHERE idempotency=?")
          .get(idempotency) as { task: string | null; phase: string } | undefined;
        if (prior?.phase === "created" && prior.task) {
          // Same incident again: the same task, never a second create.
          return reply(200, normalize(await upstreamCall(tools.get, { taskId: prior.task }), project));
        }
        if (prior) return reply(409); // create outcome unknown; operator reconciles, no retry
        db.prepare("INSERT INTO created_tasks(idempotency, phase) VALUES (?, 'creating')").run(idempotency);
        let task;
        try {
          task = normalize(await upstreamCall(tools.create, {
            projectId: project, title: body.title, description: body.description,
            status: "backlog", priority: body.priority,
          }), project);
        } catch {
          // Ambiguous upstream outcome stays 'creating': a blind second POST
          // could duplicate the board task.
          return reply(502);
        }
        if (task.status !== "backlog" || task.userId !== null || task.assigneeId !== null) return reply(502);
        db.prepare("UPDATE created_tasks SET task=?, phase='created' WHERE idempotency=? AND phase='creating'")
          .run(task.id, idempotency);
        return reply(200, task);
      }

      if (req.method === "GET") {
        const id = decodeURIComponent(parts[1]!);
        if (!opaque(id)) return reply(404);
        const known = db.prepare("SELECT task FROM created_tasks WHERE task=? AND phase='created'").get(id);
        if (!known) return reply(404); // only tasks this gateway created, even after they move
        const task = normalize(await upstreamCall(tools.get, { taskId: id }), project);
        if (task.id !== id) return reply(502);
        return reply(200, task);
      }
      return reply(404);
    } catch {
      return reply(502);
    }
  });
}

export function gatewaySettings(env: Record<string, string | undefined>,
  read = (p: string) => readFileSync(p, "utf8").trim()) {
  const { KANEO_GATEWAY_HOST: host = "127.0.0.1", KANEO_GATEWAY_UPSTREAM_URL: url,
    KANEO_GATEWAY_BOARD_FILE: board, KANEO_GATEWAY_VERIFY_FILE: verify,
    KANEO_GATEWAY_UPSTREAM_FILE: upstreamFile, KANEO_GATEWAY_STORE: store } = env;
  const port = Number(env.KANEO_GATEWAY_PORT ?? 8792);
  if (host !== "127.0.0.1" || !Number.isInteger(port) || port < 1 || port > 65535 ||
      !url || !board || !verify || !upstreamFile || !store?.startsWith("/"))
    throw Error("Loopback gateway with separate credential files required");
  return { host, port, store, cfg: {
    boardKey: read(board), verifyKey: read(verify),
    upstream: { url, key: read(upstreamFile) },
    project: env.KANEO_GATEWAY_PROJECT ?? FACTORY_OPS_PROJECT,
    tools: { create: env.KANEO_GATEWAY_CREATE_TOOL ?? "kaneo__create_task",
      get: env.KANEO_GATEWAY_GET_TOOL ?? "kaneo__get_task" },
  } satisfies GatewayConfig };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const cfg = gatewaySettings(process.env);
  process.umask(0o077);
  kaneoGateway(new DatabaseSync(cfg.store), cfg.cfg).listen(cfg.port, cfg.host);
}
