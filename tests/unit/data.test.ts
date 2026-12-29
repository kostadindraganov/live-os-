import { describe, expect, it } from "vitest";
import { factoryView } from "@/lib/coding";
import { NARROW, WIDE, listOnly, place } from "@/lib/layout";
import { buildTree, dockOrder, isUnit, stateOf } from "@/lib/state";
import type { NodeView } from "@/lib/contract";

const now = Date.parse("2026-12-28T10:00:00Z");
const at = (mins: number) => new Date(now + mins * 60_000).toISOString();

const node = (overrides: Partial<NodeView>): NodeView => ({
  id: "x", parentId: null, label: "X", kind: "system", state: "ok", observedAt: at(0), issues: 0, active: false, ...overrides,
});

const SYSTEMS = ["nod", "brain", "register", "corpus", "omnigraph", "openmausbot", "archestra", "ops-scripts", "ninerouter", "trueforge", "baalda", "coolify", "proxmox"];
const UNITS = Array.from({ length: 20 }, (_, i) => `archestra/mcp/${i}`);

it("keeps a fixed place for every known system on both plans", () => {
  const wide = place(WIDE, SYSTEMS);
  expect(wide.spots.get("archestra")).toEqual({ x: 50, y: (2 / 4) * 100 });
  const narrow = place(NARROW, SYSTEMS);
  expect(narrow.spots.get("archestra")).toEqual({ x: 50, y: (1.95 / 5) * 100 });
});

it("puts a new system in the free place and grows only when it needs a row", () => {
  const a = place(WIDE, [...SYSTEMS, "new-one"]);
  expect(a.spots.get("new-one")).toEqual({ x: 10, y: (3.5 / 4) * 100 });
  const b = place(WIDE, [...SYSTEMS, "new-one", "new-two"]);
  expect(b.spots.get("new-two")).toEqual({ x: 30, y: (3.5 / 4) * 100 });
  const c = place(WIDE, [...SYSTEMS, "new-one", "new-two", "new-three"]);
  expect(c.rows).toBe(5);
  expect(c.spots.get("new-three")).toEqual({ x: 50, y: (4.5 / 5) * 100 });
});

it("gives the same coordinates no matter the order the source sends systems", () => {
  const extra = ["new-one", "new-two", "new-three", "new-four", "new-five"];
  const forward = place(WIDE, [...SYSTEMS, ...extra]);
  const reversed = place(WIDE, [...extra].reverse().concat([...SYSTEMS].reverse()));
  expect([...reversed.spots.keys()].sort()).toEqual([...forward.spots.keys()].sort());
  for (const [id, spot] of forward.spots) expect(reversed.spots.get(id), id).toEqual(spot);
  expect(reversed.rows).toBe(forward.rows);
});

it("never places two things on the same spot in a wide map", () => {
  const placed = place(WIDE, [...SYSTEMS, "new-one", "new-two"], UNITS, true);
  const seen = new Map<string, string>();
  for (const [id, s] of placed.spots) {
    const key = `${s.x.toFixed(2)},${s.y.toFixed(2)}`;
    expect(seen.get(key), `${id} collides with ${seen.get(key)}`).toBeUndefined();
    seen.set(key, id);
  }
});

it("hides the vault until asked, and shows a dock sign only with units", () => {
  expect(listOnly("vault")).toBe(true);
  expect(listOnly("vault", true)).toBe(false);
  expect(place(WIDE, [...SYSTEMS, "vault"]).spots.has("vault")).toBe(false);
  expect(place(WIDE, [...SYSTEMS, "vault"], [], false, true).spots.has("vault")).toBe(true);
  expect(place(WIDE, SYSTEMS).sign).toBeNull();
  expect(place(WIDE, SYSTEMS, UNITS).sign).not.toBeNull();
});

