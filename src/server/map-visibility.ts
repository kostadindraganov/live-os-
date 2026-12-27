import "server-only";
import type { DatabaseSync } from "node:sqlite";
import type { DataMode, NodeView, StatusView } from "@/lib/contract";
import { isCore, isOperator } from "@/lib/pillars";

/** Live OS authenticates one owner. Never scope preferences to a rotating session or a client-supplied name. */
export const MAP_OWNER = "owner";
export type MapChange = { nodeId: string; visible: boolean } | { reset: true };

// A pin is not a telemetry row. Keep the garage and known, temporarily absent stations configurable
// without fabricating services, machine states, links, agents or alarms in the snapshot.
const PINS = new Map([
  ["garage", "Гараж"], ["client/qm", "QM"], ["trueforge", "TrueForge"],
  ["factory/codeden", "kokimoto-SF"], ["factory/unassigned", "Кодери по машини"], ["factory/marshal", "Kokimoto Factory"],
]);

function selectable(n: NodeView): boolean {
  // Operational CORE protection (faults, never parking) is independent of the owner's map.
  if (isCore(n.id)) return isOperator(n.id) || ["baalda", "ninerouter", "ops-scripts"].includes(n.id);
  if (n.parentId === null || ["agent", "bot", "client"].includes(n.kind)) return true;
  return n.parentId === "archestra" && ["mcp", "service", "system", "other"].includes(n.kind);
}

/** A display preference, never a filter on the source. Every alarm, child and measurement survives. */
export function withMapVisibility(db: DatabaseSync, owner: string, mode: DataMode, nodes: NodeView[]): Pick<StatusView, "nodes" | "mapExtras"> {
  const rows = db.prepare("SELECT node, visible FROM map_visibility WHERE owner = ? AND mode = ?").all(owner, mode);
  const choices = new Map(rows.map((r) => [String(r.node), r.visible === 1]));
  const hidden = (id: string) => (choices.get(id) ?? id !== "vault") ? undefined : true;
  const present = new Set(nodes.map((n) => n.id));
  const qm = nodes.some((n) => n.parentId === null && n.label.toLowerCase() === "qm");
  return {
    nodes: nodes.map((n) => selectable(n) ? { ...n, mapChoice: true, mapHidden: hidden(n.id) } : n),
    mapExtras: [...PINS].flatMap(([id, label]) => present.has(id) || (id === "client/qm" && qm) ? [] : [{ id, label, mapHidden: hidden(id) }]),
  };
}

export function changeMapVisibility(db: DatabaseSync, owner: string, mode: DataMode, nodes: NodeView[], change: MapChange): boolean {
  if ("reset" in change) {
    db.prepare("DELETE FROM map_visibility WHERE owner = ? AND mode = ?").run(owner, mode);
    return true;
  }
  const node = nodes.find((n) => n.id === change.nodeId);
  if (node ? !selectable(node) : !PINS.has(change.nodeId)) return false;
  db.prepare(`INSERT INTO map_visibility(owner, mode, node, visible) VALUES (?, ?, ?, ?)
    ON CONFLICT(owner, mode, node) DO UPDATE SET visible = excluded.visible`).run(owner, mode, change.nodeId, Number(change.visible));
  return true;
}
