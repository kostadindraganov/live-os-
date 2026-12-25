import type { StatusView } from "@/lib/contract";
import { STALE_AFTER_MS } from "@/lib/state";

/** A fresh envelope alone is insufficient: the collector's own run must have advanced. */
export function collectorPulse(view: StatusView, now: number): number | null {
  if (view.mode !== "live" || view.source.state !== "ok" || !view.source.generatedAt) return null;
  const row = view.nodes.find((v) => v.id === "ops-scripts/script/live-os-collector");
  if (row?.kind !== "script" || row.state !== "ok" || !row.observedAt || !row.lastUsedAt) return null;
  const times = [view.source.generatedAt, row.observedAt, row.lastUsedAt].map((v) => Date.parse(v));
  if (!times.every((t) => Number.isFinite(t) && t <= now + 2000)) return null;
  const pulse = Math.min(...times);
  return now - pulse <= STALE_AFTER_MS ? pulse : null;
}
