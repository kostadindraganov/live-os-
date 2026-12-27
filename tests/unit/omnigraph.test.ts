import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SnapshotKeeper } from "@/server/keepers";
import { readStorage, storageView } from "@/server/storage";
import { GRAPH_POLL, graphDay } from "@/lib/omnigraph";
import { omniSource } from "../omni-source";

const start = Date.parse("2026-12-27T10:00:00Z");
const day = 86_400_000;
let lab: Awaited<ReturnType<typeof omniSource>>;
beforeEach(async () => {
  vi.useFakeTimers({ now: start, toFake: ["Date"] });
  lab = await omniSource(start);
});
afterEach(() => { lab.close(); vi.useRealTimers(); });

function run(dir?: string) {
  let collector = lab.collector(dir);
  const keeper = new SnapshotKeeper();
  const cycle = async (elapsed: number) => {
    vi.setSystemTime(start + elapsed);
    const begin = performance.now();
    await collector.cycle();
    const ms = Math.ceil(performance.now() - begin);
    const snap = JSON.parse(collector.documents!.status);
    keeper.ingest(snap);
    const health = { state: "ok" as const, generatedAt: snap.generatedAt, rejected: 0 };
    const view = storageView(keeper.storage, "omnigraph", "live", health, Date.now());
    const stats = view.graphStats;
    return { view, stats, work: stats?.graphs[0], ms, snap, feed: collector.documents!.feed };
  };
  return { cycle, keeper, restart: () => { collector = lab.collector(dir); } };
}

it("matches the four manifests, keeps the private graph count-only and shows a real test receipt on the next five-minute sample", async () => {
  const dir = mkdtempSync(join(tmpdir(), "graph-test-"));
  const { cycle, keeper } = run(dir);
  const first = await cycle(0);
  expect(first.stats?.graphs.map((g) => [g.id, g.counts?.nodes, g.counts?.edges])).toEqual([
    ["agent-work", 25, 12], ["engineering", 40, 0], ["brain", 281, 94], ["archive", 99, 147],
  ]);
  expect(first.stats?.graphs[2]).toEqual({ id: "brain", counts: { nodes: 281, edges: 94 } });
  expect(first.work?.days).toEqual([{ day: "2026-12-27", nodes: 25, edges: 12 }]);
  expect(first.work?.writes).toMatchObject({ today: 1, week: 2, last: { at: new Date(start - 400_000).toISOString(), by: "sync-worker" } });
  expect(first.work?.types?.[0]).toEqual({ kind: "node", name: "WorkItem", count: 18 });
  expect(lab.calls.filter((c) => c.name === "omnigraph__snapshot")).toHaveLength(4);
  expect(lab.calls.filter((c) => c.name === "omnigraph__commits_list").map((c) => [c.graph, c.limit])).toEqual([
    ["agent-work", 100], ["engineering", 100], ["archive", 100],
  ]);
  expect(lab.calls.every((c) => c.branch === "main")).toBe(true);
  expect(JSON.stringify(first.snap)).not.toMatch(/test-only-commit|HiddenPrivateType|private-path-canary/);
  expect(JSON.stringify(keeper.view()) + first.feed + readFileSync(join(dir, "state.json"), "utf8")).not.toMatch(/WorkItem|sync-worker|depends_on|graphStats|test-only-commit|HiddenPrivateType/);
  lab.data.work.unshift(lab.receipt(4, start + 1000)); lab.data.extra++;
  for (let n = 1; n <= 4; n++) expect((await cycle(n * 60_000)).work?.writes?.today).toBe(1);
  expect(lab.calls).toHaveLength(7);
  const next = await cycle(GRAPH_POLL);
  expect(lab.calls).toHaveLength(14);
  expect(next.work?.writes).toMatchObject({ today: 2, week: 3, last: { at: new Date(start + 1000).toISOString() } });
  expect(next.work?.days).toEqual([{ day: "2026-12-27", nodes: 26, edges: 13 }]);
  expect(Math.max(first.ms, next.ms)).toBeLessThan(2000);
  console.info(`OmniGraph local cycles: cold ${first.ms} ms, write ${next.ms} ms, visible in collector after ${(GRAPH_POLL - 1000) / 1000} simulated s`);
  lab.data.stopped = true;
  const down = await cycle(GRAPH_POLL + 60_000);
  expect(down.view.summary).toMatchObject({ status: "unreadable", count: null });
  expect(down.view.graphStats).toBeNull();
  expect(down.view.groups).toEqual([]);
});

it("marks a capped page as a lower bound, deduplicates it across restart and never joins across a missing range", async () => {
  const dir = mkdtempSync(join(tmpdir(), "graph-pages-"));
  const { cycle, restart } = run(dir);
  const page = (max: number) => Array.from({ length: 100 }, (_, i) => lab.receipt(max - i, start - i * 1000));
  lab.data.more = true; lab.data.work = page(200);
  expect((await cycle(0)).work?.writes).toMatchObject({ today: 100, week: 100, partialToday: true, partialWeek: true });
  restart();
  lab.data.work = page(203);
  expect((await cycle(GRAPH_POLL)).work?.writes?.today).toBe(103);
  expect((await cycle(2 * GRAPH_POLL)).work?.writes?.today).toBe(103);
  lab.data.work = page(303);
  expect((await cycle(3 * GRAPH_POLL)).work?.writes?.today).toBe(203);
  lab.data.work = page(700);
  expect((await cycle(4 * GRAPH_POLL)).work?.writes).toMatchObject({ today: 100, partialWeek: true });
  expect(readFileSync(join(dir, "state.json"), "utf8")).not.toMatch(/opaque-page-canary|test-only-commit/);
});

