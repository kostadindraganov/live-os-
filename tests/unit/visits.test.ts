import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Changes } from "../../collector/changes.mts";
import { notifyWork } from "../../collector/work.mts";
import type { FeedItem, SourceHealth } from "@/lib/contract";
import { makeBriefing } from "@/server/briefing";
import { openDb } from "@/server/db";
import { FeedKeeper } from "@/server/keepers";
import { markVisit, visits } from "@/server/visits";
import { readWork } from "@/server/work";

const T = Date.parse("2026-12-25T12:00:00Z");
const iso = (ms = 0) => new Date(T + ms).toISOString();
const healthy: SourceHealth = { state: "ok", rejected: 0, generatedAt: iso() };
const change = (dt: number): FeedItem => ({
  id: `change/${dt}`, nodeId: "brain", title: `Промяна ${dt}`, source: "Събирач", occurredAt: iso(dt),
  level: "attention", channel: "diagnostics", transition: "problem",
});
const work = { origin: "board", generatedAt: iso(), tasks: [], partial: false };
const input = (): Parameters<typeof makeBriefing>[0] => ({
  visit: { since: T - 1000, opened: T - 100 },
  status: { mode: "live", nodes: [{ id: "hub", label: "Core", kind: "system", state: "ok", observedAt: iso(), parentId: null, issues: 0, active: false }], source: healthy, links: [], serverNow: iso() },
  feed: { items: [], source: healthy, work: readWork(work, T) },
  approvals: { mode: "live", serverNow: iso(), source: healthy, items: [] },
});

describe("Докато ме нямаше", () => {
  it("persists two entrances across reopening SQLite, not page refreshes or another data mode", () => {
    const dir = mkdtempSync(join(tmpdir(), "visits-"));
    const path = join(dir, "book.db");
    let db = openDb(path);
    try {
      markVisit(db, "live", T, true);
      markVisit(db, "mock", T + 1000, true);
      markVisit(db, "live", T + 120_000);
      expect(visits(db, "live")).toEqual({ since: null, opened: T });
      db.close(); db = openDb(path);
      markVisit(db, "live", T + 150_000, true);
      expect(visits(db, "live")).toEqual({ since: T, opened: T + 150_000 });
      markVisit(db, "live", T + 2_000_000);
      markVisit(db, "live", T + 2_000_000);
      markVisit(db, "live", T - 1, true);
      expect(visits(db, "live")).toEqual({ since: T + 150_000, opened: T + 2_000_000 });
    } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
  });

  it("uses the half-open visit window, not the polling clock, and never parses words as recovery", () => {
    const x = input();
    x.feed.items = [change(-1000), change(-999), { ...change(-100), transition: "recovered" }, change(-99),
      { ...change(-101), title: "Изглежда оправено", transition: undefined }];
    const result = makeBriefing(x, T);
    expect(result.groups.map((g) => g.rows.map((r) => r.label))).toEqual([["Промяна -999"], ["Промяна -100"]]);
    expect(result.lead).toBe("Нови проблеми: 1");
  });

  it("includes current incidents outside the visit and marks an uncovered end of the feed", () => {
    const x = input();
    const row = x.status.nodes[0]!;
    x.status.nodes = [{ ...row, id: "coolify", state: "blocked", observedAt: iso(-40_000) },
      { ...row, id: "client/qm", power: "unknown" }, { ...row, state: "stopped" }];
    expect(makeBriefing(x, T)).toMatchObject({ lead: "Критични сега: 1", diagnosis: { critical: 1, unconfirmed: 1, stopped: 1 },
      groups: [{ rows: [{ nodeId: "coolify" }] }] });
    x.feed.source = { ...healthy, generatedAt: iso(-500) };
    x.feed.items = [change(-600)];
    expect(makeBriefing(x, T).lead).toBe("Нови проблеми: поне 1");
  });

  it("only says nothing new for a complete interval and never extrapolates stale data", () => {
    const x = input();
    expect(makeBriefing(x, T).lead).toBe("Нищо ново");
    expect(makeBriefing({ ...x, visit: { opened: T, since: null } }, T).lead).toBe("Първо влизане");
    expect(makeBriefing(x, T + 181_000).lead).toBe("Непълни данни");
    x.feed.work = null;
    expect(makeBriefing(x, T).missing).toContain("Бордът не се чете.");
  });

  it("keeps only explicit completions in the interval and does not expose extra fields", () => {
    const feed = new FeedKeeper();
    feed.ingest({ version: 1, generatedAt: iso(), items: [], work: { ...work, tasks: [
      { id: "34", status: "done", title: "Готово", completedAt: iso(-150), notes: "NEVER-FORWARD" },
      { id: "35", status: "done", title: "Без край", lastActivityAt: iso(-200) },
      { id: "36", status: "done", title: "Бъдеще", completedAt: iso(1) },
    ] } }, T);
    const x = input(); x.feed.work = feed.work;
    const out = makeBriefing(x, T);
    expect(out.groups[0]?.rows.map((r) => r.label)).toEqual(["34 · Готово"]);
    expect(out.missing).toContain("Част от задачите не се четат.");
    expect(JSON.stringify(feed.work)).not.toContain("NEVER-FORWARD");
  });

  it("evaluates only confirmed collector transitions, including a problem resolved while away", () => {
    const changes = new Changes();
    for (const [i, state] of (["ok", "blocked", "stopped", "ok"] as const).entries()) {
      changes.note([{ id: "brain", state, observedAt: iso(-900 + i * 100) }], () => "Brain");
    }
    const x = input();x.feed.items = changes.items;
    expect(makeBriefing(x, T).groups.map((g) => g.title)).toEqual(["Нови проблеми", "Оправени проблеми"]);
  });

  it("uses the latest typed Notify update, not a report that happens to contain the word done", () => {
    const task = { id: 56, title: "Архив" };
    const view = notifyWork([{ type: "info", title: "done" },
      { ts: iso(0), type: "task_update", task: { ...task, status: "Done" } },
      { ts: iso(-500), type: "task_update", task: { ...task, status: "In Progress" } }]);
    expect(view).toMatchObject({ origin: "notify", partial: true, tasks: [{ id: "56", status: "done", completedAt: iso() }] });
    expect(notifyWork([{ type: "report", body: "done" }])).toBeUndefined();
  });
});

