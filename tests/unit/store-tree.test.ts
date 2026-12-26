import { expect, it } from "vitest";
import type { NodeView } from "@/lib/contract";
import { STALE_AFTER_MS, buildTree } from "@/lib/state";
import { counted, shelves } from "@/lib/store-tree";

const now = Date.parse("2026-12-26T00:00:00Z");
const store = (id: string, parentId: string | null, notes?: string): NodeView => ({ id, parentId, label: id.split("/").at(-1)!, kind: "store", state: "ok", active: false, issues: 0,
  observedAt: new Date(now).toISOString(), stats: notes === undefined ? undefined : [{ label: "Бележки", value: notes }] });
const nodes = [store("baalda", null), store("baalda/vault/v", "baalda", "9"), store("f/a", "baalda/vault/v", "2"), store("f/b", "f/a", "7"), store("f/empty", "f/a", "0"), store("f/z", "baalda/vault/v", "0")];
const sums = (list: ReturnType<typeof shelves>): unknown[] => list.map((s) => [s.node.label, s.total, ...sums(s.inside)]);

it("a folder is the sum of what is in it, a vault keeps its own count, and an unread part makes the sum unknown", () => {
  expect(sums(shelves(buildTree(nodes), "baalda", now))).toEqual([["v", 9, ["a", 9, ["b", 7], ["empty", 0]], ["z", 0]]]);
  const broken = nodes.map((n) => n.id === "f/empty" ? store("f/empty", "f/a", "Не се чете") : n);
  expect(sums(shelves(buildTree(broken), "baalda", now))).toEqual([["v", 9, ["z", 0], ["a", null, ["b", 7], ["empty", null]]]]);
  // Old counts are not shown as today's, and names without counts are no tree.
  expect(counted(shelves(buildTree(nodes), "baalda", now + STALE_AFTER_MS + 1))).toBe(false);
  expect(counted(shelves(buildTree([store("x", null), store("y", "x")]), "x", now))).toBe(false);
});
