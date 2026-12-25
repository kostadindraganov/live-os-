import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { openDb } from "@/server/db";
import { nodeIncident, requestRepair } from "@/server/repairs";
import { KaneoBoard } from "../../ops/repair-board.mts";
import { repairServer } from "../../ops/repair-relay.mts";

async function listen(server: Server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}

it("one deferred board task, no agent until an explicit fix, one confirmed handoff and observed status on the same link", async () => {
  const now = Date.now();
  const target = { kind: "node" as const, id: "coolify" };
  const problem = nodeIncident({ id: target.id, label: "App", state: "blocked", parentId: null, kind: "system", issues: 0, active: false,
    blockedReason: "Health check 503", observedAt: new Date(now).toISOString() }, now)!;
  const app = openDb(":memory:"), orders = new DatabaseSync(":memory:");
  const read = randomUUID(), board = randomUUID(), worker = randomUUID();
  let actions = 0, tasks = 0, task: Record<string, unknown> = {};
  const upstream = createServer(async (req, res) => {
    let raw = ""; for await (const chunk of req) raw += chunk;
    const send = (v: object) => res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(v));
    if (req.url === "/assign" && req.method === "POST" && req.headers.authorization === `Bearer ${worker}`) {
      const m = JSON.parse(raw); actions++;
      return send({ ...m, accepted: m.taskId === "task_1" && m.owner === "Ops Watcher" && m.recipe === "refresh-check" &&
        m.mode === "run_and_report" && m.reportRequired && !m.description });
    }
    if (req.headers.authorization === `Bearer ${board}`) {
      if (req.url === "/api/task/project1" && req.method === "POST") {
        tasks++; task = { ...JSON.parse(raw), id: "task_1", projectId: "project1", number: 52, userId: null }; return send(task);
      }
      if (req.url === "/api/task/task_1" && req.method === "GET") return send(task);
    }
    return res.writeHead(403).end();
  });
  const url = await listen(upstream);
  const mapping = { api: { url: `${url}/api`, key: board }, project: "project1", taskLink: "https://board.invalid/tasks/{id}" };
  const server = repairServer(new KaneoBoard(orders, { ...mapping, dispatch: { url: `${url}/assign`, key: worker } }), read, [
    { node: target.id, owner: "Ops Watcher", reason: "Health check 503", safe: true, reversible: true, confidence: 0.71, recipe: "refresh-check" },
  ]);
  try {
    const relay = { url: `${await listen(server)}/repairs`, key: read, origin: "https://board.invalid" };
    const later = await requestRepair(app, relay, target, problem, true, "later");
    expect(later.receipt).toMatchObject({ status: "deferred", id: "#52", url: "https://board.invalid/tasks/task_1" });
    expect(task.title).toMatch(/^Проблем за оправяне/);
    // "Направи таск" on the same problem finds this very task.
    expect((await requestRepair(app, relay, target, problem, true, "task")).receipt).toEqual(later.receipt);
    expect(task.status).toBe("backlog"); expect(task.description).toContain("Health check 503");
    expect([tasks, actions]).toEqual([1, 0]);
    const pin = { ...target, incident: later.receipt!.incident };
    expect((await requestRepair(app, relay, pin, { ...problem, description: "different" }, true)).state).toBe("changed");
    // Lost before the relay: no implicit retries; a later authenticated read can verify it is still deferred.
    expect((await requestRepair(app, { ...relay, url: `${relay.url}/missing` }, pin, problem, true)).state).toBe("unconfirmed");
    expect((await requestRepair(app, relay, pin, problem, false)).state).toBe("unconfirmed");
    app.prepare("UPDATE repair_orders SET started=? WHERE incident=?").run(now - 61_000, pin.incident);
    expect((await requestRepair(app, relay, pin, problem, false)).receipt?.status).toBe("deferred");
    expect([tasks, actions]).toEqual([1, 0]);
    const receipts = await Promise.all(Array.from({ length: 8 }, () => requestRepair(app, relay, pin, problem, true)));
    expect(receipts.some(r => r.receipt?.status === "created")).toBe(true);
    for (const [from, to] of [["in-progress", "working"], ["blocked", "blocked"], ["done", "done"]]) {
      task.status = from;
      expect((await requestRepair(app, relay, pin, null, false)).receipt).toMatchObject({ id: "#52", status: to });
    }
    expect((await requestRepair(app, relay, target, problem, true, "later")).receipt?.status).toBe("done");
    expect([tasks, actions]).toEqual([1, 1]);
  } finally {
    for (const s of [server, upstream]) { s.closeAllConnections(); s.close(); }
    app.close(); orders.close();
  }
});