describe("Заседнали задачи: planted", () => {
  it("uses strict 2h/24h thresholds; never treats idle agents, done or queued work as stuck", () => {
    const x = input();
    const tasks = ["in_progress", "waiting", "in_review", "blocked", "done", "ready", "backlog", "cancelled"]
      .flatMap((status, i) => [0, 1].map((extra) => ({ status, id: `${i}-${extra}`, title: "Test", owner: "A", waitingFor: "B",
        lastActivityAt: iso(-((status === "in_progress" ? 2 : 24) * 3600_000 + extra)), completedAt: status === "done" ? iso(-3000) : undefined })));
    x.feed.work = readWork({ ...work, tasks }, T);
    const out = makeBriefing(x, T);
    expect(out.work?.rows.map((r) => r.id).sort()).toEqual(["0-1", "1-1", "2-1", "3-1"]);
    expect(out.work?.rows[0]).toMatchObject({ owner: "A", waitingFor: "B" });
    expect(makeBriefing(x, T + 181000).work).toBeNull();
  });
  it("declines ambiguous, undated and future items without inventing a timestamp", () => {
    const t = { id: "1", title: "Report", status: "in_progress", lastActivityAt: iso(-86400000) };
    const out = readWork({ ...work, tasks: [t, t, { ...t, id: "2", lastActivityAt: undefined }, { ...t, id: "3", lastActivityAt: iso(10) }] }, T);
    expect(out).toMatchObject({ partial: true, tasks: [] });
  });
});

it("retains the incident-time cause for both onset and recovery across restart without hiding another fault", () => {
  const x = input();const c = new Changes();
  const rows = (state: "ok" | "blocked", dt: number) => ["hub", "child"].map((id) => ({ id, state, observedAt: iso(dt),
    blockedBy: state === "blocked" && id === "child" ? "hub" : undefined }));
  c.note(rows("ok", -990), String); c.note(rows("blocked", -850), String);
  const next = new Changes();next.restore(JSON.parse(JSON.stringify(c.memory)));next.note(rows("ok", -250), String);
  x.feed.items = [...next.items, { ...change(-900), nodeId: "child" }];
  expect(makeBriefing(x, T).groups.map((g) => g.rows.map((r) => r.nodeId))).toEqual([["hub", "child"], ["hub"]]);
  x.feed.items = x.feed.items.filter((i) => i.nodeId !== "hub");
  expect(makeBriefing(x, T).groups.map((g) => g.rows.length)).toEqual([2, 1]);
});

it("rejects partial duplicates regardless of the order they arrived in", () => {
  const t = { id: "1", title: "Report", status: "in_progress", lastActivityAt: iso(-86400000) };
  for (const tasks of [[t, { id: t.id }], [{ id: t.id }, t]]) expect(readWork({ ...work, tasks }, T)).toMatchObject({ partial: true, tasks: [] });
});

it("an unreadable or conflicting Notify transition cannot revive a stale repair on a timestamp tie", () => {
  const task = { id: "1", title: "X", status: "in_progress" };
  const event = (body: object, when = -10_800_000) => ({ ts: iso(when), type: "task_update", task: body });
  for (const other of [{ id: "1", status: "done" }, { ...task, status: "blocked" }]) {
    for (const rows of [[event(task),event(other)],[event(other),event(task)]]) {
      expect(notifyWork(rows)?.tasks).toEqual([]);
      expect(notifyWork([...rows, event(task, -50)])?.tasks).toHaveLength(1);
    }
  }
  expect(notifyWork([event(task), event(task)])?.tasks).toHaveLength(1);
});

it("uses the same trimmed, case-insensitive Notify type as the channel before resolving task conflicts", () => {
  const current = { ts: iso(-10_800_000), type: "task_update", task: { id: "1", title: "X", status: "in_progress" } };
  const done = { ...current, type: "  TASK_UPDATE ", task: { ...current.task, status: "done" } };
  for (const rows of [[current, done], [done, current]]) expect(notifyWork(rows)?.tasks).toEqual([]);
  expect(notifyWork([current, { ...done, ts: iso(-3000) }])?.tasks[0]?.status).toBe("done");
});
