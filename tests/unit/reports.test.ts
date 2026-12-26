import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { readConfig } from "../../collector/config.mts";
import { readReports, weekFrom } from "../../collector/reports.mts";
import { readWeek } from "@/server/agent-week";

const asOf = Date.parse("2026-12-25T12:00:00Z");
const base = { run_key: "r1", agent_id: "a", status: "running", started_at: new Date(asOf-60000).toISOString(), task_id: "123" };
it("a task can have several runs; take each run's last state, not its history, and preserve real zero cost", () => {
  const done = { ...base, updated_at: new Date(asOf).toISOString(), status: "done", tokens: 42, cost_usd: 0 };
  const rows = [done, base, done, { ...done, run_key: "r2", task_id: "#123", status: "failed", tokens: 7 },
    { ...done, run_key:"old", started_at:new Date(asOf-7*86400000).toISOString() }];
  const week = readWeek(weekFrom({ asOf, complete:true, rows },asOf),asOf);
  expect(week?.agents).toEqual([{nodeId:"archestra/agent/a",tasks:1,runs:2,done:1,failed:1,running:0,blocked:0,tokens:49,costUsd:0}]);
  expect(JSON.stringify(week)).not.toContain("run_key");
});
it("a missing measure is unknown and a conflicting run cannot become a success", () => {
  const rows=[base,{...base,status:"done"},{...base,agent_id:"b",run_key:"r2",status:"blocked",task_id:null}];
  rows.push({ ...base, updated_at: new Date(asOf).toISOString(), status: "done" } as typeof base);
  for (const ordered of [rows, rows.toReversed()]) {
    const week=weekFrom({asOf,complete:true,rows:ordered},asOf);
    expect(week.complete).toBe(false);expect(week.agents).toHaveLength(1);
    expect(week.agents[0]).toMatchObject({blocked:1,tasks:null,costUsd:null,tokens:null});
  }
});

