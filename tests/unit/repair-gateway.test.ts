import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it } from "vitest";
import { FACTORY_OPS_PROJECT as project } from "../../collector/work.mts";
import { a2aProxy } from "../../ops/a2a-proxy.mts";
import { kaneoGateway } from "../../ops/kaneo-gateway.mts";
import { AGENTS, reviewParams } from "../../ops/repair-archestra.mts";
import type { Review } from "../../ops/jarvis-dispatch.mts";

const servers: Server[] = [], databases: DatabaseSync[] = [], dirs: string[] = [];
function store() {
  const dir = mkdtempSync(join(tmpdir(), "repair-gateway-")); dirs.push(dir);
  return join(dir, "test.db");
}
function database(path = ":memory:") { const db = new DatabaseSync(path); databases.push(db); return db; }
async function listen(s: Server) {
  servers.push(s); s.listen(0, "127.0.0.1"); await once(s, "listening");
  return `http://127.0.0.1:${(s.address() as { port: number }).port}`;
}
afterEach(() => {
  for (const s of servers.splice(0)) { s.closeAllConnections(); s.close(); }
  for (const db of databases.splice(0)) if (db.isOpen) db.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const incident = "a".repeat(64);
const body = { title: "Проблем · тест", description: `Live OS: ${incident}\nМаршрут: DevOps.`,
  status: "backlog", priority: "medium" };

async function gateway(path = ":memory:") {
  const upstreamResult = { create: {} as object, read: {} as object, lose: false };
  const board = randomUUID(), verify = randomUUID(), upstream = randomUUID();
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const tasks = new Map<string, object>();
  let n = 0;
  const call = async (name: string, args: Record<string, unknown>) => {
    calls.push({ name, args });
    if (name === "kaneo__create_task") {
      const task = { id: `task_${++n}`, number: 100 + n, projectId: args.projectId,
        status: args.status, title: args.title, description: args.description, userId: null, workspaceId: "ws1" };
      tasks.set(task.id, task);
      if (upstreamResult.lose) throw Error("No response");
      return { ...task, ...upstreamResult.create };
    }
    const task = tasks.get(String(args.taskId));
    if (!task) throw Error("missing");
    return { ...task, status: "in-progress", ...upstreamResult.read }; // moved after creation: still readable
  };
  const config = { boardKey: board, verifyKey: verify, upstream: { url: "https://archestra.example/v1/mcp/x", key: upstream },
    project, tools: { create: "kaneo__create_task", get: "kaneo__get_task" } };
  let db = database(path);
  let url = await listen(kaneoGateway(db, config, call));
  async function restart() {
    db.close(); db = database(path);
    url = await listen(kaneoGateway(db, config, call));
  }
  const post = (key: string, path: string, data: object, key2 = incident) => fetch(`${url}${path}`, {
    method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json",
      "Idempotency-Key": key2 }, body: JSON.stringify(data) });
  const get = (key: string, id: string) =>
    fetch(`${url}/task/${id}`, { headers: { Authorization: `Bearer ${key}` } });
  return { board, verify, calls, post, get, url, restart, upstreamResult, config };
}

it("creates one unassigned backlog task and reads only its own tasks back", async () => {
  const g = await gateway();
  const created = await g.post(g.board, `/task/${project}`, body);
  expect(created.status).toBe(200);
  const task = await created.json();
  expect(task).toMatchObject({ id: "task_1", number: 101, projectId: project, status: "backlog", userId: null });
  expect(g.calls[0]!).toEqual({ name: "kaneo__create_task",
    args: { projectId: project, title: body.title, description: body.description, status: "backlog", priority: "medium" } });

  // Repeat of the same incident returns the same task, no second create.
  const again = await g.post(g.board, `/task/${project}`, body);
  expect((await again.json()).id).toBe("task_1");
  expect(g.calls.filter((c) => c.name === "kaneo__create_task")).toHaveLength(1);

  // Both identities read the created task even after it moves; foreign ids stay hidden.
  expect((await (await g.get(g.verify, "task_1")).json()).status).toBe("in-progress");
  expect((await g.get(g.board, "task_999")).status).toBe(404);
  expect((await g.get(g.verify, "task_999")).status).toBe(404);
});

it("refuses widening: other project, assignment fields, verify writes, wrong keys", async () => {
  const g = await gateway();
  expect((await g.post(g.board, "/task/otherproject", body)).status).toBe(403);
  expect((await g.post(g.board, `/task/${project}`, { ...body, userId: "someone" })).status).toBe(400);
  expect((await g.post(g.board, `/task/${project}`, { ...body, status: "in-progress" })).status).toBe(400);
  expect((await g.post(g.verify, `/task/${project}`, body)).status).toBe(403);
  expect((await g.post(randomUUID(), `/task/${project}`, body)).status).toBe(401);
  expect(g.calls).toHaveLength(0);
});

it("rejects noncanonical task routes, other methods and every non-allowlisted input before calling Kaneo", async () => {
  const g = await gateway(), path = `/task/${project}`;
  for (const invalid of [{ assigneeId: null }, { userId: null }, { assignee: {} }, { labels: [] }, { recurrence: "daily" },
    { projectId: project }, { columnId: "other" }, { priority: ["medium"] }, { priority: "low" }, { title: " " },
    { description: `Live OS: ${"b".repeat(64)}` }, { priority: undefined }]) {
    expect((await g.post(g.board, path, { ...body, ...invalid })).status).toBe(400);
  }
  for (const other of [`${path}/`, `${path}?next=1`, `/task//${project}`, `/task/${project}/tasks`, "/tasks"]) {
    expect((await g.post(g.board, other, body)).status).toBe(404);
  }
  const headers = { Authorization: `Bearer ${g.board}`, "Idempotency-Key": incident };
  for (const method of ["PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]) {
    expect((await fetch(g.url + path, { method, headers })).status).toBe(405);
  }
  expect((await fetch(g.url + path, { method: "POST", headers, body: JSON.stringify(body) })).status).toBe(415);
  expect((await fetch(g.url + path, { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: "{" })).status).toBe(400);
  expect((await g.post(g.board, path, body, "bad")).status).toBe(400);
  expect((await g.get(g.verify, "foreign")).status).toBe(404);
  expect(g.calls).toHaveLength(0);
});

it("pins the stored ID, marker and project on both GET and POST replay, including after restart", async () => {
  const g = await gateway(store());
  const create = () => g.post(g.board, `/task/${project}`, body);
  await Promise.all(Array.from({ length: 6 }, create));
  expect(g.calls.filter(c => c.name === "kaneo__create_task")).toHaveLength(1);
  await g.restart();
  expect((await g.get(g.verify, "task_1")).status).toBe(200);
  const before = g.calls.length;
  for (const other of ["task_2", "%74ask_1", "task_1/", "task_1?other", "/task_1"]) {
    expect((await g.get(g.verify, other)).status).toBe(404);
  }
  expect(g.calls).toHaveLength(before);
  for (const bad of [{ id: "foreign" }, { projectId: "foreign" }, { description: "unrelated" }, { userId: undefined }]) {
    g.upstreamResult.read = bad;
    expect((await g.get(g.verify, "task_1")).status).toBe(502);
    expect((await create()).status).toBe(502);
  }
  g.upstreamResult.read = { userId: "assigned_later", description: `${body.description}\nnot for the dispatcher` };
  expect((await (await g.get(g.board, "task_1")).json()).description).toBe(body.description);
  expect(g.calls.filter(c => c.name === "kaneo__create_task")).toHaveLength(1);
});

it("keeps ambiguous, partial, assigned and foreign creates unreadable and never resubmits them", async () => {
  const g = await gateway(store());
  const invalid = [{ userId: undefined }, { userId: 1 }, { userId: "agent" }, { assigneeId: false }, { assigneeId: "agent" },
    { status: "ready" }, { projectId: "foreign" }, { description: "unrelated" }, { error: true }, null];
  const post = (i: number) => {
    const key = String(i).repeat(64);
    return g.post(g.board, `/task/${project}`, { ...body, description: `Live OS: ${key}` }, key);
  };
  for (const [i, change] of invalid.entries()) {
    g.upstreamResult.create = change ?? {}; g.upstreamResult.lose = change === null;
    expect((await post(i)).status).toBe(502);
  }
  await g.restart();
  for (const i of invalid.keys()) {
    expect((await post(i)).status).toBe(409);
    expect((await g.get(g.verify, `task_${i + 1}`)).status).toBe(404);
  }
  expect(g.calls).toHaveLength(invalid.length);
});

it("cannot substitute a different project, generic upstream or shared board/verify identity", async () => {
  const { config } = await gateway();
  for (const override of [{ project: "other" }, { boardKey: config.verifyKey }, { verifyKey: config.upstream.key },
    { upstream: { ...config.upstream, url: "https://board.invalid/api" } },
    { tools: { create: "other__create_task", get: "other__get_task" } },
    { tools: { ...config.tools, get: "kaneo__list_tasks" } }]) {
    expect(() => kaneoGateway(database(), { ...config, ...override })).toThrow();
  }
});

it("confines each A2A key to a typed review and its own history-free report, even after restart", async () => {
  const agents = AGENTS.map(owner => ({ owner, agent: randomUUID(), key: randomUUID() }));
  const [dev, watcher] = [agents[0]!, agents[1]!];
  const seen: string[] = [], upstreamKey = randomUUID();
  const job: Review = { incident, taskId: "t1", projectId: project, number: 8, owner: dev.owner, mode: "approval_required", reportRequired: true };
  const report = { incident, taskId: job.taskId, outcome: "reviewed", evidenceRef: "board-note" };
  const upstream = await listen(createServer(async (req, res) => {
    if (req.headers.authorization !== `Bearer ${upstreamKey}` || req.url !== `/v2/a2a/${dev.agent}`) return res.writeHead(403).end();
    let raw = ""; for await (const part of req) raw += part;
    const { id, method, params } = JSON.parse(raw);
    seen.push(method);
    const result = method === "SendMessage"
      ? { task: { id: "run-1", status: { state: "TASK_STATE_SUBMITTED" } } }
      : { id: params.id, status: { state: "TASK_STATE_COMPLETED" }, history: ["unrelated"], artifacts: [
        { name: "log", parts: [{ text: "unrelated" }] },
        { name: "agent-response", parts: [{ text: JSON.stringify({ ...report, extra: "unrelated" }) }] },
      ] };
    res.end(JSON.stringify({ jsonrpc: "2.0", id, result }));
  }));
  const file = store(), service = { url: upstream, key: upstreamKey };
  let db = database(file), url = await listen(a2aProxy(db, service, agents));
  const id = randomUUID(), review = reviewParams(job, id, "proxy"), read = { id: "run-1", historyLength: 0 };
  const send = (route: typeof dev, method: string, params: object) => fetch(`${url}/v2/a2a/${route.agent}`, {
    method: "POST", headers: { Authorization: `Bearer ${route.key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }) });
  expect((await send({ ...watcher, key: dev.key }, "SendMessage", review)).status).toBe(401);
  expect((await send({ ...dev, agent: randomUUID() }, "SendMessage", review)).status).toBe(404);
  expect((await send(watcher, "SendMessage", review)).status).toBe(403);
  expect((await send(dev, "CancelTask", read)).status).toBe(403);
  for (const invalid of [reviewParams(job, id, "agent"), { ...review, contextId: "other" },
    { ...review, configuration: { returnImmediately: false } }, { ...review, message: { ...review.message, parts: [{ text: "other" }] } },
    ...[{ projectId: "other" }, { owner: "Kostadin" }, { mode: "run_and_report" }, { recipe: "anything" }, { reportRequired: false }]
      .map(change => ({ ...review, message: { ...review.message, parts: [{ data: { ...job, ...change } }] } }))]) {
    expect((await send(dev, "SendMessage", invalid)).status).toBe(403);
  }
  expect((await send(dev, "GetTask", read)).status).toBe(404);
  expect(seen).toHaveLength(0);
  expect((await send(dev, "SendMessage", review)).status).toBe(200);
  db.close(); db = database(file); url = await listen(a2aProxy(db, service, agents));
  expect((await send(dev, "SendMessage", review)).status).toBe(409);
  expect((await send(watcher, "GetTask", read)).status).toBe(404);
  expect((await send(dev, "GetTask", { ...read, historyLength: 1 })).status).toBe(403);
  const answer = await (await send(dev, "GetTask", read)).json();
  expect(answer.result.artifacts).toEqual([{ name: "agent-response", parts: [{ text: JSON.stringify(report) }] }]);
  expect(answer.result).not.toHaveProperty("history");
  expect(seen).toEqual(["SendMessage", "GetTask"]);
});

it("delivers one Nod approval card and retires it without deciding", async () => {
  const { nodInbox } = await import("../../ops/approval-nod-worker.mts");
  const sent: string[] = [];
  const db = new DatabaseSync(":memory:"); databases.push(db);
  const inbox = nodInbox(db, { origin: "https://live.example", owner: "kostadin",
    readKey: randomUUID(), botId: randomUUID(),
    gateway: { url: "https://archestra.example/v1/mcp/x", key: randomUUID() } },
    async (text) => { sent.push(text); });
  const card = { text: "Заявка за решение", url: "https://live.example/inbox/nod?request=notify-1",
    expiresAt: "2026-12-27T00:00:00.000Z" };
  await inbox.upsert("notify-1", card);
  expect(await inbox.delivered()).toEqual(["notify-1"]);
  expect(sent[0]).toContain(card.url);
  expect(sent[0]).toContain("Решението е само в Live OS");
  await inbox.retire("notify-1");
  expect(await inbox.delivered()).toEqual([]);
  expect(sent).toHaveLength(2);
});
