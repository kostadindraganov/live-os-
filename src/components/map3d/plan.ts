import type { NodeView, SourceLink } from "@/lib/contract";
import { factoryView, type FactoryView } from "@/lib/coding";
import { NARROW, WIDE, place } from "@/lib/layout";
import { type NodeState, type Tree, dockOrder, isActive, mapAncestor, stateOf } from "@/lib/state";
import { MAX_PEGS } from "../miniature";

export type Peg = NodeState | "active";
export interface Site {
  node: NodeView;
  factory?: FactoryView;
  unit: boolean;
  state: NodeState;
  active: boolean;
  blocked: number;
  issues: number;
  pegs: Peg[];
  /** One projection, in CSS pixels, for the plinth centre, road ends and native buttons. */
  x: number;
  y: number;
  diameter: number;
  top: number;
  width: number;
  artHeight: number;
}

export interface Road { from: Site; to: Site; active: boolean; stale: boolean; failed: boolean }
export type Plan3D = ReturnType<typeof plan3D>;
const RANK = { blocked: 0, affected: 1, snoozed: 1, stopped: 1, unknown: 2, active: 3, ok: 4, not_connected: 5 };

/** A unit stands on its own. Neither its faults nor those of its children also belong on the hub. */
function contents(tree: Tree, now: number, fresh: boolean, after: number, open?: string) {
  const inside = new Map<string, NodeView[]>();
  for (const child of tree.byId.values()) {
    const parent = mapAncestor(tree, child.id);
    if (!parent || parent === child || stateOf(child, now) === "stopped") continue;
    if (!inside.has(parent.id)) inside.set(parent.id, []);
    inside.get(parent.id)!.push(child);
  }
  // A reader can retain an old, busy row while others advance the envelope.
  const signal = (node: NodeView): Peg => fresh && isActive(node, now) && node.observedAt && Date.parse(node.observedAt) > after
    ? "active" : stateOf(node, now);
  return (node: NodeView) => {
    const factory = factoryView(tree, node, now);
    if (factory) {
      const pins = open === node.id || open === "coding" ? factory.members.slice(0, MAX_PEGS) : [];
      return { node, factory, state: factory.state, active: false, blocked: factory.problems, issues: 0,
        pegs: pins.map((m): Peg => m.working ? "active" : m.state) };
    }
    const children = inside.get(node.id) ?? [];
    const all = [node, ...children];
    return {
      node, state: stateOf(node, now), active: signal(node) === "active",
      blocked: all.filter((n) => stateOf(n, now) === "blocked").length,
      issues: all.reduce((sum, n) => sum + (stateOf(n, now) === "ok" ? n.issues : 0), 0),
      pegs: children.map(signal).sort((a, b) => RANK[a] - RANK[b]).slice(0, MAX_PEGS),
    };
  };
}

function routes(sites: Site[], links: SourceLink[], fresh: boolean) {
  const byId = new Map(sites.map((site) => [site.node.id, site]));
  const roads = new Map<string, Road>();
  function join(a: string, b: string, traffic: boolean, failed = false) {
    const from = byId.get(a);
    const to = byId.get(b);
    if (!from || !to || from === to) return;
    const key = a < b ? `${a}>${b}` : `${b}>${a}`;
    const ends = [from.state, to.state];
    const stale = ends.includes("unknown") || ends.includes("not_connected");
    const active = fresh && traffic && ends.every((state) => state === "ok");
    if (!roads.has(key) || active) roads.set(key, { from, to, active, stale, failed: active && failed });
  }
  for (const site of sites) if (site.unit) join("archestra", site.node.id, site.active, site.node.failed);
  for (const link of links) join(link.from, link.to, link.active, link.failed);
  return [...roads.values()];
}

/** Keep the familiar positions. Page the dock instead of allocating a phone-sized GPU surface per row. */
export function plan3D(tree: Tree, links: SourceLink[], now: number, fresh: boolean, width: number, page: number, after = 0, open?: string) {
  const narrow = width < 560;
  const layout = narrow ? NARROW : WIDE;
  const placed = place(layout, tree.top.filter((n) => stateOf(n, now) !== "stopped").map((node) => node.id));
  const units = dockOrder(tree, now);
  const cols = narrow ? 3 : width < 800 ? 6 : 8;
  const perPage = cols * (narrow ? 3 : 2);
  const pages = Math.max(1, Math.ceil(units.length / perPage));
  const index = Math.min(page, pages - 1);
  const group = units.slice(index * perPage, (index + 1) * perPage);
  const content = contents(tree, now, fresh, after, open);
  const cell = width / (narrow ? 3 : 5);
  const diameter = Math.round(Math.min(cell * 0.81, 122));
  // Two lines each for a name and a stale/blocked status, plus a gap between touch targets.
  const caption = 88;
  const pitch = Math.ceil(diameter * 0.94 / 8) * 8 + caption;
  const ground = placed.rows * pitch;
  const sites: Site[] = [];
  for (const node of tree.top) {
    const at = placed.spots.get(node.id);
    if (!at) continue;
    const core = node.id === "archestra";
    // The clear aisle between a station and the larger hub is narrower than a normal cell.
    const room = node.factory ? Math.floor(width * (narrow ? 0.46 : 0.134)) : Math.floor(cell * 0.96);
    const d = core ? Math.round(Math.min(width * 0.32, diameter * 1.82)) : Math.min(diameter, room);
    const artHeight = Math.ceil(d * 0.94);
    const top = Math.round(ground * at.y / 100 - (artHeight + caption) / 2);
    sites.push({ ...content(node), unit: false, diameter: d, artHeight, top,
      width: core ? d + 2 : room,
      x: width * at.x / 100, y: top + artHeight - d * 0.36 });
  }
  const dockTop = ground + 80;
  const plug = Math.round(Math.min(width / cols * 0.61, 66));
  const row = Math.ceil(plug / 8) * 8 + caption;
  group.forEach((node, i) => {
    const top = dockTop + Math.floor(i / cols) * row;
    sites.push({ ...content(node), unit: true, diameter: plug, artHeight: plug, top,
      width: Math.floor(width / cols) - 4,
      x: width * ((i % cols) + 0.5) / cols, y: top + plug * 0.64 });
  });
  const height = units.length ? dockTop + Math.ceil(group.length / cols) * row : ground;
  return { width, height, ground, sites, narrow, coding: open === "coding", roads: routes(sites, links, fresh),
    trunk: width * (narrow ? 1 / 3 : 0.4), dockTrunk: width * Math.round(cols * 0.36) / cols,
    index, pages, total: units.length,
    problems: units.filter((node) => stateOf(node, now) === "blocked").length,
    stopped: units.filter((node) => stateOf(node, now) === "stopped").length };
}

/** Limit both GPU memory and texture dimensions, including on high-DPR phones. */
export function pixelRatio(width: number, height: number, ratio: number) {
  return Math.min(ratio, 2, 2048 / Math.max(width, height), Math.sqrt(1_600_000 / (width * height)));
}