const v3 = { url: "https://register.invalid/api/v3/data/base1/table1/records", key: randomUUID() };
const nocodb = (pages: (object | number)[]) => {
  const asked: { url: URL; init: RequestInit }[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    asked.push({ url: new URL(url), init });
    const page = pages[asked.length - 1]!;
    return typeof page === "number" ? Response.json({ error: "x" }, { status: page }) : Response.json(page);
  });
  return asked;
};
const record = (id: number, extra: object = {}) => ({ id, fields: { run_key: `r${id}`, agent_id: "a", status: "done", started_at: "2026-12-25 11:00:00+00:00", task_id: `#${id}`, tokens: 5, cost_usd: "0.01", ...extra } });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("NocoDB v3: reads every page until an explicit null, always at our own address", async () => {
  const asked = nocodb([{ records: [record(1), record(2, { status: "failed" })], next: `${v3.url}?page=2&pageSize=1000` }, { records: [record(3)], next: null }]);
  const { weekly } = await readReports({ ...v3, view: "vw1" }, asOf);
  expect(weekly.complete).toBe(true);
  expect(weekly.agents).toEqual([{ nodeId: "archestra/agent/a", runs: 3, tasks: 3, done: 2, failed: 1, running: 0, blocked: 0, tokens: 15, costUsd: 0.03 }]);
  expect(asked.map(({ url }) => [url.origin + url.pathname, url.searchParams.get("page"), url.searchParams.get("viewId")])).toEqual([[v3.url, "1", "vw1"], [v3.url, "2", "vw1"]]);
  expect(asked[0]!.url.searchParams.getAll("fields")).toEqual(["run_key", "agent_id", "started_at", "status", "updated_at", "task_id", "tokens", "cost_usd", "counters", "kind"]);
  expect(asked[0]!.url.searchParams.get("pageSize")).toBe("100");
  expect(asked.map(({ url }) => url.searchParams.get("where"))).toEqual(Array(2).fill("@(started_at,gte,exactDate,2026-12-17)"));
  expect(asked[0]!.init).toMatchObject({ headers: { "xc-token": v3.key }, redirect: "manual" });
});
it("NocoDB v3: no view and other column names; an empty field is unknown", async () => {
  const fields = { run_key: "Run", agent_id: "Agent", started_at: "Start", status: "State" };
  const asked = nocodb([{ records: [{ id: "x1", fields: { Run: "r", Agent: "a", Start: "2026-12-25T11:00:00Z", State: "running" } }], next: null }]);
  expect((await readReports({ ...v3, fields }, asOf)).weekly.agents[0]).toMatchObject({ running: 1, tokens: null, costUsd: null, tasks: null });
  expect(asked[0]!.url.searchParams.get("where")).toBe("@(Start,gte,exactDate,2026-12-17)");
  expect([asked[0]!.url.searchParams.has("viewId"), asked[0]!.url.searchParams.getAll("fields")]).toEqual([false, ["Run", "Agent", "Start", "State"]]);
  nocodb([{ records: [record(1), { id: 2 }], next: null }]);
  expect((await readReports(v3, asOf)).weekly.complete).toBe(false);
});
it("NocoDB v3: a refused, moved, endless or unknown answer is not read at all", async () => {
  const more = { next: `${v3.url}?page=2` }, end = { next: null };
  const many = (from: number) => Array.from({ length: 1000 }, (_, i) => record(from + i));
  const cases: Record<string, (object | number)[]> = {
    "unknown column": [422], refused: [403], "second page fails": [{ records: [record(1)], ...more }, 500],
    "a row twice": [{ records: [record(1)], ...more }, { records: [record(1)], ...end }], "empty page with more": [{ records: [], ...more }],
    "nothing found, as with a text column": [{ records: [], ...end }],
    "v2 shape": [{ list: [], pageInfo: { totalRows: 0, isLastPage: true } }], "no id": [{ records: [{ fields: {} }], ...end }], "strange next": [{ records: [record(1)], next: 2 }],
    "over the limit": [{ records: many(0), ...more }, { records: many(1000), ...more }, { records: [record(5000)], ...end }],
  };
  for (const [name, pages] of Object.entries(cases)) {
    nocodb(pages);
    await expect(readReports(v3, asOf), name).rejects.toThrow();
  }
});
it("NocoDB v3: a `next` that is there must be null or an address of the same table; anything else stops at once", async () => {
  const good = new URL(v3.url);
  const cases: Record<string, unknown> = {
    "empty text": "", "only a path": `${good.pathname}?page=2`, "not an address": "page 2",
    "another host": `https://elsewhere.invalid${good.pathname}?page=2`, "another scheme": v3.url.replace("https", "http"), "another port": `https://register.invalid:8443${good.pathname}`,
    "another table": v3.url.replace("table1", "table2"), "with a login": v3.url.replace("//", "//u:p@"),
  };
  for (const [name, next] of Object.entries(cases)) {
    const asked = nocodb([{ records: [record(1)], next }, { records: [record(2)], next: null }]);
    await expect(readReports(v3, asOf), name).rejects.toThrow();
    expect(asked, name).toHaveLength(1);
  }
});
it("NocoDB v3: a page that is not full and has no `next` is the end; a full one without it proves nothing", async () => {
  const records = (from: number, n: number) => Array.from({ length: n }, (_, i) => record(from + i));
  const runs = async (...pages: object[]) => {
    const asked = nocodb(pages);
    const { weekly } = await readReports(v3, asOf);
    expect(asked).toHaveLength(pages.length);
    return [weekly.complete, weekly.agents[0]?.runs];
  };
  const next = `${v3.url}?page=2`;
  expect(await runs({ records: records(0, 99), nestedNext: null })).toEqual([true, 99]);
  expect(await runs({ records: records(0, 100), next }, { records: records(100, 1) })).toEqual([true, 101]);
  expect(await runs({ records: records(0, 100), next: null })).toEqual([true, 100]);
  for (const pages of [[{ records: records(0, 100), nestedNext: null }], [{ records: records(0, 100), next }, { records: records(100, 100) }]]) {
    nocodb(pages);
    await expect(readReports(v3, asOf)).rejects.toThrow();
  }
});
it("NocoDB v3: exactly 2000 rows are read, one page more is not even asked for, and a page that goes over is refused", async () => {
  const page = (n: number, size = 100, last = false) => ({ records: Array.from({ length: size }, (_, i) => record(n * 1000 + i)), next: last ? null : `${v3.url}?page=${n + 1}` });
  const pages = (last: object) => [...Array.from({ length: 19 }, (_, i) => page(i + 1)), last];
  let asked = nocodb(pages(page(20, 100, true)));
  expect((await readReports(v3, asOf)).weekly).toMatchObject({ complete: true, agents: [{ runs: 2000 }] });
  expect(asked).toHaveLength(20);
  asked = nocodb([...pages(page(20)), page(21, 1, true)]);
  await expect(readReports(v3, asOf)).rejects.toThrow();
  expect(asked).toHaveLength(20);
  nocodb(pages(page(20, 101, true)));
  await expect(readReports(v3, asOf)).rejects.toThrow();
});
it("the projection without a view is asked as before, with no filter, and may be empty", async () => {
  const asked = nocodb([{ version: 1, table: "agent_reports", generatedAt: new Date(asOf).toISOString(), complete: true, rows: [] }]);
  const url = "https://register.invalid/agent-reports";
  expect((await readReports({ url, key: randomUUID() }, asOf)).weekly).toMatchObject({ complete: true, agents: [] });
  expect(asked[0]!.url.href).toBe(url);
});

