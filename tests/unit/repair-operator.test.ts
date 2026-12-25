import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it, vi } from "vitest";
import { openDb } from "@/server/db";
import { nodeIncident, requestRepair } from "@/server/repairs";
import { FACTORY_OPS_PROJECT as project } from "../../collector/work.mts";
import { confirmedDispatch, jarvisDispatch, type JarvisIntake } from "../../ops/jarvis-dispatch.mts";
import { KaneoBoard, NotConnected, type Order } from "../../ops/repair-board.mts";
import { relaySettings, repairServer } from "../../ops/repair-relay.mts";

const worker = "w".repeat(36), reader = "r".repeat(36), boardKey = "b".repeat(36);
const taskLink = `https://board.invalid/dashboard/workspace/lab/project/${project}/task/{id}`;
const servers: Server[] = [], databases: DatabaseSync[] = [];
function database(path = ":memory:") { const db = new DatabaseSync(path); databases.push(db); return db; }
async function listen(server: Server) {
  servers.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}
afterEach(() => {
  vi.unstubAllGlobals();
  for (const s of servers.splice(0)) { s.closeAllConnections(); s.close(); }
  for (const d of databases.splice(0)) if (d.isOpen) d.close();
});

it("ships a private, single-project systemd profile; incomplete or conflicting settings cannot start it", () => {
  const ops = (file: string) => readFileSync(new URL(`../../ops/${file}`, import.meta.url), "utf8");
  const unit = ops("live-os-repair-relay.service");
  const example = Object.fromEntries(ops("settings.example.env").split("\n").filter(s => s.startsWith("REPAIR_")).map(s => s.split("=")));
  expect(unit).toContain("ops/repair-relay.mts --factory");
  expect(unit).toContain("StateDirectoryMode=0700");
  expect(unit).toContain("User=live-os-repair-relay");
  expect(ops("live-os-repair-relay.sysusers.conf")).toMatch(/^u live-os-repair-relay /m);
  const env: Record<string, string> = { ...example, STATE_DIRECTORY: "/var/lib/live-os-repair-relay" };
  for (const [, name, value] of unit.matchAll(/(REPAIR_\w+)=(\S+)/g)) {
    env[name!] = value!.replace("%S", "/var/lib");
    if (value!.startsWith("%d/")) expect(unit).toContain(`LoadCredential=${value!.slice(3)}:`);
  }
  const read = (path: string) => ({ "%d/board-key": boardKey, "%d/dispatch-key": worker, "%d/read-key": reader })[path]!;
  expect(() => relaySettings(env, true, read)).toThrow();
  Object.assign(env, { REPAIR_KANEO_API: "https://scoped.invalid/api", REPAIR_TASK_LINK: taskLink,
    REPAIR_DISPATCH_URL: "https://jarvis.invalid/repair-dispatch" });
  expect(relaySettings(env, true, read)).toMatchObject({ host: "127.0.0.1", port: 8789, rules: [], kaneo: { project, taskLink } });
  for (const override of [{ REPAIR_PROJECT: "other" }, { REPAIR_TASK_LINK: "https://board.invalid/{id}" }, { REPAIR_HOST: "0.0.0.0" },
    { REPAIR_PORT: "0" }, { REPAIR_STORE: "/tmp/new" }, { REPAIR_DISPATCH_URL: "" }, { REPAIR_DISPATCH_FILE: "" },
    { REPAIR_DISPATCH_FILE: env.REPAIR_BOARD_FILE }, { REPAIR_BOARD_FILE: env.REPAIR_READ_FILE },
    { REPAIR_BOARD_URL: "https://other.invalid" }, { REPAIR_RULES_FILE: "recipes" }]) {
    expect(() => relaySettings({ ...env, ...override }, true, read)).toThrow();
  }
});

