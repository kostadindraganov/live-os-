import { expect, it } from "vitest";
import { History } from "../../collector/history.mts";
import type { NodeView } from "@/lib/contract";
import { before } from "@/lib/before";
import { buildTree } from "@/lib/state";
import { readHistory } from "@/server/history";

const T0 = Date.parse("2026-12-25T20:00:00Z");
const at = (minutes: number) => new Date(T0 + minutes * 60_000).toISOString();
const APP = "coolify/app/a1";

it("two looks tell a deploy, new settings and a restart apart, the first look tells nothing, and a restart of the collector forgets nothing", () => {
  let h = new History();
  const look = (m: number, marks: object) => h.note([{ id: APP, state: "ok", marks }], at(m));
  look(0, { version: "abcdef1", config: "h1", startedAt: at(-600), deployedAt: at(-600) });
  expect(h.document.turns).toEqual([]);
  look(1, { version: "abcdef2", config: "h2", startedAt: at(-599) });
  const saved = JSON.parse(JSON.stringify(h.saved));
  h = new History();
  h.restore(saved);
  look(2, { version: "abcdef2", config: "h2", startedAt: at(1.5), deployedAt: at(0.5) });
  expect(h.document.turns.map((t) => [t.what, t.from, t.at])).toEqual([
    ["restart", at(1.5), at(1.5)], ["deploy", at(0.5), at(0.5)], ["config", at(0), at(1)], ["deploy", at(0), at(1)],
  ]);
  expect(JSON.stringify(readHistory(h.document, T0 + 600_000))).not.toMatch(/abcdef|h2/);
});

it("only what came shortly before, on the part and what it stands on, and it says when it cannot know", () => {
  const node = (id: string, extra: Partial<NodeView> = {}): NodeView => ({ id, label: id, kind: "service", parentId: null, state: "ok", active: false, issues: 0, observedAt: at(0), ...extra });
  const broken = node(APP, { parentId: "coolify", state: "blocked", problemSince: at(-10) });
  const tree = buildTree([broken, node("coolify", { kind: "system" }), node("proxmox/host/amd", { kind: "host" }), node("other")]);
  const turn = (nodeId: string, m: number) => ({ nodeId, what: "deploy" as const, from: at(m - 1), at: at(m) });
  const history = { since: at(-9000), watched: [APP], turns: [turn(APP, -12), turn("proxmox/host/amd", -60), turn(APP, -200), turn(APP, -5), turn("other", -12)] };
  const found = before(broken, tree, history, T0)!;
  expect(found.turns.map((t) => [t.nodeId, t.at])).toEqual([[APP, at(-12)], ["proxmox/host/amd", at(-60)]]);
  expect(found).toMatchObject({ blind: false, short: false });
  expect(before(broken, tree, { since: at(-30), watched: [], turns: [] }, T0)).toEqual({ turns: [], blind: true, short: true });
  expect(before(node("other"), tree, history, T0)).toBeNull();
});
