import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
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
  expect(asked[0]!.url.searchParams.get("fields")).toBe("run_key,agent_id,started_at,status,updated_at,task_id,tokens,cost_usd,counters,kind");
  expect(asked.map(({ url }) => url.searchParams.get("where"))).toEqual(Array(2).fill("@(started_at,gte,exactDate,2026-12-17)"));
  expect(asked[0]!.init).toMatchObject({ headers: { "xc-token": v3.key }, redirect: "manual" });
});
it("NocoDB v3: no view and other column names; an empty field is unknown", async () => {
  const fields = { run_key: "Run", agent_id: "Agent", started_at: "Start", status: "State" };
  const asked = nocodb([{ records: [{ id: "x1", fields: { Run: "r", Agent: "a", Start: "2026-12-25T11:00:00Z", State: "running" } }], next: null }]);
  expect((await readReports({ ...v3, fields }, asOf)).weekly.agents[0]).toMatchObject({ running: 1, tokens: null, costUsd: null, tasks: null });
  expect(asked[0]!.url.searchParams.get("where")).toBe("@(Start,gte,exactDate,2026-12-17)");
  expect([asked[0]!.url.searchParams.has("viewId"), asked[0]!.url.searchParams.get("fields")]).toEqual([false, "Run,Agent,Start,State"]);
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
it("NocoDB v3: null, a missing `next` on a short page, or an address of the same table ends/continues; anything else stops at once", async () => {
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
it("NocoDB v3: exactly 2000 rows are read, and a page that goes over is refused before its rows are looked at", async () => {
  const page = (from: number, n: number, next: string | null) => ({ records: Array.from({ length: n }, (_, i) => record(from + i)), next });
  const next = `${v3.url}?page=2`;
  nocodb([page(0, 1000, next), page(1000, 1000, null)]);
  expect((await readReports(v3, asOf)).weekly.agents[0]?.runs).toBe(2000);
  const looked = vi.fn();
  const over = page(1000, 1001, null);
  Object.defineProperty(over.records[0]!, "id", { get: looked });
  vi.stubGlobal("fetch", async (url: string) => {
    const body = url.includes("page=1&") || url.endsWith("page=1") ? page(0, 1000, next) : over;
    const reply = new Response("{}");
    if (body !== over) return Response.json(body);
    vi.spyOn(JSON, "parse").mockReturnValueOnce(over);
    return reply;
  });
  await expect(readReports(v3, asOf)).rejects.toThrow();
  expect(looked).not.toHaveBeenCalled();
});
it("NocoDB v2: every page of the view asks only for the period, by the name of the column there", async () => {
  const v2 = { url: "https://register.invalid/api/v2/tables/table1/records", key: randomUUID(), view: "vw1" };
  const row = (Id: number) => ({ Id, run_key: `r${Id}`, agent_id: "a", status: "done", Started: "2026-12-25T11:00:00Z" });
  const page = (list: object[], totalRows: number, isLastPage: boolean) => ({ list, pageInfo: { totalRows, isLastPage } });
  const fields = { run_key: "run_key", agent_id: "agent_id", started_at: "Started", status: "status" };
  let asked = nocodb([page([row(1)], 2, false), page([row(2)], 2, true)]);
  expect((await readReports({ ...v2, fields }, asOf)).weekly).toMatchObject({ complete: true, agents: [{ runs: 2 }] });
  expect(asked.map(({ url }) => [url.searchParams.get("where"), url.searchParams.get("viewId"), url.searchParams.get("offset")]))
    .toEqual([["@(Started,gte,exactDate,2026-12-17)", "vw1", "0"], ["@(Started,gte,exactDate,2026-12-17)", "vw1", "1"]]);
  // The day is the one in UTC, also just after midnight there.
  asked = nocodb([page([], 0, true)]);
  await expect(readReports(v2, Date.parse("2027-01-05T00:00:01Z"))).rejects.toThrow();
  expect(asked[0]!.url.searchParams.get("where")).toBe("@(started_at,gte,exactDate,2026-12-28)");
});
it("the projection without a view is asked as before, with no filter, and may be empty", async () => {
  const asked = nocodb([{ version: 1, table: "agent_reports", generatedAt: new Date(asOf).toISOString(), complete: true, rows: [] }]);
  const url = "https://register.invalid/agent-reports";
  expect((await readReports({ url, key: randomUUID() }, asOf)).weekly).toMatchObject({ complete: true, agents: [] });
  expect(asked[0]!.url.href).toBe(url);
});

it("NocoDB v3: live NocoDB omits `next` on the last page; a full page without it is refused", async () => {
  nocodb([{ records: [record(1), record(2)] }]);
  await expect(readReports(v3, asOf)).resolves.toMatchObject({ weekly: expect.anything() });
  const full = Array.from({ length: 1000 }, (_, i) => record(i + 1));
  nocodb([{ records: full }]);
  await expect(readReports(v3, asOf)).rejects.toThrow();
});