it("routes review only, pins the task through parallel clicks, and holds security separately", async () => {
  const tasks = new Map<string, object>();
  const api = await listen(createServer(async (req, res) => {
    if (req.headers.authorization !== `Bearer ${boardKey}`) return res.writeHead(401).end();
    if (req.method === "POST" && req.url === `/task/${project}`) {
      let raw = ""; for await (const part of req) raw += part;
      const body = JSON.parse(raw);
      if (body.status !== "backlog" || Object.keys(body).sort().join() !== "description,priority,status,title" ||
          body.description.split("\n")[0] !== `Live OS: ${req.headers["idempotency-key"]}`) return res.writeHead(403).end();
      const number = tasks.size + 1, id = `task${number}`;
      const task = { ...body, projectId: project, id, number, userId: null };
      tasks.set(`/task/${id}`, task);
      return res.end(JSON.stringify(task));
    }
    if (req.method === "GET" && tasks.has(req.url!)) return res.end(JSON.stringify(tasks.get(req.url!)));
    res.writeHead(403).end();
  }));
  const proofs = new Map<string, object>(), routes: string[] = [];
  const dispatch = await listen(createServer(jarvisDispatch(database(), worker, {
    async review(job) { routes.push(job.owner); proofs.set(job.incident, { ...job, accepted: true }); },
    async holdForOwner(job) { routes.push(`hold:${job.owner}`); proofs.set(job.incident, { ...job, accepted: true, approvalPending: true }); },
    async receipt(id) { return proofs.get(id); },
  })));
  const board = new KaneoBoard(database(), { api: { key: boardKey, url: api }, project, taskLink,
    dispatch: { key: worker, url: `${dispatch}/repair-dispatch` } });
  const relay = { key: reader, url: `${await listen(repairServer(board, reader, []))}/repairs`, origin: "https://board.invalid" };
  const now = Date.now(), app = openDb(":memory:"); databases.push(app);
  for (const [id, kind] of [["coolify", "system"], ["proxmox", "system"], ["timer", "script"], ["agent1", "agent"], ["vault", "store"]] as const) {
    const problem = nodeIncident({ id, kind, label: id, parentId: null, observedAt: new Date(now).toISOString(),
      state: "blocked", active: false, issues: 0, blockedReason: "Check failed" }, now)!;
    const later = await requestRepair(app, relay, problem, problem, true, "later");
    expect(later.receipt?.status).toBe("deferred");
    expect(tasks.size).toBe(routes.length + 1);
    await Promise.all(Array.from({ length: 8 }, () => requestRepair(app, relay, problem, problem, true)));
    const again = await requestRepair(app, relay, problem, problem, true);
    expect(again.receipt).toEqual({ ...later.receipt, status: id === "vault" ? "awaiting_approval" : "created" });
  }
  expect(tasks.size).toBe(5);
  expect(routes).toEqual(["Ops Watcher", "DevOps", "DevOps", "Jarvis", "hold:Kostadin"]);
});

