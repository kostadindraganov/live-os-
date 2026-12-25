import "server-only";
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { NodeView } from "@/lib/contract";
import { MAX_SNOOZE_MS } from "@/lib/snooze";
import { stateOf } from "@/lib/state";

interface Row { node: string; since: string; reason: string; until: number }
const reasonOf = (n: NodeView) => createHash("sha256").update(n.blockedReason ?? "").digest("hex").slice(0, 32);

/**
 * "Знам, напомни ми". A quiet alarm belongs to one problem: this part, broken since this moment, for this reason. It has an end, always.
 * When the end comes, or the reason changes, the alarm is back by itself and says that it was quiet. A solved problem forgets it.
 */
export function withSnoozes(db: DatabaseSync, nodes: NodeView[], now: number): NodeView[] {
  const rows = new Map((db.prepare("SELECT node, since, reason, until FROM snoozes").all() as unknown as Row[]).map((r) => [r.node, r]));
  if (rows.size === 0) return nodes;
  const forget = db.prepare("DELETE FROM snoozes WHERE node = ? AND since = ?");
  return nodes.map((node) => {
    const row = rows.get(node.id);
    if (!row) return node;
    const state = stateOf(node, now);
    // Only a fresh look that sees no such problem ends it. Silence of the source proves nothing.
    if (state === "ok" || state === "stopped" || (node.state === "blocked" && node.problemSince !== row.since)) {
      forget.run(row.node, row.since);
      return node;
    }
    if (node.state !== "blocked") return node;
    if (now < row.until && reasonOf(node) === row.reason) return { ...node, snoozedUntil: row.until };
    return { ...node, reminder: now < row.until ? "changed" as const : "due" as const };
  });
}

/** false: this is not the problem he was looking at, or not a time that may be chosen. */
export function snooze(db: DatabaseSync, node: NodeView | undefined, since: string, until: number, now: number): boolean {
  if (!node || stateOf(node, now) !== "blocked" || !node.problemSince || node.problemSince !== since) return false;
  if (!(until > now + 60_000 && until <= now + MAX_SNOOZE_MS)) return false;
  db.prepare(`INSERT INTO snoozes (node, since, reason, until) VALUES (?, ?, ?, ?)
    ON CONFLICT (node) DO UPDATE SET since = excluded.since, reason = excluded.reason, until = excluded.until`).run(node.id, since, reasonOf(node), until);
  return true;
}
export const wake = (db: DatabaseSync, node: string) => void db.prepare("DELETE FROM snoozes WHERE node = ?").run(node);
