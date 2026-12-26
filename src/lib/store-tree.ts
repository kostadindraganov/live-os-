import type { NodeView } from "./contract";
import { type Tree, stateOf } from "./state";

/** One category with everything below it. `total` null: some part of it was not counted, so the sum is not known. */
export interface Shelf { node: NodeView; own: number | null; total: number | null; inside: Shelf[] }

const countOf = (node: NodeView, unit: string, now: number) => {
  const value = node.stats?.find((s) => s.label === unit)?.value;
  return value && /^\d{1,10}$/.test(value) && stateOf(node, now) !== "unknown" ? Number(value) : null;
};

/**
 * The stores inside a store, as they stand on the map. Each one says only what is directly in it, so a folder is
 * the sum of itself and its folders. The fullest first, the empty last.
 */
export function shelves(tree: Tree, id: string, now: number, unit = "Бележки"): Shelf[] {
  return (tree.children.get(id) ?? []).filter((n) => n.kind === "store").map((node): Shelf => {
    const inside = shelves(tree, node.id, now, unit);
    const own = countOf(node, unit, now);
    // A vault already counts everything in it. A folder does not.
    const whole = node.id.startsWith("baalda/vault/");
    const total = whole ? own : inside.reduce((sum: number | null, s) => (sum === null || s.total === null ? null : sum + s.total), own);
    return { node, own: whole ? null : own, total, inside };
  }).toSorted((a, b) => (b.total ?? -1) - (a.total ?? -1) || a.node.label.localeCompare(b.node.label, "bg"));
}
/** Without a single count it is only a list of names, and there is a plainer view for that. */
export const counted = (list: Shelf[]): boolean => list.some((s) => s.total !== null || counted(s.inside));
