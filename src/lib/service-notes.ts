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
    if (status !== "ok" || stats.graphs.some(g => g.writes?.partialWeek || g.writes?.partialToday))
      return "Част от измерванията липсват.";
    return;
  }
  if (status === "ok") return;
  if (status === "stale") return "Отговаря частично: няма свежи данни за каталога.";
  if (status === "partial") return "Отговаря частично: не се чете целият каталог.";
  return "Отговаря частично: каталогът не се чете.";
}
export const UNREADABLE = "Не се чете";

type Stat = { label: string; value: string };

/** One truthful state: a green "Отговаря" never stands next to counts that could not be read. */
export function partialRead(id: string, view: StorageView | null | undefined, now: number, stats: readonly Stat[] | undefined): string | undefined {
  const note = view !== undefined ? catalogueNote(id, view, now) : undefined;
  if (note) return note;
  // The catalogue can be "ok" and still give no total (Brain without a bank list): the panel says "Не се чете".
  if (view && view.summary.count === null) return "Отговаря частично: броят не се чете.";
  if (stats?.some((s) => s.value.trim() === UNREADABLE)) return "Отговаря частично: част от числата не се четат.";
  return undefined;
}
