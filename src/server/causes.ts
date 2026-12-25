import { dependency } from "../../collector/dependency.mts";
import type { NodeView } from "@/lib/contract";
import { STALE_AFTER_MS, stateOf } from "@/lib/state";

/** Only fresh, confirmed failures can have effects. Ordinary traffic links are not evidence. */
export function groupFailures(nodes: NodeView[], now: number): NodeView[] {
  const failed = new Map(nodes.filter((n) => stateOf(n, now) === "blocked").map((n) => [n.id, n]));
  return nodes.map((node) => {
    if (!failed.has(node.id)) return node;
    const path = dependency(node, failed);
    const root = path.at(-1);
    if (!root) return node;
    const until = Math.min(...[node, ...path].map((n) => Date.parse(n.observedAt!) + STALE_AFTER_MS));
    return { ...node, cause: { root: root.id, via: path[0]!.id, until } };
  });
}
