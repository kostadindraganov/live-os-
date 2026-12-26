import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { Server } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it } from "vitest";
import { FACTORY_OPS_PROJECT as project } from "../../collector/work.mts";
import { a2aProxy } from "../../ops/a2a-proxy.mts";
import { kaneoGateway } from "../../ops/kaneo-gateway.mts";

const servers: Server[] = [], databases: DatabaseSync[] = [];
async function listen(s: Server) {
  servers.push(s); s.listen(0, "127.0.0.1"); await once(s, "listening");
  return `http://127.0.0.1:${(s.address() as { port: number }).port}`;
}
afterEach(() => {
  for (const s of servers.splice(0)) { s.closeAllConnections(); s.close(); }
  for (const db of databases.splice(0)) if (db.isOpen) db.close();
});

const incident = "a".repeat(64);
const body = { title: "Проблем · тест", description: `Live OS: ${incident}\nМаршрут: DevOps.`,
  status: "backlog", priority: "medium" };

async function gateway() {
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
      return task;
    }
    const task = tasks.get(String(args.taskId));
    if (!task) throw Error("missing");
    return { ...task, status: "in-progress" }; // moved after creation: still readable
  };
  const db = new DatabaseSync(":memory:"); databases.push(db);
  const url = await listen(kaneoGateway(db,
    { boardKey: board, verifyKey: verify, upstream: { url: "https://archestra.example/v1/mcp/x", key: upstream },
      project, tools: { create: "kaneo__create_task", get: "kaneo__get_task" } }, call));
  const post = (key: string, path: string, data: object, key2 = incident) => fetch(`${url}${path}`, {
    method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json",
      "Idempotency-Key": key2 }, body: JSON.stringify(data) });
  const get = (key: string, id: string) =>
    fetch(`${url}/task/${id}`, { headers: { Authorization: `Bearer ${key}` } });
  return { board, verify, calls, post, get, url };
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

it("binds each A2A key to exactly one pinned agent and method", async () => {
  const agents = [randomUUID(), randomUUID(), randomUUID()];
  const keys = [randomUUID(), randomUUID(), randomUUID()];
  const seen: { url: string; auth: string; method: string }[] = [];
  const forward = (async (url: string, init: RequestInit) => {
    seen.push({ url, auth: (init.headers as Record<string, string>).Authorization!,
      method: JSON.parse(String(init.body)).method });
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: "1", result: {} }),
      { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  const upstreamKey = randomUUID();
  const url = await listen(a2aProxy({ url: "https://archestra.example", key: upstreamKey },
    agents.map((agent, i) => ({ agent, key: keys[i]! })), forward));
  const send = (agent: string, key: string, method = "SendMessage") => fetch(`${url}/v2/a2a/${agent}`, {
    method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: "1", method, params: {} }) });

  expect((await send(agents[0]!, keys[0]!)).status).toBe(200);
  expect(seen[0]!.url).toBe(`https://archestra.example/v2/a2a/${agents[0]}`);
  expect(seen[0]!.auth).toBe(`Bearer ${upstreamKey}`);
  // DevOps key on the watcher route, an unpinned agent, and a foreign method all fail closed.
  expect((await send(agents[1]!, keys[0]!)).status).toBe(401);
  expect((await send(randomUUID(), keys[0]!)).status).toBe(404);
  expect((await send(agents[0]!, keys[0]!, "CancelTask")).status).toBe(403);
  expect(seen).toHaveLength(1);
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
