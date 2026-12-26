/** Restricted Kaneo gateway. Only this service holds the two-tool Archestra identity.
 * board-key: one Factory Ops backlog create + own-task read. verify-key: own-task read only.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { FACTORY_OPS_PROJECT } from "../collector/work.mts";
import { callEach } from "../collector/readers.mts";
import { checkService, type Service } from "./repair-board.mts";
import { localJson, mcpGateway } from "./repair-scope.mts";

export interface GatewayTools { create: string; get: string }
export interface GatewayConfig {
  boardKey: string; verifyKey: string; upstream: Service; project: string; tools: GatewayTools;
}
type Call = (name: string, args: Record<string, unknown>) => Promise<unknown>;

const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const digest = (s: string) => createHash("sha256").update(s).digest();
const opaque = (v: unknown): v is string => typeof v === "string" && /^[a-z0-9][a-z0-9_-]{0,95}$/i.test(v);
const marked = (description: string, incident: string) => description.split("\n", 1)[0] === `Live OS: ${incident}`;

/** Rebuild the four fields. No assignment, dates, labels, project override or automation. */
function createBody(body: unknown, incident: string) {
  if (!object(body) || Object.keys(body).length !== 4 || body.status !== "backlog" ||
      (body.priority !== "medium" && body.priority !== "high") ||
      typeof body.title !== "string" || !body.title.trim() || body.title.length > 300 ||
      typeof body.description !== "string" || body.description.length > 8000 || !marked(body.description, incident)) return null;
  return { title: body.title, description: body.description, status: "backlog", priority: body.priority };
}

/** A missing userId is not proof of an unassigned task. Never turn partial data into null. */
function normalize(raw: unknown, project: string, incident: string) {
  let task = raw;
  for (let i = 0; i < 3 && object(task); i++) {
    if (task.error || task.isError === true || task.ok === false) throw Error("Upstream task refused");
    const inner = task.task ?? task.result ?? task.data;
    if (!object(inner)) break;
    task = inner;
  }
  if (!object(task) || !opaque(task.id) || typeof task.number !== "number" ||
      !Number.isSafeInteger(task.number) || task.number <= 0 || task.projectId !== project ||
      typeof task.status !== "string" || typeof task.description !== "string" || !marked(task.description, incident) ||
      (task.userId !== null && !opaque(task.userId)) || (task.assigneeId != null && !opaque(task.assigneeId)) ||
      (task.userId === null && task.assigneeId == null && task.assigneeName != null)) throw Error("Upstream task not confirmed");
  return {
    id: task.id, number: task.number, projectId: project, status: task.status,
    // The consumers need the incident marker and route, not the private observation below them.
    description: task.description.split("\n", 2).join("\n"), userId: task.userId, assigneeId: task.assigneeId ?? null,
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
  if (!mcpGateway(upstream.url) || !["kaneo", "kaneo_archestra_oauth"].some(prefix =>
    tools.create === `${prefix}__create_task` && tools.get === `${prefix}__get_task`))
    throw Error("Expected a dedicated MCP gateway with the Kaneo create/get pair");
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
  const known = db.prepare("SELECT idempotency FROM created_tasks WHERE task=? AND phase='created'");
  const prior = db.prepare("SELECT task, phase FROM created_tasks WHERE idempotency=?");
  const readBack = async (id: string, incident: string) => {
    if (!opaque(id)) throw Error("Invalid stored task");
    const task = normalize(await upstreamCall(tools.get, { taskId: id }), project, incident);
    if (task.id !== id) throw Error("Task identity changed");
    return task;
  };

  return createServer({ requestTimeout: 15_000, maxHeaderSize: 8192 }, async (req, res) => {
    const reply = (code: number, data: object = {}) =>
      res.writeHead(code, { "Cache-Control": "no-store", "Content-Type": "application/json" }).end(JSON.stringify(data));
    const auth = digest(req.headers.authorization ?? "");
    const isBoard = timingSafeEqual(boardDigest, auth), isVerify = timingSafeEqual(verifyDigest, auth);
    if (req.headersDistinct.authorization?.length !== 1 || (!isBoard && !isVerify)) return reply(401);
    try {
      // Match the raw origin-form target, before URL parsing can normalise a different path.
      const id = /^\/task\/([A-Za-z0-9][A-Za-z0-9_-]{0,95})$/.exec(req.url ?? "")?.[1];
      if (!id) return reply(404);
      if (req.method === "GET") {
        if (req.headers["transfer-encoding"] || Number(req.headers["content-length"] ?? 0) !== 0) return reply(400);
        const row = known.get(id);
        if (typeof row?.idempotency !== "string") return reply(404);
        return reply(200, await readBack(id, row.idempotency));
      }
      if (req.method !== "POST") return reply(405);
      if (!isBoard || id !== project) return reply(403);
      const incident = req.headers["idempotency-key"];
      if (typeof incident !== "string" || !/^[a-f0-9]{64}$/.test(incident)) return reply(400);
      const input = await localJson(req);
      if ("error" in input) return reply(input.error);
      const body = createBody(input.value, incident);
      if (!body) return reply(400);

      const previous = prior.get(incident);
      if (previous) {
        if (previous.phase !== "created" || typeof previous.task !== "string") return reply(409);
        return reply(200, await readBack(previous.task, incident));
      }
      // Reserve before the write. A crash, ambiguous reply or unexpected automation leaves
      // 'creating': not readable, not retryable, operator reconciliation required.
      db.prepare("INSERT INTO created_tasks(idempotency, phase) VALUES (?, 'creating')").run(incident);
      const task = normalize(await upstreamCall(tools.create, { projectId: project, ...body }), project, incident);
      if (task.status !== "backlog" || task.userId !== null || task.assigneeId !== null) return reply(502);
      const saved = db.prepare("UPDATE created_tasks SET task=?, phase='created' WHERE idempotency=? AND phase='creating'")
        .run(task.id, incident);
      return saved.changes === 1 ? reply(200, task) : reply(502);
    } catch { return reply(502); }
  });
}

export function gatewaySettings(env: Record<string, string | undefined>,
  read = (p: string) => readFileSync(p, "utf8").trim()) {
  const { KANEO_GATEWAY_HOST: host = "127.0.0.1", KANEO_GATEWAY_UPSTREAM_URL: url,
    KANEO_GATEWAY_BOARD_FILE: board, KANEO_GATEWAY_VERIFY_FILE: verify,
    KANEO_GATEWAY_UPSTREAM_FILE: upstreamFile, KANEO_GATEWAY_STORE: store } = env;
  const port = Number(env.KANEO_GATEWAY_PORT ?? 8792);
  if (host !== "127.0.0.1" || port !== 8792 || !url || !board?.startsWith("/") || !verify?.startsWith("/") ||
      !upstreamFile?.startsWith("/") || !store?.startsWith("/") || store !== `${env.STATE_DIRECTORY}/created.db`)
    throw Error("Loopback gateway with private storage and separate credential files required");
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
