import "server-only";
import type { DatabaseSync } from "node:sqlite";
import type { DataMode, NodeView } from "@/lib/contract";
import { isCore, isOperator } from "@/lib/pillars";
import { isUnit } from "@/lib/state";

/** Live OS authenticates one owner. This is a stable account scope, never a browser/session ID or a client field. */
export const MAP_OWNER = "owner";
export type MapChange = { nodeId: string; visible: boolean } | { reset: true };

function selectable(n: NodeView): boolean {
  if (isCore(n.id)) return isOperator(n.id);
  if (n.kind === "agent" || n.factory === "unassigned" || n.id === "factory/unassigned") return false;
  return n.parentId === null || isUnit(n);
}

/** A display preference, not a filter on the source. Every alarm, child and measurement survives. */
export function withMapVisibility(db: DatabaseSync, owner: string, mode: DataMode, nodes: NodeView[]): NodeView[] {
  const rows = db.prepare("SELECT node, visible FROM map_visibility WHERE owner = ? AND mode = ?").all(owner, mode);
  const choices = new Map(rows.map((r) => [String(r.node), r.visible === 1]));
  return nodes.map((n) => {
    if (!selectable(n)) return n;
    const visible = choices.get(n.id) ?? n.id !== "vault";
    return { ...n, mapChoice: true, mapHidden: visible ? undefined : true };
  });
}

export function changeMapVisibility(db: DatabaseSync, owner: string, mode: DataMode, nodes: NodeView[], change: MapChange): boolean {
  if ("reset" in change) {
    db.prepare("DELETE FROM map_visibility WHERE owner = ? AND mode = ?").run(owner, mode);
    return true;
  }
  const node = nodes.find((n) => n.id === change.nodeId);
  if (!node || !selectable(node)) return false;
  db.prepare(`INSERT INTO map_visibility(owner, mode, node, visible) VALUES (?, ?, ?, ?)
    ON CONFLICT(owner, mode, node) DO UPDATE SET visible = excluded.visible`).run(owner, mode, node.id, Number(change.visible));
  return true;
}