it("puts factories on their own row and keeps them clear of the systems", () => {
  const base = place(WIDE, SYSTEMS, [], false, false);
  const withFactory = place(WIDE, [...SYSTEMS, "factory/codeden"], [], false, false);
  expect(withFactory.spots.get("factory/codeden")!.y).toBeGreaterThan(base.spots.get("coolify")!.y);
  expect(withFactory.spots.get("factory/codeden")!.x).toBe(50);
  const two = place(WIDE, [...SYSTEMS, "factory/codeden", "factory/marshal"], [], false, false);
  expect(two.spots.get("factory/marshal")!.x).toBe(70);
  expect(two.spots.get("factory/codeden")!.x).toBe(50);
  expect(two.spots.get("factory/codeden")!.y).toBe(two.spots.get("factory/marshal")!.y);
});

it("shows only the first dock of units until asked for all", () => {
  const folded = place(WIDE, SYSTEMS, UNITS);
  expect([...folded.spots.keys()].filter(id => id.startsWith("archestra/mcp/")).length).toBe(WIDE.dock.shown);
  const all = place(WIDE, SYSTEMS, UNITS, true);
  expect([...all.spots.keys()].filter(id => id.startsWith("archestra/mcp/")).length).toBe(UNITS.length);
});

it("narrow plan never collides its systems", () => {
  const placed = place(NARROW, SYSTEMS);
  const keys = [...placed.spots.values()].map(s => `${s.x.toFixed(2)},${s.y.toFixed(2)}`);
  expect(new Set(keys).size).toBe(keys.length);
});

describe("dockOrder", () => {
  it("keeps the dock in a stable order regardless of health", () => {
    const rows = [
      node({ id: "archestra/mcp/a", kind: "mcp", parentId: "archestra", label: "Zeta", state: "blocked" }),
      node({ id: "archestra/mcp/b", kind: "mcp", parentId: "archestra", label: "Alpha", state: "ok" }),
    ];
    expect(dockOrder(buildTree(rows)).map(n => n.id)).toEqual(["archestra/mcp/a", "archestra/mcp/b"]);
  });
});

describe("isUnit", () => {
  it("recognises an MCP server by kind, not by id prefix", () => {
    expect(isUnit(node({ kind: "mcp" }))).toBe(true);
    expect(isUnit(node({ kind: "system" }))).toBe(false);
  });
});

describe("stateOf", () => {
  it("treats a fresh ok node as ok", () => {
    expect(stateOf(node({ state: "ok", observedAt: at(0) }), now)).toBe("ok");
  });

  it("treats stale data as unknown", () => {
    expect(stateOf(node({ state: "ok", observedAt: at(-10) }), now)).toBe("unknown");
  });

  it("keeps blocked fresh", () => {
    expect(stateOf(node({ state: "blocked", observedAt: at(0) }), now)).toBe("blocked");
  });
});

describe("factoryView", () => {
  it("counts a blocked worker inside a healthy factory", () => {
    const rows = [
      node({ id: "factory/codeden", kind: "system", factory: "codeden", label: "Kokimoto Factory", state: "ok" }),
      node({ id: "agent/1", kind: "agent", parentId: "factory/codeden", factory: "codeden", label: "A", state: "blocked" }),
      node({ id: "agent/2", kind: "agent", parentId: "factory/codeden", factory: "codeden", label: "B", state: "ok" }),
    ];
    const tree = buildTree(rows);
    const view = factoryView(tree, rows[0]!, now);
    expect(view?.state).toBe("blocked");
    expect(view?.problems).toBe(1);
    expect(view?.total).toBe(2);
    expect(view?.label).toBe("1 от 2 с грешка");
  });

  it("does not roll up an agent that is not a factory worker", () => {
    const rows = [
      node({ id: "factory/codeden", kind: "system", factory: "codeden", label: "Kokimoto Factory", state: "ok" }),
      node({ id: "agent/1", kind: "agent", parentId: "factory/codeden", label: "A", state: "blocked" }),
    ];
    const tree = buildTree(rows);
    const view = factoryView(tree, rows[0]!, now);
    expect(view?.state).toBe("unknown");
    expect(view?.total).toBe(0);
  });
});
