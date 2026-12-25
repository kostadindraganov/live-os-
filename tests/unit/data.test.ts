import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { NodeView } from "@/lib/contract";
import { NARROW, WIDE, place } from "@/lib/layout";
import { PILLAR_IDS } from "@/lib/pillars";
import { STALE_AFTER_MS, ageText, sourceProblem, stateOf, verdict } from "@/lib/state";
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
    expect(verdict(nodes, T0)).toBe("Още няма свързани системи");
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

  it("turns old data into unknown, even if the last report said blocked", () => {
    expect(stateOf(view({}), T0 + STALE_AFTER_MS)).toBe("ok");
    expect(stateOf(view({ state: "blocked" }), T0 + STALE_AFTER_MS + 1)).toBe("unknown");
    expect(stateOf(view({ observedAt: iso(T0 + 600_000) }), T0)).toBe("unknown");
  });

  it("never claims that all is well without fresh data", () => {
    expect(verdict([view({})], T0)).toBe("Всичко работи");
    expect(verdict([view({}), view({ observedAt: null })], T0)).toBe("Всичко свързано работи");
    expect(verdict([view({})], T0 + STALE_AFTER_MS + 1)).toBe("За 1 нещо няма свежи данни");
    expect(verdict([view({ state: "blocked" }), view({ state: "blocked" })], T0)).toBe("2 неща са спрени");
  });

  it("writes ages in Bulgarian", () => {
    const ago = (s: number) => ageText(iso(T0 - s * 1000), T0);
    expect([ago(3), ago(42), ago(14 * 60), ago(3600), ago(7200), ago(3 * 86400)])
      .toEqual(["току-що", "преди 42 сек", "преди 14 мин", "преди 1 час", "преди 2 часа", "преди 3 дни"]);
  });
});

describe("layout", () => {
  it("has a place for every pillar on both maps, with no shared spots", () => {
    for (const plan of [WIDE, NARROW]) {
      const { spots } = place(plan, [...PILLAR_IDS, "new-1", "new-2", "new-3"]);
      expect([...PILLAR_IDS, "new-1", "new-2"].every((id) => spots.has(id))).toBe(true);
      expect(spots.has("new-3")).toBe(false);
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
    expect(verdict(k.view().nodes, now, k.rejected)).toBe("1 нещо е спряно");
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
    expect(verdict(k.view().nodes, T0, k.rejected)).toBe("Част от данните не се четат");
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
    const [snapshot, vault, feed] = blocks;
    const k = new SnapshotKeeper();
    k.ingest(snapshot, now);
    expect(k.rejected).toBe(0);
    k.ingest({ version: 1, generatedAt: iso(now + 1000), nodes: [vault] }, now + 1000);
    expect(k.rejected).toBe(0);
    expect(stateOf(get(k, "vault")!, now)).toBe("ok");
    expect(get(k, "vault")?.label).toBe("Сейф");
    const f = new FeedKeeper();
    f.ingest(feed, now);
    expect([f.items.length, f.rejected]).toEqual([1, 0]);
  });

  it("still need a label for unknown systems", () => {
    const k = new SnapshotKeeper();
    put(k, snap(0, [node("archestra"), { id: "someone", state: "ok", observedAt: iso(T0) }]));
    expect(k.rejected).toBe(1);
  });
});
