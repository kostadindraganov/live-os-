import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it, vi } from "vitest";
import { openDb } from "@/server/db";
import { nodeIncident, requestRepair } from "@/server/repairs";
import { KaneoBoard } from "../../ops/repair-board.mts";
import { kaneoGateway } from "../../ops/kaneo-gateway.mts";
import { a2aProxy } from "../../ops/a2a-proxy.mts";
import { repairServer } from "../../ops/repair-relay.mts";
import { dispatcher } from "../../ops/repair-dispatcher.mts";
import { AGENTS, type Routes } from "../../ops/repair-archestra.mts";
import { FACTORY_OPS_PROJECT as project } from "../../collector/work.mts";
import type { Review } from "../../ops/jarvis-dispatch.mts";

const servers: Server[] = [], databases: DatabaseSync[] = [], dirs: string[] = [];
async function listen(s: Server) {
  servers.push(s); s.listen(0, "127.0.0.1"); await once(s, "listening");
  return `http://127.0.0.1:${(s.address() as { port: number }).port}`;
}
function store(path = ":memory:") { const db = new DatabaseSync(path); databases.push(db); return db; }
afterEach(() => {
  vi.restoreAllMocks();
  for (const s of servers.splice(0)) { s.closeAllConnections(); s.close(); }
  for (const db of databases.splice(0)) if (db.isOpen) db.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const job: Review = { incident: "a".repeat(64), projectId: project, taskId: "task_1", number: 52, owner: "DevOps", mode: "approval_required", reportRequired: true };

async function lab() {
  const receive = randomUUID(), board = randomUUID(), verify = randomUUID(), notify = randomUUID();
  const starts: { path: string; text: string; immediate: boolean }[] = [], alerts: { type: string; body: string }[] = [];
  const fake = { lost: false, report: "", tasks: 0, reads: 0, status: "backlog", confirm: true, workspace: "workspace1" };
  const tickets = new Map<string, object>();
  const seed = (j: Review, change: object = {}) => tickets.set(j.taskId, { id: j.taskId, projectId: project, number: j.number,
    userId: null, description: `Live OS: ${j.incident}\nМаршрут: ${j.owner}. Test`, ...change });
  seed(job);
  const boardUpstream = randomUUID(), agentUpstream = randomUUID();
  const roles = AGENTS.map(owner => {
    const agent = randomUUID();
    return { owner, agent, path: `/v2/a2a/${agent}`, key: randomUUID() };
  });
  const upstream = await listen(createServer(async (req, res) => {
    let raw = ""; for await (const chunk of req) raw += chunk;
    const input = raw && JSON.parse(raw);
    const send = (obj: object) => res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(obj));
    const rpc = (result: object) => send({ jsonrpc: "2.0", id: input.id, result });
    const auth = (key: string) => req.headers.authorization === `Bearer ${key}`;
    if (auth(boardUpstream) && req.url === "/v1/mcp/board" && req.method === "POST") {
      if (input.method === "initialize" || input.method === "notifications/initialized") return rpc({});
      const result = (task: object) => rpc({ content: [{ type: "text", text: JSON.stringify(task) }] });
      const args = input.params.arguments;
      if (input.method === "tools/call" && input.params.name === "kaneo__create_task" && args.projectId === project &&
          Object.keys(args).sort().join() === "description,priority,projectId,status,title" && args.status === "backlog") {
        fake.tasks++;
        const task = { ...args, id: job.taskId, number: job.number, userId: null };
        tickets.set(job.taskId, task); return result(task);
      }
      const task = tickets.get(args.taskId);
      if (input.method === "tools/call" && input.params.name === "kaneo__get_task" && task)
        return result({ ...task, workspaceId: fake.workspace, status: fake.status });
    }
    // Independent dispatcher checks below also use intentionally incomplete, pre-seeded tasks.
    const task = tickets.get(req.url?.split("/").at(-1) ?? "");
    if (auth(verify) && req.url?.startsWith("/api/task/") && task && req.method === "GET") {
      return send({ ...task, workspaceId: fake.workspace, status: fake.status });
    }
    if (auth(notify) && req.url === "/notify") {
      if (input.method === "initialize" || input.method === "notifications/initialized") return rpc({});
      if (input.method === "tools/call" && input.params.name === "notify__publish_event") {
        alerts.push(input.params.arguments); return rpc({ structuredContent: fake.confirm
          ? { published: true, event: { id: "notice-1", ref_id: input.params.arguments.ref_id } } : { ok: false } });
      }
    }
    if (auth(agentUpstream) && roles.some(r => r.path === req.url) && req.headers["a2a-version"] === "1.0") {
      if (input.method === "SendMessage" && input.id === input.params.message.messageId) {
        starts.push({ path: req.url!, text: input.params.message.parts[0].text, immediate: input.params.configuration.returnImmediately });
        if (fake.lost) return res.destroy();
        return rpc({ task: { id: `run-${starts.length}`, status: { state: "TASK_STATE_SUBMITTED" } } });
      }
      if (input.method === "GetTask" && input.params.historyLength === 0) {
        fake.reads++; return rpc({ id: input.params.id, status: { state: "TASK_STATE_COMPLETED" },
          artifacts: [{ name: "agent-response", parts: [{ text: fake.report }] }] });
      }
    }
    res.writeHead(403).end();
  }));
  const proxy = await listen(a2aProxy(store(), { url: upstream, key: agentUpstream }, roles));
  const role = (i: number) => ({ url: proxy + roles[i]!.path, key: roles[i]!.key });
  const routes: Routes = { review: { DevOps: role(0), "Ops Watcher": role(1), Jarvis: role(2) },
    notify: { url: `${upstream}/notify`, key: notify, tool: "notify__publish_event" }, verify: { url: `${upstream}/api`, key: verify } };
  async function connectBoard() {
    const url = await listen(kaneoGateway(store(), { project, boardKey: board, verifyKey: verify,
      upstream: { url: `${upstream}/v1/mcp/board`, key: boardUpstream }, tools: { create: "kaneo__create_task", get: "kaneo__get_task" } }));
    routes.verify.url = url;
    return { url, key: board };
  }
  async function start(db = store()) {
    const { server, inspect } = dispatcher(db, receive, routes);
    const url = `${await listen(server)}/repair-dispatch`;
    const post = (body: object, key: string = receive, id: string = job.incident) => fetch(url, { method: "POST", body: JSON.stringify(body),
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}`, "Idempotency-Key": id } });
    const get = () => fetch(`${url}?incident=${job.incident}`, { headers: { Authorization: `Bearer ${receive}` } });
    return { url, post, get, server, db, inspect };
  }
  return { fake, start, roles, routes, receive, starts, alerts, connectBoard, board, seed };
}

it("later → fix → repeat: one ticket, one Ops Watcher review, one report and the actual Kaneo detail link", async () => {
  const l = await lab(), api = await l.connectBoard(), d = await l.start();
  const board = new KaneoBoard(store(), { api, project,
    taskLink: `https://board.invalid/dashboard/workspace/{workspaceId}/project/${project}/task/{id}`, dispatch: { url: d.url, key: l.receive } });
  const read = randomUUID(), app = openDb(":memory:"); databases.push(app);
  const relay = { url: `${await listen(repairServer(board, read, []))}/repairs`, key: read, origin: "https://board.invalid" };
  const now = Date.now();
  const issue = nodeIncident({ id: "coolify", label: "Test", kind: "system", parentId: null, state: "blocked", active: false, issues: 0,
    observedAt: new Date(now).toISOString(), blockedReason: "Ignored text from source" }, now)!;
  const later = await requestRepair(app, relay, issue, issue, true, "later");
  const link = { id: "#52", url: `https://board.invalid/dashboard/workspace/workspace1/project/${project}/task/task_1` };
  expect(later.receipt).toMatchObject({ ...link, status: "deferred" });
  expect([l.fake.tasks, l.starts.length]).toEqual([1, 0]);
  const pin = { ...issue, incident: later.receipt!.incident };
  for (let i = 0; i < 2; i++) expect((await requestRepair(app, relay, pin, issue, true)).receipt).toMatchObject({ ...link, status: "created" });
  expect([l.fake.tasks, l.starts.length]).toEqual([1, 1]);
  expect(l.starts[0]).toMatchObject({ path: l.roles[1]!.path, immediate: true, text: expect.stringContaining("Само преглед") });
  expect(l.starts[0]!.text).not.toContain(issue.description);
  l.fake.report = JSON.stringify({ incident: pin.incident, taskId: job.taskId, outcome: "reviewed", evidenceRef: "board-note" });
  await d.inspect(); await d.inspect();
  expect([l.fake.reads, l.alerts.length]).toEqual([1, 0]);
  l.fake.status = "in-progress";
  expect((await requestRepair(app, relay, pin, issue, false)).receipt).toMatchObject({ ...link, status: "working" });
});

it("survives concurrent clicks and a lost relay response across restart, refusing a changed binding", async () => {
  const dir = mkdtempSync(join(tmpdir(), "live-os-dispatch-")); dirs.push(dir);
  const file = join(dir, "db"), l = await lab(), first = await l.start(store(file));
  await Promise.all(Array.from({ length: 8 }, () => first.post(job)));
  first.server.close(); first.db.close();
  const again = await l.start(store(file));
  const proof = { incident: job.incident, taskId: job.taskId, number: job.number, projectId: project, owner: job.owner,
    mode: job.mode, accepted: true, approvalPending: false };
  expect(await (await again.get()).json()).toEqual(proof);
  expect(await (await again.post(job)).json()).toEqual(proof);
  for (const change of [{ owner: "Jarvis" }, { taskId: "other" }, { number: 8 }]) expect((await again.post({ ...job, ...change })).status).toBe(409);
  expect(l.starts).toHaveLength(1);
});

it("never submits a second time on ambiguous upstream delivery or fabricates acceptance", async () => {
  const l = await lab(), d = await l.start(); l.fake.lost = true;
  vi.spyOn(console, "error").mockImplementation(() => {});
  expect((await d.post(job)).status).toBe(502);
  expect((await d.get()).status).toBe(502);
  expect((await d.post(job)).status).toBe(502);
  await d.inspect(Date.now() + 70_000); await d.inspect(Date.now() + 90_000);
  expect([l.starts.length, l.alerts.length]).toEqual([1, 1]);
});

it("Kostadin receives only a confirmed notification, no start and no approval action", async () => {
  const l = await lab(), d = await l.start(); const owner: Review = { ...job, owner: "Kostadin" };
  l.seed(owner);
  const result = await (await d.post(owner)).json();
  expect(result).toMatchObject({ owner: "Kostadin", accepted: true, approvalPending: true });
  expect(await (await d.get()).json()).toEqual(result);
  expect(await (await d.post(owner)).json()).toEqual(result);
  expect(l.alerts).toMatchObject([{ type: "alarm", body: expect.stringContaining("Не е стартирано") }]);
  l.fake.confirm = false;
  const incident = "b".repeat(64);
  const second = { ...owner, incident, taskId: "other", number: 53 }; l.seed(second);
  expect((await d.post(second, l.receive, incident)).status).toBe(502);
  expect(l.alerts).toHaveLength(2);
  expect(l.starts).toHaveLength(0);
});

it("requires authentication and a report; the Factory Ops route never accepts execution", async () => {
  const l = await lab(), d = await l.start(); const run = { ...job, mode: "run_and_report", recipe: "refresh-check", nodeId: "ops" };
  expect((await d.get()).status).toBe(404);
  expect((await d.post(job, l.board)).status).toBe(401);
  expect((await fetch(`${d.url}?incident=${job.incident}`)).status).toBe(401);
  for (const invalid of [{ ...job, reportRequired: false }, { ...job, mode: "defer" }, { ...job, approval: true }, { ...job, incident: "b".repeat(64) },
    { ...job, recipe: "refresh-check" }, { ...run, owner: "Kostadin" }, { ...run, owner: "Jarvis" }]) expect((await d.post(invalid)).status).toBe(400);
  expect((await d.post(run)).status).toBe(400);
  expect((await d.post({ ...job, projectId: "other" })).status).toBe(400);
  expect(l.starts).toHaveLength(0);
  // The original contract omits projectId. The worker must still prove it on the board.
  expect((await d.post({ ...job, projectId: undefined })).status).toBe(200);
  expect(l.starts).toMatchObject([{ path: l.roles[0]!.path, text: expect.stringContaining('"reportRequired":true') }]);
  expect(() => dispatcher(store(), l.routes.notify.key, l.routes)).toThrow(/Separate/);
});

it("rejects a false task marker, route, project, assignment or number before contacting any agent", async () => {
  const l = await lab(), d = await l.start();
  const changes = [{ description: "wrong" }, { description: `Live OS: ${"1".repeat(64)}\nМаршрут: Jarvis. Test` },
    { projectId: "other" }, { userId: "assigned" }, { number: 123 }, { userId: undefined }];
  for (const [i, change] of changes.entries()) {
    const request = { ...job, incident: String(i).repeat(64), number: i + 1, taskId: `bad_${i}` };
    l.seed(request, change);
    expect((await d.post(request, l.receive, request.incident)).status).toBe(502);
  }
  expect(l.starts).toHaveLength(0);
});

it("routes each review to its pinned agent and raises one alarm per missing or mismatched report", async () => {
  const l = await lab(), d = await l.start();
  vi.spyOn(console, "error").mockImplementation(() => {});
  for (const [i, owner] of AGENTS.entries()) {
    const incident = String(i).repeat(64);
    const order = { ...job, owner, incident, number: i + 1, taskId: `job_${i}` }; l.seed(order);
    expect((await d.post(order, l.receive, incident)).status).toBe(200);
    expect(l.starts[i]!.path).toBe(l.roles[i]!.path);
  }
  l.fake.report = JSON.stringify({ incident: job.incident, taskId: job.taskId, outcome: "reviewed", evidenceRef: "wrong-task" });
  await d.inspect(); await d.inspect();
  expect([l.starts.length, l.fake.reads, l.alerts.length]).toEqual([3, 3, 3]);
});