it("counts calendar days in Sofia, shows only sampled days and handles a missing journal independently", async () => {
  const { cycle, restart } = run(mkdtempSync(join(tmpdir(), "graph-chart-")));
  lab.data.work = [lab.receipt(1, Date.parse("2026-12-26T22:00Z")), lab.receipt(0, Date.parse("2026-12-26T21:59Z"))];
  expect((await cycle(0)).work?.writes).toMatchObject({ today: 1, week: 2 });
  lab.data.extra = 5;
  await cycle(2 * day); restart();
  lab.data.extra = 8; lab.data.journals = false;
  const { work, view } = await cycle(7 * day);
  expect(work?.days?.map((p) => [p.day, p.nodes])).toEqual([0, 2, 7].map((d, i) => [graphDay(start + d * day), [25, 30, 33][i]]));
  expect(work?.writes).toBeUndefined();
  expect(view.summary.status).toBe("partial");
  expect(lab.calls).toHaveLength(18);
  lab.data.invalid = true;
  const partial = await cycle(8 * day);
  expect(partial.stats?.graphs[1]?.counts).toBeUndefined();
  expect(partial.work?.days).toHaveLength(3);
});

it("drops excess private metadata at the site, even on a direct link, and suppresses stale or stopped readings", async () => {
  const { cycle } = run();
  const { snap } = await cycle(0);
  const sample = snap.storage.omnigraph;
  Object.assign(sample.graphStats.graphs[2], { types: [{ name: "PrivateType", kind: "node", count: 2 }],
    days: [{ day: graphDay(start), nodes: 1, edges: 2 }], writes: { today: 4, week: 5 } });
  const health = { state: "ok" as const, generatedAt: snap.generatedAt, rejected: 0 };
  const read = readStorage(snap.storage, start);
  const direct = storageView(read, "omnigraph/graph/brain", "live", health, start);
  expect(direct.graphStats?.graphs).toEqual([{ id: "brain", counts: { nodes: 281, edges: 94 } }]);
  expect(JSON.stringify(direct)).not.toMatch(/PrivateType|writes|days|WorkItem|actor_id/);
  const keeper = new SnapshotKeeper();
  snap.nodes.find((n: { id: string }) => n.id === "omnigraph").state = "stopped";
  keeper.ingest(snap);
  expect(storageView(keeper.storage, "omnigraph", "live", health, start).summary).toMatchObject({ status: "unreadable", count: null });
  sample.graphStats.checkedAt = new Date(start - 361_000).toISOString();
  expect(storageView(readStorage(snap.storage, start), "omnigraph", "live", health, start).graphStats).toBeNull();
});

it("bounds the entire stats batch, not each read, when the upstream stalls", async () => {
  lab.data.hanging = true;
  const { view, ms } = await run().cycle(0);
  expect(ms).toBeLessThan(2000);
  expect(view.summary).toMatchObject({ status: "unreadable", count: null });
  console.info(`OmniGraph stalled batch: ${ms} ms`);
});


it("recognises a second tools page and a JSON object envelope, never a near-match", async () => {
  lab.data.paged = lab.data.wrapped = true;
  const { stats } = await run().cycle(0);
  expect(stats?.graphs.filter((g) => g.counts)).toHaveLength(4);
  expect(lab.calls.every((c) => c.name.startsWith("omnigraph__"))).toBe(true);
  expect(lab.calls).toHaveLength(7);
});

it("separates an absent tool, incomplete catalogue, explicit refusal and missing journal without raw responses", async () => {
  const { cycle } = run();
  lab.data.missing = true;
  const first = await cycle(0);
  expect(first.view.summary.reason).toContain("omnigraph__snapshot");
  expect(first.view.summary.reason).toContain("Открити графове: 4");
  expect(first.view.summary.count).toBeNull();
  expect(lab.calls).toHaveLength(0);
  expect((await cycle(60_000)).view.summary.reason).toEqual(first.view.summary.reason);
  lab.data.paged = lab.data.loop = true;
  const pages = lab.data.pages;
  const loop = await cycle(GRAPH_POLL);
  expect(loop.view.summary.reason).toContain("tools/list");
  expect(lab.data.pages - pages).toBeLessThanOrEqual(5);
  expect(JSON.stringify(loop.snap)).not.toContain("page-only-canary");
  lab.data.missing = lab.data.paged = lab.data.loop = false;
  lab.data.deny = true;
  expect((await cycle(2 * GRAPH_POLL)).view.summary.reason).toContain("отказа");
  lab.data.deny = lab.data.journals = false;
  const partial = await cycle(3 * GRAPH_POLL);
  expect(partial.view.summary).toMatchObject({ status: "partial", count: 4 });
  expect(partial.view.summary.reason).toContain("omnigraph__commits_list");
  lab.data.journals = true;
  expect((await cycle(4 * GRAPH_POLL)).view.summary.reason).toBeNull();
});

it("keeps all four measurements when the first optional journal stalls", async () => {
  lab.data.journalHang = true;
  const { ms, view } = await run().cycle(0);
  expect(ms).toBeLessThan(2000);
  expect(view.summary).toMatchObject({ status: "partial", count: 4 });
  expect(view.summary.reason).toContain("Времето за измерване изтече");
});
