import { ageText } from "./state";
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
    const read = stats.graphs.filter(g => g.counts);
    const linked = read.filter(g => g.counts!.edges > 0);
    const notes = [];
    if (status !== "ok" || stats.graphs.some(g => g.writes?.partialWeek || g.writes?.partialToday))
      notes.push("Част от измерванията липсват.");
    if (linked.length < read.length) notes.push(`С връзки: ${linked.length} от ${read.length} прочетени графа.`);
    const old = read.filter(g => oldWrite(g, now)).map(g => g.writes!.last!.at).sort((a, b) => Date.parse(a) - Date.parse(b))[0];
    if (old) notes.push(`Има граф без нови записи от ${ageText(old, now).replace("преди ", "")}.`);
    return notes.length ? notes.join(" ") : undefined;
  }
  if (status === "ok") return;
  if (status === "stale") return "Отговаря частично: няма свежи данни за каталога.";
  if (status === "partial") return "Отговаря частично: не се чете целият каталог.";
  return "Отговаря частично: каталогът не се чете.";
}
