import { GRAPH_STALE, type GraphRow } from "./omnigraph";
import type { StorageView } from "./storage";

/** An old last write is not a failed read, nor does an empty graph mean that the service is down. */
export function oldWrite(row: GraphRow, now: number) {
  const last = row.writes?.last?.at;
  return !!last && now - Date.parse(last) > 7 * 86_400_000;
}

/** Only an aggregate is suitable for the map. Keep names, authors and types in the authenticated detail. */
export function catalogueNote(id: string, view: StorageView | null, now: number): string | undefined {
  const status = view?.summary.status;
  if (id === "omnigraph") {
    const stats = view?.graphStats;
    if (!stats || now - Date.parse(stats.checkedAt) > GRAPH_STALE || status === "stale")
      return "Отговаря частично: няма актуална статистика за графовете.";
    // Only measurements that were lost make the data partial. How the graphs are linked and how old the last
    // write is stays in the OmniGraph panel; neither turns a working service into partial data (QA #254).
    const lost = stats.graphs.some(g => g.writes?.partialWeek || g.writes?.partialToday);
    return status !== "ok" || lost ? "Част от измерванията липсват." : undefined;
  }
  if (status === "ok") return;
  // A partly listed catalogue is still a working service and the panel's own "Каталог" line names the gap.
  // Brain answering is said as it is, not as partial data (QA #254).
  if (status === "partial" && id === "brain") return;
  if (status === "stale") return "Отговаря частично: няма свежи данни за каталога.";
  if (status === "partial") return "Отговаря частично: не се чете целият каталог.";
  return "Отговаря частично: каталогът не се чете.";
}
