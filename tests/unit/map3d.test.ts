import { describe, expect, it } from "vitest";
import { building, type Stamp } from "@/components/map3d/buildings";
import { pixelRatio, plan3D } from "@/components/map3d/plan";
import type { NodeView } from "@/lib/contract";
import { PILLAR_IDS } from "@/lib/pillars";
import { STALE_AFTER_MS, buildTree } from "@/lib/state";

const observedAt = "2026-12-25T10:00:00Z";
const now = Date.parse(observedAt);
function node(id: string, extra: Partial<NodeView> = {}): NodeView {
  return { id, label: id, kind: "system", parentId: null, state: "ok", active: false, issues: 0, observedAt, ...extra };
}
const pillars = PILLAR_IDS.map((id) => node(id));
const units = Array.from({ length: 110 }, (_, i) => node(`mcp/${i}`, { kind: "mcp", parentId: "archestra" }));
const full = buildTree([...pillars, node("extra-a"), node("extra-b"), ...units]);

// 3D is parked by owner decision (2026-12-27). Keep these checks for its return.
describe.skip("3D projection", () => {
  it.each([280, 335, 559, 576, 704, 928])("keeps all 126 nodes reachable at %i CSS pixels with a bounded surface", (width) => {
    const visited = new Set<string>();
    const first = plan3D(full, [], now, true, width, 0);
    for (let i = 0; i < first.pages; i++) {
      const { sites, height } = plan3D(full, [], now, true, width, i);
      expect(sites.length).toBeLessThanOrEqual(32);
      expect(sites.filter((s) => !s.unit)).toHaveLength(16);
      const ratio = pixelRatio(width, height, 4);
      expect(Math.floor(width * ratio) * Math.floor(height * ratio)).toBeLessThanOrEqual(1_600_000);
      expect(height * ratio).toBeLessThanOrEqual(2048);
      for (const site of sites) visited.add(site.node.id);
      const boxes = sites.map((s) => ({ x: s.x - s.width / 2, y: s.top, right: s.x + s.width / 2, bottom: s.top + s.artHeight + 76 }));
      expect(boxes.every((b) => b.x >= 0 && b.right <= width && b.y >= 0 && b.bottom <= height)).toBe(true);
      expect(boxes.some((a, j) => boxes.slice(j + 1).some((b) =>
        a.x < b.right && a.right > b.x && a.y < b.bottom && a.bottom > b.y))).toBe(false);
    }
    expect(visited).toEqual(new Set(full.byId.keys()));
  });

  it("gives every pillar distinct geometry even without its colour", () => {
    const { sites } = plan3D(buildTree(pillars), [], now, true, 928, 0);
    const shapes = sites.map((site) => {
      const parts: Parameters<Stamp>[] = [];
      building(site, (...args) => parts.push(args));
      expect(parts.length).toBeGreaterThan(4);
      expect(parts.some(([, tint]) => tint === 0xd92d20)).toBe(false);
      return JSON.stringify(parts.map(([shape, , ...transform]) => [shape, ...transform]));
    });
    expect(new Set(shapes).size).toBe(PILLAR_IDS.length);
  });

  it("counts a fault only on the closest visible building, including a nested MCP failure", () => {
    const tree = buildTree([...pillars, ...units, node("agent", { parentId: "archestra", state: "blocked" }),
      node("subpart", { parentId: "mcp/0", state: "blocked" }), node("minor", { parentId: "archestra", issues: 3 })]);
    const { sites } = plan3D(tree, [], now, true, 704, 0);
    expect(sites.find((s) => s.node.id === "archestra")).toMatchObject({ blocked: 1, issues: 3, pegs: ["blocked", "ok"] });
    expect(sites.find((s) => s.node.id === "mcp/0")).toMatchObject({ blocked: 1, pegs: ["blocked"] });
  });

  it("puts a newly stopped MCP first, clamps a removed page and never draws the same road twice", () => {
    const stopped = node("stopped", { parentId: "archestra", kind: "mcp", state: "blocked", active: true });
    const tree = buildTree([...pillars, ...units, stopped]);
    const { sites, roads, total } = plan3D(tree, [{ from: "stopped", to: "archestra", active: true }], now, true, 335, 0);
    expect(total).toBe(111);
    expect(sites.find((s) => s.unit)?.node).toBe(stopped);
    expect(roads).toHaveLength(9);
    expect(roads.some((r) => r.active)).toBe(false);
    expect(plan3D(buildTree(pillars), [], now, true, 335, 12)).toMatchObject({ index: 0, total: 0, roads: [] });
  });

  it("caps child pins at 12 and includes a late blocked child before healthy ones", () => {
    const parts = Array.from({ length: 90 }, (_, i) => node(`child/${i}`, {
      parentId: "archestra", kind: "agent", state: i === 89 ? "blocked" : "ok",
    }));
    const { sites } = plan3D(buildTree([...pillars, ...parts]), [], now, true, 335, 0);
    const stamps: Parameters<Stamp>[] = [];
    building(sites.find((s) => s.node.id === "archestra")!, (...args) => stamps.push(args));
    const pins = stamps.filter(([shape]) => shape === "peg");
    expect(pins).toHaveLength(12);
    expect(pins[0]?.[1]).toBe(0xd92d20);
  });

  it("parks stopped services, MCPs and top-level systems instead of rendering grey stations", () => {
    const service = node("paused", { parentId: "archestra", state: "stopped", active: true, issues: 2 });
    const plug = node("paused-mcp", { parentId: "archestra", kind: "mcp", state: "stopped", active: true });
    const top = node("parked", { state: "stopped" });
    const plan = plan3D(buildTree([...pillars, top, service, plug]), [], now, true, 335, 0);
    expect(plan).toMatchObject({ problems: 0, total: 0, roads: [] });
    expect(plan.sites.some((s) => s.node === top || s.node === plug)).toBe(false);
    const hub = plan.sites.find((s) => s.node.id === "archestra")!;
    expect(hub).toMatchObject({ blocked: 0, issues: 0, pegs: [] });
    const colours: number[] = [];
    building(hub, (_, tint) => colours.push(tint));
    expect(colours).not.toContain(0xd92d20);
    expect(colours).not.toContain(0x0047ab);
    expect(colours).not.toContain(undefined);
  });

  it("does not replay an old MCP check when another reader advances the envelope", () => {
    const tree = buildTree([node("archestra"), node("mcp/0", { parentId: "archestra", kind: "mcp", active: true })]);
    expect(plan3D(tree, [], now, true, 335, 0).roads[0]?.active).toBe(true);
    const carried = plan3D(tree, [], now + 60_000, true, 335, 0, now);
    expect(carried.roads[0]).toMatchObject({ active: false, stale: false });
    expect(carried.sites[1]).toMatchObject({ active: false, state: "ok" });
  });

  it("does not show activity through a stale, missing or disconnected endpoint, or during source failure", () => {
    const tree = buildTree([node("archestra", { active: true }), node("brain"), node("nod", { observedAt: null }),
      node("mcp/0", { parentId: "archestra", kind: "mcp", active: true })]);
    const links = ["brain", "nod", "absent"].map((to) => ({ from: "archestra", to, active: true }));
    const good = plan3D(tree, links, now, true, 704, 0);
    expect(good.roads.filter((r) => r.active)).toHaveLength(2);
    expect(good.roads.find((r) => r.to.node.id === "nod")).toMatchObject({ stale: true, active: false });
    for (const plan of [plan3D(tree, links, now, false, 704, 0), plan3D(tree, links, now + STALE_AFTER_MS + 1, true, 704, 0)]) {
      expect(plan.roads.some((r) => r.active)).toBe(false);
      expect(plan.sites.some((s) => s.active)).toBe(false);
    }
  });
});