const incident = "a".repeat(64);
const job = { incident, taskId: "task1", number: 1, owner: "Jarvis", projectId: project, mode: "approval_required", reportRequired: true };
it("a Jarvis claim is not an acceptance: no replay after a lost reply or restart, no commands or changed targets", async () => {
  const dir = mkdtempSync(join(tmpdir(), "repair-test-"));
  const path = join(dir, "claims.db");
  let proof: unknown = null;
  const intake: JarvisIntake = { review: vi.fn(async () => { throw Error("reply lost"); }), holdForOwner: vi.fn(), receipt: async () => proof };
  const start = (db: DatabaseSync) => listen(createServer(jarvisDispatch(db, worker, intake)));
  const post = (url: string, body = {}, key = worker) => fetch(`${url}/repair-dispatch`, { method: "POST", headers: {
    Authorization: `Bearer ${key}`, "Content-Type": "application/json", "Idempotency-Key": incident,
  }, body: JSON.stringify({ ...job, ...body }) });
  try {
    const first = database(path), url = await start(first);
    expect((await post(url, {}, reader)).status).toBe(401);
    for (const invalid of [{ mode: "run_and_report" }, { recipe: "anything" }, { owner: "other" }, { incident: "b".repeat(64) },
      { projectId: "other" }, { reportRequired: false }, { number: 0 }]) expect((await post(url, invalid)).status).toBe(400);
    expect(intake.review).not.toHaveBeenCalled();
    expect((await post(url)).status).toBe(502);
    first.close();
    const second = database(path), next = await start(second);
    expect((await post(next, { owner: "DevOps" })).status).toBe(409);
    expect((await post(next)).status).toBe(502);
    const valid = { ...job, accepted: true, internal: "not for relay" };
    for (const wrong of [{ accepted: false }, { number: 2 }, { taskId: "task2" }, { projectId: "other" }, { mode: "defer" }, { owner: "DevOps" }]) {
      expect(() => confirmedDispatch(job, { ...valid, ...wrong })).toThrow();
    }
    expect(() => confirmedDispatch({ ...job, owner: "Kostadin" }, { ...valid, owner: "Kostadin" })).toThrow();
    proof = valid;
    const answer = await fetch(`${next}/repair-dispatch?incident=${incident}`, { headers: { Authorization: `Bearer ${worker}` } });
    expect(answer.status).toBe(200);
    expect(await answer.json()).not.toHaveProperty("internal");
    expect((await post(next)).status).toBe(200);
    expect(intake.review).toHaveBeenCalledTimes(1);
    expect(intake.holdForOwner).not.toHaveBeenCalled();
    second.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

const order: Order = { ...job, mode: "approval_required", reportRequired: true, id: "n", kind: "node", source: "agent",
  status: "blocked", title: "Agent", description: "Check", since: new Date().toISOString(), severity: "blocked" };
const mapping = { api: { url: "https://board.invalid/api", key: boardKey }, project, taskLink };
const destination = { url: "https://worker.invalid/repair-dispatch", key: worker };
const backlog = { projectId: project, id: job.taskId, number: 1, status: "backlog", userId: null, description: `Live OS: ${incident}` };

it("dispatch requires an explicitly unassigned, matching backlog receipt, and the link can only vary in its path", async () => {
  for (const template of ["https://board.invalid/no-id", "https://{id}.invalid/t/{number}", "https://board.invalid/t/{id}?query=no"]) {
    expect(() => new KaneoBoard(database(), { ...mapping, taskLink: template })).toThrow();
  }
  for (const invalid of [{ projectId: "wrong" }, { description: "no marker" }, { status: "ready" }, { userId: "other" },
    { userId: undefined }, { assigneeId: "assigned" }]) {
    const call = vi.fn(async () => Response.json({ ...backlog, ...invalid }));
    vi.stubGlobal("fetch", call);
    const board = new KaneoBoard(database(), { ...mapping, dispatch: destination });
    await expect(board.put(order)).rejects.toThrow();
    await expect(board.put(order)).rejects.toThrow(/uncertain/);
    expect(call).toHaveBeenCalledTimes(1);
  }
});

it("no invented success if the card moves before Jarvis confirms; retry only reads and an uncertain create stays reserved", async () => {
  const task = { ...backlog };
  const writes: string[] = [];
  let confirmed = false, lost = false;
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (init.method !== "GET") writes.push(url);
    if (lost) throw Error("lost");
    if (url.startsWith(destination.url)) return Response.json({ ...job, accepted: confirmed });
    return Response.json(task);
  });
  const dir = mkdtempSync(join(tmpdir(), "delivery-test-"));
  const path = join(dir, "deliveries.db"), config = { ...mapping, dispatch: destination };
  try {
    const db = database(path);
    await expect(new KaneoBoard(db, mapping).put(order)).rejects.toBeInstanceOf(NotConnected);
    expect(writes).toEqual([]);
    const board = new KaneoBoard(db, config);
    await expect(board.put(order)).rejects.toThrow();
    task.status = "in-progress";
    await expect(board.find(incident)).rejects.toThrow();
    db.close();
    confirmed = true;
    const reopened = database(path), restarted = new KaneoBoard(reopened, config);
    expect(await restarted.put(order)).toMatchObject({ status: "working", id: "#1" });
    expect(writes).toEqual([`${mapping.api.url}/task/${project}`, destination.url]);
    lost = true;
    const next = { ...order, incident: "c".repeat(64) };
    await expect(restarted.put(next)).rejects.toThrow();
    reopened.close();
    const again = database(path);
    await expect(new KaneoBoard(again, config).put(next)).rejects.toThrow(/uncertain/);
    expect(writes).toHaveLength(3);
    again.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
