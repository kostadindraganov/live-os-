import type { NodeView } from "./contract";
import { type Tree, stateOf } from "./state";

export interface Turn { nodeId: string; what: "deploy" | "restart" | "config"; from: string; at: string; exact?: boolean }
export interface History { since: string | null; watched: string[]; turns: Turn[] }

export const TURN_LABEL: Record<Turn["what"], string> = { deploy: "Нова версия", restart: "Рестарт", config: "Променени настройки" };
/** How far back "just before" goes. */
export const WINDOW_MS = 2 * 60 * 60 * 1000;
/** The problem is noticed at the next look, so a change seen in the same minute may still have come first. */
const SLACK_MS = 60_000;

export interface Before { turns: Turn[]; /** Nobody compares this part or what it stands on. */ blind: boolean; /** The history is shorter than the window. */ short: boolean }

/** What changed shortly before a problem: on the part itself, on what it stands in, and on what it depends on. */
export function before(node: NodeView, tree: Tree, history: History, now: number): Before | null {
  if (!["blocked", "affected", "snoozed"].includes(stateOf(node, now)) || !node.problemSince) return null;
  const near = new Set<string>();
  const queue = [node.id];
  while (queue.length && near.size < 32) {
    const id = queue.shift()!;
    if (near.has(id)) continue;
    near.add(id);
    const n = tree.byId.get(id);
    for (const next of [n?.parentId, n?.blockedBy, n?.cause?.root]) if (next) queue.push(next);
  }
  // Both physical machines carry everything, and which of them carries this part is not known. So they count for all.
  for (const n of tree.byId.values()) if (n.kind === "host") near.add(n.id);
  const start = Date.parse(node.problemSince);
  const turns = history.turns.filter((t) => near.has(t.nodeId) && Date.parse(t.from) <= start + SLACK_MS && Date.parse(t.at) >= start - WINDOW_MS)
    .toSorted((a, b) => Number(b.nodeId === node.id) - Number(a.nodeId === node.id) || Date.parse(b.at) - Date.parse(a.at));
  return {
    turns, blind: !history.watched.some((id) => near.has(id) && tree.byId.get(id)?.kind !== "host"),
    short: !history.since || Date.parse(history.since) > start - WINDOW_MS,
  };
}
