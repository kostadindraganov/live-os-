import { afterEach, describe, expect, it, vi } from "vitest";
import type { NodeView } from "@/lib/contract";
import { NARROW, WIDE, place } from "@/lib/layout";
import { PILLAR_IDS } from "@/lib/pillars";
import { STALE_AFTER_MS, ageText, stateOf, verdict } from "@/lib/state";
import { scrub } from "@/server/scrub";
import { SnapshotKeeper } from "@/server/snapshot-keeper";
import { fetchJson } from "@/server/sources/http";
import { mockFeed, mockSnapshot } from "@/server/sources/mock";
import { FeedItem } from "@/lib/contract";

/** Assembled here so the secret scan has nothing key-shaped to find. */
const slipped = `CANARY-4-${"x".repeat(8)}`;
const T0 = Date.parse("2026-12-25T10:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();
const node = (id: string, extra: object = {}) => ({ id, label: id, kind: "agent", state: "ok", observedAt: iso(T0), ...extra });
const snap = (minute: number, nodes: unknown[], links: unknown[] = []) => ({ version: 1, generatedAt: iso(T0 + minute * 60_000), nodes, links });
const get = (k: SnapshotKeeper, id: string) => k.view().nodes.find((n) => n.id === id);

afterEach(() => vi.unstubAllGlobals());

describe("snapshot keeper", () => {
  it("shows every pillar as not connected before any report", () => {
    const { nodes } = new SnapshotKeeper().view();
    expect(nodes.map((n) => n.id)).toEqual([...PILLAR_IDS]);
    expect(nodes.every((n) => stateOf(n, T0) === "not_connected")).toBe(true);
    expect(verdict(nodes, T0)).toBe("Още няма свързани системи");
  });

  it("adds a newly installed MCP server without any code change", () => {
    const k = new SnapshotKeeper();
    k.ingest(snap(0, [node("archestra")]));
    k.ingest(snap(1, [node("archestra"), node("mcp/new", { parentId: "archestra", kind: "mcp" })]));
    expect(get(k, "mcp/new")).toMatchObject({ parentId: "archestra", kind: "mcp" });
  });

  it("keeps a missing node for two rounds and removes it on the third", () => {
    const k = new SnapshotKeeper();
    k.ingest(snap(0, [node("a", { parentId: "archestra" })]));
    k.ingest(snap(1, []));
    k.ingest(snap(2, []));
    expect(get(k, "a")).toBeDefined();
    k.ingest(snap(3, []));
    expect(get(k, "a")).toBeUndefined();
  });

  it("does not count the same or an older snapshot twice", () => {
    const k = new SnapshotKeeper();
    k.ingest(snap(5, [node("a")]));
    for (const minute of [5, 4, 3, 2]) k.ingest(snap(minute, []));
    expect(get(k, "a")).toBeDefined();
  });

  it("never removes a pillar: it ages into unknown", () => {
    const k = new SnapshotKeeper();
    k.ingest(snap(0, [node("brain")]));
    for (let m = 1; m < 9; m++) k.ingest(snap(m, []));
    expect(stateOf(get(k, "brain")!, T0 + STALE_AFTER_MS + 1)).toBe("unknown");
  });

  it("drops one bad row, keeps the rest, and refuses a bad envelope", () => {
    const k = new SnapshotKeeper();
    expect(k.ingest(snap(0, [node("a"), { id: "b" }, node("a"), node("c", { kind: "brand-new-kind" })]))).toBe(2);
    expect(get(k, "c")?.kind).toBe("other");
    expect(() => k.ingest({ version: 2 })).toThrow();
    expect(get(k, "a")).toBeDefined();
  });

  it("lifts orphans and loops to the top level instead of hiding them", () => {
    const k = new SnapshotKeeper();
    k.ingest(snap(0, [node("orphan", { parentId: "gone" }), node("x", { parentId: "y" }), node("y", { parentId: "x" }), node("me", { parentId: "me" })]));
    for (const id of ["orphan", "x", "y", "me"]) expect(get(k, id)?.parentId).toBeNull();
  });

  it("lets only listed fields through and shows the vault as health only", () => {
    const k = new SnapshotKeeper();
    k.ingest(snap(0, [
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
    expect(new SnapshotKeeper().ingest(mockSnapshot(T0))).toBe(0);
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
