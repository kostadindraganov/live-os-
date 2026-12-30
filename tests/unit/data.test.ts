import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { metricText } from "@/lib/observation";
import { logProblems, visibility } from "@/components/archestra-log";
import type { ActionEvent, NodeView, Sight } from "@/lib/contract";
import { NARROW, WIDE, place } from "@/lib/layout";
import { CORE_IDS, PILLAR_IDS } from "@/lib/pillars";
import { STALE_AFTER_MS, ageText, doubtAbout, sourceProblem, stateOf, summarize, verdict } from "@/lib/state";
import { headline as brief } from "@/lib/state";
import { scrub } from "@/server/scrub";
import { FeedKeeper, SnapshotKeeper } from "@/server/keepers";
import { CACHE_MS, Poller } from "@/server/poller";
import { fetchJson } from "@/server/sources/http";
import { mockFeed, mockSnapshot } from "@/server/sources/mock";
import { FeedItem } from "@/lib/contract";

/** Assembled here so the secret scan has nothing key-shaped to find. */
const slipped = `CANARY-4-${"x".repeat(8)}`;
const T0 = Date.parse("2026-12-25T10:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();
const node = (id: string, extra: object = {}) => ({ id, label: id, kind: "agent", state: "ok", observedAt: iso(T0), ...extra });
const snap = (minute: number, nodes: unknown[], links: unknown[] = []) => ({ version: 1, generatedAt: iso(T0 + minute * 60_000), nodes, links });
const put = (k: SnapshotKeeper | FeedKeeper, doc: { generatedAt: string }) => k.ingest(doc, Date.parse(doc.generatedAt));
const get = (k: SnapshotKeeper, id: string) => k.view().nodes.find((n) => n.id === id);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("snapshot keeper", () => {
  it("shows every pillar as not connected before any report", () => {
    const { nodes } = new SnapshotKeeper().view();
    expect(nodes.map((n) => n.id)).toEqual([...PILLAR_IDS]);
    expect(nodes.every((n) => stateOf(n, T0) === "not_connected")).toBe(true);
    expect(verdict(nodes, T0, null)).toBe("Още няма свързани системи");
  });

  it("protects every CORE on stopped, fault and removal; only the two switched-off operators are grey", () => {
    expect([...CORE_IDS].sort()).toEqual(PILLAR_IDS.filter((id) => id !== "trueforge" && id !== "vault").sort());
    const k = new SnapshotKeeper();
    for (const [m, state] of ["stopped", "blocked", "removed"].entries()) {
      const now = T0 + m * 60_000;
      const doc = state === "removed" ? { ...snap(m, []), removed: CORE_IDS } : snap(m,
        CORE_IDS.map((id) => node(id, { observedAt: iso(now), state, active: state === "stopped", parentId: "archestra", garageId: id })));
      put(k, doc);
      for (const id of CORE_IDS) {
        const n = get(k, id)!;
        expect(n.parentId).toBeNull();
        expect(n.garageId).toBeUndefined();
        expect(n.active).toBe(false);
        expect(stateOf(n, now)).toBe(state === "stopped" && ["nod", "openmausbot"].includes(id) ? "stopped" : "blocked");
      }
    }
  });

  it("rejects garage placement for a standalone service, a child app and a coding worker", () => {
    const k = new SnapshotKeeper();
    const stopped = { state: "stopped", power: "stopped" };
    put(k, snap(0, [node("app", { kind: "service", parentId: "coolify", garageId: "app", ...stopped }),
      node("loose", { kind: "client", garageId: "loose", ...stopped }), node("worker", { factory: "codeden", garageId: "worker", ...stopped })],
    [{ from: "archestra", to: "worker" }]));
    expect(k.view().nodes.some((n) => n.garageId)).toBe(false);
  });

  it("adds a newly installed MCP server without any code change", () => {
    const k = new SnapshotKeeper();
    put(k, snap(0, [node("archestra")]));
    put(k, snap(1, [node("archestra"), node("mcp/new", { parentId: "archestra", kind: "mcp" })]));
    expect(get(k, "mcp/new")).toMatchObject({ parentId: "archestra", kind: "mcp" });
  });

  it("keeps a missing node for two rounds and removes it on the third", () => {
    const k = new SnapshotKeeper();
    put(k, snap(0, [node("a", { parentId: "archestra" })]));
    put(k, snap(1, []));
    put(k, snap(2, []));
    expect(get(k, "a")).toBeDefined();
    put(k, snap(3, []));
    expect(get(k, "a")).toBeUndefined();
  });

  it("does not count the same or an older snapshot twice", () => {
    const k = new SnapshotKeeper();
    put(k, snap(5, [node("a")]));
    for (const minute of [5, 4, 3, 2]) put(k, snap(minute, []));
    expect(get(k, "a")).toBeDefined();
  });

  it("never removes a pillar: it ages into unknown", () => {
    const k = new SnapshotKeeper();
    put(k, snap(0, [node("brain")]));
    for (let m = 1; m < 9; m++) put(k, snap(m, []));
    expect(stateOf(get(k, "brain")!, T0 + STALE_AFTER_MS + 1)).toBe("unknown");
  });

  it("drops one bad row, keeps the rest, and refuses a bad envelope", () => {
    const k = new SnapshotKeeper();
    put(k, snap(0, [node("a"), { id: "b" }, node("a"), node("c", { kind: "brand-new-kind" })]));
    expect(k.rejected).toBe(2);
    expect(get(k, "c")?.kind).toBe("other");
    expect(() => k.ingest({ version: 2 })).toThrow();
    expect(get(k, "a")).toBeDefined();
  });

  it("lifts orphans and loops to the top level instead of hiding them", () => {
    const k = new SnapshotKeeper();
    put(k, snap(0, [node("orphan", { parentId: "gone" }), node("x", { parentId: "y" }), node("y", { parentId: "x" }), node("me", { parentId: "me" })]));
    for (const id of ["orphan", "x", "y", "me"]) expect(get(k, id)?.parentId).toBeNull();
  });

  it("lets only listed fields through and shows the vault as health only", () => {
    const k = new SnapshotKeeper();
    put(k, snap(0, [
      node("vault", { scope: "org", toolsCount: 9, blockedReason: "x" }),
      node("vault/item", { parentId: "vault", label: "CANARY-1" }),
      node("vault/item/deep", { parentId: "vault/item", label: "CANARY-2" }),
      node("a", { apiKey: "CANARY-3", about: `token=${slipped}` }),
    ], [{ from: "a", to: "vault/item" }]));
    expect(JSON.stringify(k.view())).not.toContain("CANARY");
    expect(k.view().links).toEqual([]);
    expect(get(k, "vault")).not.toHaveProperty("toolsCount");
  });
});

describe("state", () => {
  const view = (extra: Partial<NodeView>): NodeView => ({
    id: "n", parentId: null, kind: "system", label: "N", state: "ok", observedAt: iso(T0), active: false, issues: 0, ...extra,
  });

  it("separates a 51s unknown, a stale read, a stopped worker and one critical fault", () => {
    const recent = view({ id: "a", power: "unknown", observedAt: iso(T0 - 51_000) });
    const stale = view({ id: "b", observedAt: iso(T0 - 181_000) });
    const off = view({ id: "c", state: "stopped" });
    const rows = [recent, stale, off, view({ state: "blocked" })];
    expect(summarize(rows, T0)).toMatchObject({ unconfirmed: [recent], stale: [stale], stopped: [off], blocked: [{ id: "n" }] });
    expect(brief(rows, T0, null)).toMatchObject({ count: 1, text: "проблем" });
    expect(brief([off], T0, null).tone).toBe("doubt");
    expect(verdict([off], T0, null)).not.toContain("Всичко");
    expect(brief([view({ issues: 1 })], T0, null).tone).toBe("warning");
  });

  it("turns old data into unknown, even if the last report said blocked", () => {
    expect(stateOf(view({}), T0 + STALE_AFTER_MS)).toBe("ok");
    expect(stateOf(view({ state: "blocked" }), T0 + STALE_AFTER_MS + 1)).toBe("unknown");
    expect(stateOf(view({ observedAt: iso(T0 + 600_000) }), T0)).toBe("unknown");
  });

  it("never claims that all is well without fresh data", () => {
    expect(verdict([view({})], T0, null)).toBe("Всичко работи");
    expect(verdict([view({}), view({ observedAt: null })], T0, null)).toBe("Всичко свързано работи");
    expect(verdict([view({})], T0 + STALE_AFTER_MS + 1, null)).toBe("За 1 нещо няма свежи данни");
    expect(verdict([view({ state: "blocked" }), view({ state: "blocked" })], T0, null)).toBe("2 проблема");
  });

  it("groups repeated generic errors by caller and action without collapsing a wrapper into a different call", () => {
    const error: ActionEvent = { id: "call/new", from: "actions", result: "failed", at: iso(T0), who: "DevOps", nodeId: "agent/a",
      what: "Ползва read от Tools", why: "Инструментът върна грешка. Подробностите са в Archestra." };
    const wrapper = { ...error, id: "call/outer", what: "Ползва run_tool от archestra" };
    const other = { ...error, id: "call/other", nodeId: "agent/b" };
    const events = [error, wrapper, other, { ...error, id: "call/earlier", at: iso(T0 - 1500), what: " Ползва  read от Tools " }];
    expect(logProblems(events, T0).recent).toEqual([{ ...error, occurrences: 2, firstAt: iso(T0 - 1500) }, wrapper, other]);
    expect(events).toHaveLength(4);
  });

  it("splits Observability problems at exactly 24 hours and sorts each window newest first", () => {
    const day = 86_400_000;
    const event = (result: ActionEvent["result"], age = 0): ActionEvent => ({ id: result, result, from: "guardrails", what: "Проверка", at: iso(T0 - age) });
    const fresh = event("blocked"), older = event("failed", day), last = event("suspicious", day - 1);
    const events = [fresh, older, event("allowed"), last, event("unclear", day)];
    expect(logProblems(events, T0)).toEqual({ recent: [fresh, last], old: [older] });
    expect(logProblems(events, T0 + day)).toEqual({ recent: [], old: [fresh, last, older] });
  });

  it("does not count a future or unreadable time as either a current or an old problem", () => {
    const event: ActionEvent = { id: "call/1", from: "actions", what: "Проверка", result: "failed", at: iso(T0 + 1) };
    expect(logProblems([event, { ...event, id: "call/2", at: "invalid" }], T0)).toEqual({ recent: [], old: [] });
  });

  it("counts one attempt per wrapper/inner pair and groups retries only within the same 24-hour bucket", () => {
    const call = (id: string, age: number, tool: string): ActionEvent => ({
      id, at: iso(T0 - age), from: "actions", who: "Admin", result: "failed", what: `Ползва ${tool}`, why: "Не е намерено",
    });
    const wrapper = call("call/1", 10, "run_tool от archestra");
    const inner = call("call/2", 300, "get_task_by_ticket_id от Kaneo");
    const earlier = call("call/3", 60_100, "get_task_by_ticket_id от Kaneo");
    const old = call("call/4", 86_400_000, "get_task_by_ticket_id от Kaneo");
    const events = [wrapper, inner, earlier, old];
    expect(logProblems(events, T0)).toEqual({ recent: [{ ...inner, occurrences: 2, firstAt: earlier.at }], old: [old] });
    expect(logProblems([inner, wrapper], T0).recent).toEqual([inner]);
    expect(events).toHaveLength(4);
    expect(inner).not.toHaveProperty("occurrences");
  });

  it("groups an exact generic error for one named operation but preserves every original and the latest action id", () => {
    const call: ActionEvent = { id: "a", from: "actions", result: "failed", at: iso(T0), who: "Ops", nodeId: "ops-scripts",
      what: "Ползва инструмент от Register", why: "Инструментът върна грешка. Подробностите са в Archestra." };
    const events = [call, { ...call, at: iso(T0 - 60_000), id: "b" }, { ...call, id: "c", who: "Other" }];
    expect(logProblems(events, T0).recent).toEqual([{ ...call, occurrences: 2, firstAt: events[1]!.at }, events[2]]);
    expect(events.map(e => e.id)).toEqual(["a", "b", "c"]);
  });

  it("groups identical unnamed Guardrails checks, not different reasons, actors or time windows", () => {
    const last: ActionEvent = { id: "consult/last", from: "guardrails", result: "suspicious", at: iso(T0),
      what: "Проверка от Guardrails", why: "Проверката не завърши (non_success)." };
    const first = { ...last, id: "consult/first", at: iso(T0 - 20_000) };
    const actor = { ...last, id: "consult/actor", nodeId: "agent/a", at: iso(T0 - 3000) };
    const reason = { ...last, id: "consult/reason", why: "Времето за проверката изтече.", at: iso(T0 - 4000) };
    const old = { ...last, id: "consult/old", at: iso(T0 - 86_400_000) };
    expect(logProblems([first, actor, old, reason, last], T0)).toEqual({
      recent: [{ ...last, occurrences: 2, firstAt: first.at }, actor, reason], old: [old],
    });
  });

  it("keeps unrelated or ambiguous failures and guardrails reports separate", () => {
    const base: ActionEvent = { id: "a", from: "actions", result: "failed", at: iso(T0), who: "Admin", what: "Ползва run_tool от Archestra", why: "Грешни параметри" };
    const inner = { ...base, id: "b", what: "Ползва get_task от Kaneo" };
    const separate = [
      { ...inner, who: "Other" }, { ...inner, why: "Не е намерено" }, { ...inner, at: iso(T0 - 1000) },
      { ...inner, from: "guardrails" as const }, { ...inner, result: "blocked" as const },
    ];
    for (const other of separate) expect(logProblems([base, other], T0).recent).toHaveLength(2);
    expect(logProblems([base, inner, { ...inner, id: "c", what: "Ползва search от Web" }], T0).recent).toHaveLength(3);
    for (const uncertain of [{ who: undefined }, { why: undefined }, { why: "Инструментът върна грешка. Подробностите са в Archestra." }]) {
      expect(logProblems([{ ...base, ...uncertain }, { ...inner, ...uncertain }], T0).recent).toHaveLength(2);
    }
  });

  it("never promotes observed agents to full access and expires stale coverage", () => {
    const log: Sight = { id: "guardrails", state: "ok", readAt: iso(T0), scope: "unknown" };
    const seen: Sight = { ...log, facts: [{ label: "Различни агенти", value: "3" }] };
    expect(visibility(log, T0)).toBe("unknown");
    expect(visibility(seen, T0)).toBe("others");
    expect(visibility({ ...seen, scope: "own" }, T0)).toBe("own");
    expect(visibility({ ...seen, state: "denied" }, T0)).toBe("denied");
    const proven: Sight = { ...seen, scope: "admin" };
    expect(visibility(proven, T0)).toBe("ok");
    expect(visibility(proven, T0, false)).toBe("unknown");
    expect(visibility({ ...proven, readAt: undefined }, T0)).toBe("unknown");
    for (const sight of [seen, proven]) expect(visibility(sight, T0 + STALE_AFTER_MS + 1)).toBe("unknown");
  });

  it("writes ages in Bulgarian", () => {
    const ago = (s: number) => ageText(iso(T0 - s * 1000), T0);
    expect([ago(3), ago(42), ago(14 * 60), ago(3600), ago(7200), ago(3 * 86400)])
      .toEqual(["току-що", "преди 42 сек", "преди 14 мин", "преди 1 час", "преди 2 часа", "преди 3 дни"]);
  });
});

describe("layout", () => {
  it("places the same systems the same way in whatever order the source lists them", () => {
    for (const plan of [WIDE, NARROW]) {
      const ids = [...PILLAR_IDS, ...Array.from({ length: 6 }, (_, i) => `new-${i}`)];
      const spots = (list: string[]) => Object.fromEntries(place(plan, list).spots);
      expect(spots([...ids].reverse())).toEqual(spots(ids));
    }
  });

  it("keeps the vault off and reserves the shared coder icon on both layouts without using a spare spot", () => {
    for (const plan of [WIDE, NARROW]) {
      const fresh = Array.from({ length: 13 }, (_, i) => `new-${i + 1}`);
      const { spots } = place(plan, [...PILLAR_IDS, "factory/codeden", "factory/marshal", "factory/unassigned", ...fresh]);
      expect(spots.has("vault")).toBe(false);
      expect(spots.has("factory/unassigned")).toBe(true);
      expect(spots.has("factory/codeden") && spots.has("factory/marshal")).toBe(true);
      expect([...PILLAR_IDS.filter((id) => id !== "vault"), ...fresh.slice(0, 12)].every((id) => spots.has(id))).toBe(true);
      expect(spots.has("new-13")).toBe(true); // checked never means quietly dropped from the map
      const buildings = ["factory/codeden", "factory/unassigned", "factory/marshal"].map((id) => spots.get(id)!);
      expect(buildings[0]!.x).toBeLessThan(buildings[1]!.x);
      expect(buildings[1]!.x).toBeLessThan(buildings[2]!.x);
      expect(new Set(buildings.map((p) => p.y))).toHaveLength(1);
      const parked = place(plan, [...PILLAR_IDS, "factory/codeden", "factory/unassigned", ...fresh]);
      for (const id of ["factory/codeden", "factory/unassigned"]) expect(parked.spots.get(id)).toEqual(spots.get(id));
      expect([plan.garage, ...plan.extra, ...Object.values(plan.spots)].filter((s) => s.x === plan.garage.x && s.y === plan.garage.y)).toHaveLength(1);
      const ops = plan.spots["ops-scripts"]!, hub = plan.spots.archestra!, router = plan.spots.ninerouter!;
      expect(ops.x).toBeGreaterThan(hub.x);
      expect(Math.abs(ops.x - router.x)).toBeLessThanOrEqual(17);
      expect(Math.abs(ops.y - router.y)).toBeLessThanOrEqual(1);
      expect(new Set([...spots.values()].map((s) => `${s.x}/${s.y}`)).size).toBe(spots.size);
    }
  });
});

describe("scrub", () => {
  it("hides secrets that slip into text", () => {
    // Built at run time so the repository never contains anything key-shaped.
    const body = "Z9".repeat(14);
    const leaks = [`Bearer ${body}`, `ghp_${body}`, `sk-${body}`, `password: ${body}`, `postgres://user:${body}@db/x`, `eyJ${body}.${body}.${body}`];
    for (const leak of leaks) expect(scrub(`Грешка: ${leak} край`)).not.toContain(body);
    expect(scrub("Скриптът спря с код 21")).toBe("Скриптът спря с код 21");
  });
});

describe("sample data", () => {
  it("matches the contract", () => {
    const k = new SnapshotKeeper();
    put(k, mockSnapshot(T0));
    expect(k.rejected).toBe(0);
    for (const item of mockFeed(T0).items) expect(FeedItem.safeParse(item).success).toBe(true);
  });
});

describe("http source", () => {
  it("sends the key, refuses redirects and never writes", async () => {
    const fetchMock = vi.fn(async () => new Response('{"a":1}'));
    vi.stubGlobal("fetch", fetchMock);
    expect(await fetchJson("https://a.test/x", "read-key")).toEqual({ a: 1 });
    const init = (fetchMock.mock.calls as unknown as [string, RequestInit][])[0]![1];
    expect(init).toMatchObject({ redirect: "error", headers: { Authorization: "Bearer read-key" } });
    expect(init.method).toBeUndefined();
  });

  it("fails on an error answer and on an oversized one", async () => {
    vi.stubGlobal("fetch", async () => new Response("no", { status: 500 }));
    await expect(fetchJson("https://a.test", "k")).rejects.toThrow("500");
    vi.stubGlobal("fetch", async () => new Response(new Uint8Array(5 * 1024 * 1024)));
    await expect(fetchJson("https://a.test", "k")).rejects.toThrow("too large");
  });
});

describe("review: an unreadable row is not a removal", () => {
  it("keeps a stopped part through three unreadable reports, and lets it age", () => {
    const k = new SnapshotKeeper();
    const child = node("child", { parentId: "archestra", state: "blocked" });
    put(k, snap(0, [node("archestra"), child]));
    for (const m of [0.5, 1, 1.5]) put(k, snap(m, [node("archestra", { observedAt: iso(T0 + m * 60_000) }), { ...child, toolsCount: null }]));
    const now = T0 + 90_000;
    expect(get(k, "child")?.observedAt).toBe(iso(T0));
    expect(verdict(k.view().nodes, now, doubtAbout({ state: "ok", generatedAt: k.generatedAt, rejected: k.rejected }, now, true))).toBe("1 проблем");
    expect(stateOf(get(k, "child")!, T0 + STALE_AFTER_MS + 1)).toBe("unknown");
  });

  it("removes nothing while the list has a row without a usable id", () => {
    const k = new SnapshotKeeper();
    put(k, snap(0, [node("archestra"), node("a")]));
    for (let m = 1; m < 6; m++) put(k, snap(m, [node("archestra"), { label: "?" }]));
    expect(get(k, "a")).toBeDefined();
  });

  it("does not claim that all is well while rows are unreadable", () => {
    const k = new SnapshotKeeper();
    put(k, snap(0, [node("archestra"), { id: "new", state: "blocked" }]));
    expect(verdict(k.view().nodes, T0, doubtAbout({ state: "ok", generatedAt: k.generatedAt, rejected: k.rejected }, T0, true))).toBe("Част от данните не се четат");
  });
});

describe("review: times from the future", () => {
  it("never turns a bad time into a recovery just by waiting", () => {
    const k = new SnapshotKeeper();
    put(k, snap(0, [node("archestra"), node("a", { state: "blocked" })]));
    put(k, snap(1, [node("archestra"), node("a", { observedAt: iso(T0 + 11 * 60_000) })]));
    const seen = Array.from({ length: 30 }, (_, m) => stateOf(get(k, "a")!, T0 + (m + 1) * 60_000));
    expect(seen.slice(0, 3)).toEqual(["blocked", "blocked", "blocked"]);
    expect(new Set(seen.slice(3))).toEqual(new Set(["unknown"]));
  });

  it("refuses a future document and still accepts the corrected one", () => {
    const k = new SnapshotKeeper();
    k.ingest(snap(0, [node("a")]), T0);
    expect(() => k.ingest(snap(600, [node("a", { state: "blocked" })]), T0 + 30_000)).toThrow("future");
    expect(get(k, "a")?.state).toBe("ok");
    k.ingest(snap(1, [node("a", { state: "blocked" })]), T0 + 60_000);
    expect(get(k, "a")?.state).toBe("blocked");
  });

  it("does not let a slightly fast clock keep data fresh for longer", () => {
    const k = new SnapshotKeeper();
    k.ingest(snap(1, [node("a", { observedAt: iso(T0 + 60_000) })]), T0);
    expect(get(k, "a")?.observedAt).toBe(iso(T0));
    expect(k.generatedAt).toBe(iso(T0));
  });
});

describe("review: ids survive redaction", () => {
  const body = "Z9".repeat(14);
  for (const [name, one, two] of [
    ["plain names", "archestra-agent-summarizer", "archestra-agent-translator"],
    ["key-shaped ids", `ghp_${body}A`, `ghp_${body}B`],
  ] as const) {
    it(`keeps two ${name} apart, with their links, children and messages`, () => {
      const k = new SnapshotKeeper();
      put(k, snap(0, [node(one, { label: "Едно" }), node(two, { label: "Две" }), node("child", { parentId: one })],
        [{ from: one, to: "brain" }, { from: two, to: "brain" }]));
      const { nodes, links } = k.view();
      const idOf = (label: string) => nodes.find((n) => n.label === label)!.id;
      expect(new Set(nodes.map((n) => n.id)).size).toBe(nodes.length);
      expect(links.map((l) => l.from)).toEqual([idOf("Едно"), idOf("Две")]);
      expect(get(k, "child")?.parentId).toBe(idOf("Едно"));

      const f = new FeedKeeper();
      put(f, messages(0, [message("m", { nodeId: two })]));
      expect(f.items[0]?.nodeId).toBe(idOf("Две"));
      expect(JSON.stringify([nodes, links, f.items])).not.toContain(body);
    });
  }
});

const message = (id: string, extra: object = {}) => ({ id, channel: "alerts", level: "blocked", title: id, source: "x", occurredAt: iso(T0), ...extra });
const messages = (minute: number, items: unknown[]) => ({ version: 1, generatedAt: iso(T0 + minute * 60_000), items });

describe("review: feed generations", () => {
  const start = () => {
    const f = new FeedKeeper();
    put(f, messages(0, [message("alarm")]));
    return f;
  };

  it("ignores an older empty list, accepts a newer one", () => {
    const f = start();
    f.ingest(messages(-1, []), T0 + 30_000);
    expect(f.items).toHaveLength(1);
    expect(f.generatedAt).toBe(iso(T0));
    put(f, messages(1, []));
    expect(f.items).toEqual([]);
  });

  it("keeps the alarm when every row, or its own row, is unreadable", () => {
    const f = start();
    expect(() => put(f, messages(1, [{ id: "alarm" }, {}]))).toThrow("readable");
    expect(f.items).toHaveLength(1);
    put(f, messages(2, [message("other"), message("alarm", { title: null })]));
    expect(f.items.map((i) => i.id).sort()).toEqual(["alarm", "other"]);
    expect(f.rejected).toBe(1);
  });

  it("refuses a list from the future", () => {
    const f = start();
    expect(() => f.ingest(messages(60, []), T0)).toThrow("future");
    put(f, messages(1, [message("next")]));
    expect(f.items[0]?.id).toBe("next");
  });
});

describe("review: source health", () => {
  it("does not call the data newer because the same document was fetched again", async () => {
    vi.useFakeTimers({ now: T0 });
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    let answer: unknown = snap(0, [node("archestra"), { id: "bad" }]);
    const load = vi.fn(async () => answer);
    const poller = new Poller("test", load, new SnapshotKeeper());
    const poll = async (ms = CACHE_MS) => {
      vi.setSystemTime(Date.now() + ms);
      await poller.refresh();
      return poller.health;
    };
    const first = await poll(0);
    expect(first).toEqual({ state: "ok", generatedAt: iso(T0), rejected: 1 });
    expect(await poll()).toEqual(first);
    expect(load).toHaveBeenCalledTimes(2);

    answer = snap(1, [{ id: "bad" }]);
    expect(await poll(60_000)).toEqual({ ...first, state: "invalid" });
    answer = snap(2, [node("archestra")]);
    expect(await poll(60_000)).toEqual({ state: "ok", generatedAt: iso(T0 + 120_000), rejected: 0 });
  });

  it("names each problem, including a source that repeats itself", () => {
    const at = (state: "ok" | "failing" | "invalid", now: number) => sourceProblem({ state, generatedAt: iso(T0), rejected: 0 }, now);
    expect(at("ok", T0)).toBeNull();
    expect(at("ok", T0 + STALE_AFTER_MS + 1)).toContain("не праща нови данни");
    expect(at("failing", T0)).toContain("не отговаря");
    expect(at("invalid", T0)).toContain("не се четат");
  });
});

describe("review: the documented examples", () => {
  const blocks = [...readFileSync("docs/DATA-CONTRACT.md", "utf8").matchAll(/```json\n([\s\S]*?)```/g)].map((m) => JSON.parse(m[1]!));
  const now = Date.parse("2026-12-25T10:00:00Z");

  it("are accepted word for word", () => {
    const [snapshot, vault, log, feed] = blocks;
    const k = new SnapshotKeeper();
    k.ingest(snapshot, now);
    expect(k.rejected).toBe(0);
    k.ingest({ version: 1, generatedAt: iso(now + 1000), nodes: [vault] }, now + 1000);
    expect(k.rejected).toBe(0);
    expect(stateOf(get(k, "vault")!, now)).toBe("ok");
    expect(get(k, "vault")?.label).toBe("Сейф");
    k.ingest(log, now + 30_000);
    expect(k.rejected).toBe(0);
    expect(k.activity).toMatchObject({ rejected: 0, sights: [{ state: "own" }, { state: "ok" }, { state: "denied" }], events: [{ result: "blocked" }] });
    const f = new FeedKeeper();
    f.ingest(feed, now);
    expect([f.items.length, f.rejected]).toEqual([1, 0]);
  });

  it("a broken log never costs the map or makes it doubtful, and hides keys like every other text", () => {
    const k = new SnapshotKeeper();
    const base = blocks[2];
    put(k, { ...base, sights: "none", events: 5 });
    expect([k.rejected, k.activity.sights, get(k, "archestra")?.state]).toEqual([0, null, "ok"]);
    put(k, { ...base, generatedAt: iso(now + 60_000), events: [{ ...base.events[0], why: `token=${"x".repeat(20)}`, answer: "LEAK" }, { id: "bad" }] });
    expect([k.rejected, k.activity.rejected, k.activity.events[0]?.why]).toEqual([0, 1, "token=[скрито]"]);
    expect(JSON.stringify(k.activity)).not.toContain("LEAK");
  });

  it("the header says fine only without any doubt", () => {
    const at = (state: "ok" | "blocked", observedAt: string | null = iso(T0)) => ({ ...get(k, "archestra")!, state, observedAt });
    const k = new SnapshotKeeper();
    put(k, snap(0, [node("archestra")]));
    expect(brief([at("ok")], T0, null)).toMatchObject({ tone: "fine", text: "Наред" });
    expect(brief([at("ok")], T0, "x")).toMatchObject({ tone: "doubt", text: "Неясно" });
    expect(brief([at("ok", null)], T0, null)).toMatchObject({ tone: "doubt", text: "Неясно" });
    expect(brief([at("ok")], T0 + STALE_AFTER_MS + 1, null)).toMatchObject({ tone: "doubt", count: 1, text: "без данни" });
    expect(brief([at("blocked")], T0, "x")).toMatchObject({ tone: "problem", count: 1, text: "проблем" });
    expect(brief([at("blocked"), at("blocked")], T0, null)).toMatchObject({ count: 2, text: "проблема" });
  });

  it("still need a label for unknown systems", () => {
    const k = new SnapshotKeeper();
    put(k, snap(0, [node("archestra"), { id: "someone", state: "ok", observedAt: iso(T0) }]));
    expect(k.rejected).toBe(1);
  });
});

/** Drives the real poller and keeper on a fake clock, the way the server does. */
function harness(keeper: SnapshotKeeper | FeedKeeper) {
  vi.useFakeTimers({ now: T0 });
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  let answer: () => unknown = () => null;
  const poller = new Poller("test", async () => answer(), keeper);
  return {
    async pollAt(ms: number, next?: unknown) {
      if (next instanceof Error) answer = () => { throw next; };
      else if (next !== undefined) answer = () => next;
      vi.setSystemTime(T0 + ms);
      await poller.refresh();
      return poller.health;
    },
  };
}
const headline = (k: SnapshotKeeper, health: Parameters<typeof doubtAbout>[0]) =>
  verdict(k.view().nodes, Date.now(), doubtAbout(health, Date.now(), true));

describe("second review: no all-clear on unreadable data", () => {
  it("clean, then everything unreadable, then valid again", async () => {
    const k = new SnapshotKeeper();
    const { pollAt } = harness(k);
    const well = (m: number) => snap(m, [node("archestra", { observedAt: iso(T0 + m * 60_000) })]);
    expect(headline(k, await pollAt(0, well(0)))).toBe("Всичко свързано работи");
    expect(headline(k, await pollAt(30_000, snap(0.5, [{ id: "archestra", state: "ok" }, { id: "x" }])))).toBe("Данните от източника не се четат");
    expect(stateOf(get(k, "archestra")!, Date.now())).toBe("ok"); // the cached data stays
    expect(headline(k, await pollAt(60_000, well(1)))).toBe("Всичко свързано работи");
  });

  it("gives no all-clear while the source is silent, repeats itself or is out of reach", () => {
    const now = T0 + STALE_AFTER_MS + 1;
    const fresh: NodeView = { id: "n", parentId: null, kind: "system", label: "N", state: "ok", observedAt: iso(now), active: false, issues: 0 };
    const says = (state: "ok" | "failing", generated: number, online = true) =>
      verdict([fresh], now, doubtAbout({ state, generatedAt: iso(generated), rejected: 0 }, now, online));
    expect(says("ok", now)).toBe("Всичко работи");
    expect(says("failing", now)).toBe("Източникът не отговаря");
    expect(says("ok", T0)).toBe("Източникът не праща нови данни");
    expect(says("ok", now, false)).toBe("Няма връзка с Live OS");
    // A known stop still comes first.
    expect(verdict([{ ...fresh, state: "blocked" }], now, "x")).toBe("1 проблем");
  });
});

describe("second review: a replay does not heal an unreadable source", () => {
  it("empty feed at T, unreadable at T+30, the original again at T+60", async () => {
    const { pollAt } = harness(new FeedKeeper());
    const original = messages(0, []);
    expect((await pollAt(0, original)).state).toBe("ok");
    expect((await pollAt(30_000, messages(0.5, [{ id: "alarm" }]))).state).toBe("invalid");
    expect((await pollAt(60_000, original)).state).toBe("invalid");
    // Not even with an outage in between.
    expect((await pollAt(90_000, new Error("down"))).state).toBe("failing");
    expect((await pollAt(120_000, original)).state).toBe("invalid");
    expect(await pollAt(150_000, messages(2.5, []))).toEqual({ state: "ok", generatedAt: iso(T0 + 150_000), rejected: 0 });
  });

  it("an ordinary outage does end with the same document", async () => {
    const { pollAt } = harness(new FeedKeeper());
    await pollAt(0, messages(0, []));
    expect((await pollAt(30_000, new Error("down"))).state).toBe("failing");
    expect((await pollAt(60_000, messages(0, []))).state).toBe("ok");
  });
});

describe("second review: a refused time stays refused", () => {
  const TEN = 10 * 60_000;
  const start = async () => {
    const k = new SnapshotKeeper();
    const h = harness(k);
    await h.pollAt(-30_000, snap(-0.5, [node("a", { state: "blocked", observedAt: iso(T0 - 30_000) })]));
    const watch = async (polls: number, doc: (i: number) => unknown) => {
      const seen: string[] = [];
      for (let i = 0; i < polls; i++) {
        await h.pollAt(i * 30_000, doc(i));
        seen.push(stateOf(get(k, "a")!, Date.now()));
      }
      return seen;
    };
    return { k, h, watch };
  };
  const ahead = node("a", { observedAt: iso(T0 + TEN) });

  it("the identical document, 25 polls at 30 s", async () => {
    const { k, h, watch } = await start();
    const doc = snap(0, [ahead]);
    const seen = await watch(25, () => doc);
    expect(seen).not.toContain("ok");
    expect(seen.at(-1)).toBe("unknown");
    const at = 25 * 30_000;
    await h.pollAt(at, snap(12.5, [node("a", { observedAt: iso(T0 + at) })]));
    expect(stateOf(get(k, "a")!, Date.now())).toBe("ok");
  });

  it("the same observation inside ever newer documents", async () => {
    const { watch } = await start();
    const seen = await watch(40, (i) => snap(i / 2, [ahead, node("other", { observedAt: iso(T0 + i * 30_000) })]));
    expect(seen).not.toContain("ok");
  });

  it("a whole document from the future, repeated until its time comes", async () => {
    const { watch } = await start();
    const doc = snap(10, [ahead]);
    expect(await watch(40, () => doc)).not.toContain("ok");
  });

  it("after a restart too: an observation cannot be later than its own document", () => {
    const k = new SnapshotKeeper();
    expect(() => k.ingest(snap(0, [ahead]), T0 + 9 * 60_000)).toThrow("readable");
    k.ingest(snap(0.5, [node("a", { observedAt: iso(T0 + 60_000) })]), T0 + 9 * 60_000);
    expect(get(k, "a")?.observedAt).toBe(iso(T0 + 30_000));
  });
});

describe("second review: redaction covers what it covered before", () => {
  const lower = "abcdefgh".repeat(3);
  const prefixes = ["sk-", "pk-", "rk-", "ghp_", "gho_", "ghu_", "ghs_", "ghr_", "github_pat_", "glpat-", "xoxa-", "xoxb-", "xoxp-", "xoxr-", "xoxs-", "hf_", "re_", "archestra_", "archestra-"];

  it("hides letters-only values for every provider, in every text field", () => {
    for (const prefix of prefixes) {
      const text = `Грешка: ${prefix}${lower} край`;
      const k = new SnapshotKeeper();
      put(k, snap(0, [node("a", { label: text, about: text, blockedReason: text, scope: text })]));
      const f = new FeedKeeper();
      put(f, messages(0, [message("m", { title: text, body: text, source: text })]));
      expect([k.rejected, f.rejected], prefix).toEqual([0, 0]);
      expect(JSON.stringify([k.view(), f.items]), prefix).not.toContain(lower);
      expect(get(k, "a")?.label, prefix).toBe("Грешка: [скрито] край");
    }
  });

  it("and still tells two such ids apart", () => {
    const k = new SnapshotKeeper();
    put(k, snap(0, prefixes.map((p) => node(p + lower, { label: "Част" })), prefixes.map((p) => ({ from: p + lower, to: "brain" }))));
    const { nodes, links } = k.view();
    expect(new Set(nodes.map((n) => n.id)).size).toBe(PILLAR_IDS.length + prefixes.length);
    expect(links).toHaveLength(prefixes.length);
    expect(JSON.stringify([nodes, links])).not.toContain(lower);
  });
});

describe("known systems", () => {
  it("Baalda and the database are always there, under their own names", () => {
    const k = new SnapshotKeeper();
    expect([get(k, "corpus")?.label, get(k, "baalda")?.label]).toEqual(["База DuckDB / Corpus", "Baalda"]);
    expect(get(k, "baalda")?.observedAt).toBeNull();
    k.ingest({ version: 1, generatedAt: iso(T0), nodes: ["corpus", "baalda"].map((id) => ({ id, state: "ok", observedAt: iso(T0) })) }, T0);
    expect(k.rejected).toBe(0);
    expect([get(k, "corpus")?.label, get(k, "baalda")?.label]).toEqual(["База DuckDB / Corpus", "Baalda"]);
    expect(stateOf(get(k, "baalda")!, T0)).toBe("ok");
  });

  it("keeps a fixed place per visible system and twelve more for discovery", () => {
    const visible = PILLAR_IDS.filter((id) => id !== "vault");
    for (const plan of [WIDE, NARROW]) {
      expect(Object.keys(plan.spots).sort()).toEqual([...visible].sort());
      const { rows, spots } = place(plan, [...PILLAR_IDS]);
      expect(rows).toBe(plan.rows); // no extra row until it is needed
      const fresh = Array.from({ length: 12 }, (_, i) => `new-${i + 1}`);
      const all = [...place(plan, [...PILLAR_IDS, ...fresh]).spots.values()];
      expect(all).toHaveLength(visible.length + 12);
      expect(new Set(all.map((s) => `${s.x} ${s.y}`)).size).toBe(all.length);
      expect(spots.size).toBe(visible.length);
    }
  });
});

it("one recent root keeps its ten effects when a poll fails or is unreadable, but only until it expires", async () => {
  const { getStatus } = await import("@/server/data");
  const { summarize } = await import("@/lib/state");
  vi.useFakeTimers({ now: T0 });
  vi.spyOn(console, "error").mockImplementation(() => {});
  const snapshot = new SnapshotKeeper();
  const children = Array.from({ length: 10 }, (_, i) => node(`mcp-${i}`, {
    state: "blocked", parentId: "archestra", kind: "mcp", blockedBy: "archestra",
  }));
  const load = vi.fn().mockResolvedValueOnce(snap(0, [node("archestra", { state: "blocked", kind: "system" }), ...children]))
    .mockRejectedValueOnce(new Error("offline")).mockResolvedValue({});
  vi.stubGlobal("__liveosDb", (await import("@/server/db")).openDb(":memory:"));
  vi.stubGlobal("__liveosStore", { mode: "live", snapshot, statusPoller: new Poller("status", load, snapshot) });
  for (const [age, source] of [[0, "ok"], [30_000, "failing"], [60_000, "invalid"]] as const) {
    vi.setSystemTime(T0 + age);
    const view = await getStatus();
    expect(view.source.state).toBe(source);
    expect(summarize(view.nodes, Date.now()).blocked.map((n) => n.id)).toEqual(["archestra"]);
    expect(view.nodes.filter((v) => stateOf(v, Date.now()) === "affected")).toHaveLength(10);
  }
  vi.setSystemTime(T0 + STALE_AFTER_MS + 1);
  const expired = (await getStatus()).nodes;
  expect(expired.some((v) => v.cause)).toBe(false);
  expect(expired.filter((v) => stateOf(v, Date.now()) === "unknown")).toHaveLength(11);
});

it("formats metric strings without rounding cash, dates or durations", () => {
  expect(["3400000", "$1200.20", "0.21", "20:05", "v1.2", "32 от 55"].map(metricText)).toEqual(["3\u00a0400\u00a0000", "$1\u00a0200,20", "0,21", "20:05", "v1.2", "32 от 55"]);
});
