import "server-only";
import type { DatabaseSync } from "node:sqlite";
import type { DataMode } from "@/lib/contract";

const RETURN_MS = 30 * 60_000;

/** Only successful sign-ins and a real return to the foreground count, not prefetches, API reads or refresh polls. */
export function markVisit(db: DatabaseSync, mode: DataMode, now: number, login = false) {
  db.prepare(`INSERT INTO visits (mode, opened_at) VALUES (?, ?)
    ON CONFLICT(mode) DO UPDATE SET previous_at = visits.opened_at, opened_at = excluded.opened_at
    WHERE excluded.opened_at - visits.opened_at >= ?`).run(mode, now, login ? 1 : RETURN_MS);
}

export function visits(db: DatabaseSync, mode: DataMode) {
  const row = db.prepare("SELECT previous_at, opened_at FROM visits WHERE mode = ?").get(mode) as
    { previous_at: number | null; opened_at: number } | undefined;
  return { since: row?.previous_at ?? null, opened: row?.opened_at ?? null };
}