it("reads the Register as NocoDB 2026.12.0 serves it, from the settings to the week, over a real connection", async () => {
  const columns = ["Id", "run_key", "agent_id", "started_at", "status", "finished_at", "tokens", "task_id", "cost_usd", "kind", "summary"];
  const at = (hours: number) => `${new Date(asOf - hours * 3_600_000).toISOString().slice(0, 19).replace("T", " ")}+00:00`;
  // 250 runs of this week, one of them still running and one a test, and 1000 old ones that must stay in the table.
  const table = [...Array.from({ length: 1000 }, (_, i) => 24 * 30 + i), ...Array.from({ length: 250 }, (_, i) => i / 2 + 1)].map((hours, i) => ({
    Id: i + 1, run_key: `run-${i + 1}`, agent_id: i % 2 ? "agent-b" : "agent-a", started_at: at(hours), status: i === 1249 ? "running" : i % 10 ? "done" : "failed",
    finished_at: i === 1249 ? null : at(hours - 0.5), tokens: 10, task_id: null, cost_usd: null, kind: i === 1248 ? "test" : null, summary: "LEAK-CANARY" }));
  const key = randomUUID(), path = "/api/v3/data/base1/table1/records";
  const asked: URL[] = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url!, base);
    asked.push(url);
    const say = (status: number, body: object) => res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
    const q = url.searchParams, wanted = q.getAll("fields");
    if (url.pathname !== path) return say(404, { error: "ERR_TABLE_NOT_FOUND" });
    if (req.headers["xc-token"] !== key) return say(401, {});
    if (wanted.some((name) => !columns.includes(name))) return say(422, { error: "ERR_FIELD_NOT_FOUND" });
    const [, column, day] = /^@\((\w+),gte,exactDate,(\d{4}-\d\d-\d\d)\)$/.exec(q.get("where") ?? "") ?? [];
    if (!column || !day || q.get("viewId") !== "vw1") return say(400, {});
    const rows = table.filter((r) => String(r[column as "started_at"]) >= day);
    const [page, size] = [Number(q.get("page")), Number(q.get("pageSize"))];
    const next = new URL(url); next.searchParams.set("page", String(page + 1));
    say(200, { records: rows.slice((page - 1) * size, page * size).map(({ Id, ...row }) => ({ id: Id, id_fields: { Id }, fields: Object.fromEntries(Object.entries(row).filter(([name]) => wanted.includes(name))) })),
      next: page * size < rows.length ? next.href : null, nestedNext: null });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const dir = mkdtempSync(join(tmpdir(), "reports-"));
  const map: Record<string, string> = { run_key: "run_key", agent_id: "agent_id", started_at: "started_at", status: "status", updated_at: "finished_at", tokens: "tokens", task_id: "task_id", cost_usd: "cost_usd", kind: "kind" };
  const settings = (columnsFile: object, url = base + path) => {
    writeFileSync(join(dir, "columns.json"), JSON.stringify(columnsFile)); writeFileSync(join(dir, "key"), key);
    return readConfig({ COLLECTOR_READ_KEY: randomUUID(), AGENT_REPORTS_URL: url, AGENT_REPORTS_VIEW: "vw1", AGENT_REPORTS_KEY_FILE: join(dir, "key"), AGENT_REPORTS_COLUMNS_FILE: join(dir, "columns.json") }).reports!;
  };
  try {
    const { weekly } = await readReports(settings(map), asOf);
    expect(weekly.complete).toBe(true);
    expect(weekly.agents).toEqual([
      { nodeId: "archestra/agent/agent-a", runs: 124, tasks: null, done: 99, failed: 25, running: 0, blocked: 0, tokens: 1240, costUsd: null },
      { nodeId: "archestra/agent/agent-b", runs: 125, tasks: null, done: 124, failed: 0, running: 1, blocked: 0, tokens: 1250, costUsd: null },
    ]);
    expect(asked.map((u) => u.searchParams.get("page"))).toEqual(["1", "2", "3"]);
    expect(JSON.stringify(weekly)).not.toContain("LEAK-CANARY");
    await expect(readReports(settings({ ...map, counters: "counters" }), asOf)).rejects.toThrow(); // no such column
    // The address of v2 is gone, and it is refused at the start instead of being read as something else.
    expect(() => settings(map, `${base}/api/v2/tables/table1/records`)).toThrow("v3 records address");
  } finally {
    server.closeAllConnections(); server.close(); rmSync(dir, { recursive: true, force: true });
  }
});
