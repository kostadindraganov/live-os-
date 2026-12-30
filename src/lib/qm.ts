/**
 * QM observability (board #305). The collector on the QM machine writes one
 * small JSON document; the Live OS collector forwards it as a facts file and
 * the site validates it here. A null field means "unknown", never zero, and
 * unknown or stale data is never shown as healthy.
 */

/** The QM collector is expected about once a minute; older than this is stale. */
export const QM_STALE_MS = 6 * 60_000;
/** QM Developer spend cap, USD per day (Kostadin, 2026-12-29). */
export const QM_SPEND_CAP_USD = 1;

export interface QmStatus {
  /** When the QM collector made the document (its own clock). */
  generatedAt: string;
  qmService: string;
  controlService: string;
  healthzOk: boolean;
  personas: number | null;
  cronsEnabled: number | null;
  webhooksEnabled: number | null;
  approvalsPending: number | null;
  skills: number | null;
  runsRunning: number | null;
  runsDone24h: number | null;
  errors24h: number | null;
  spendTodayUsd: number | null;
  lastRunAt: string | null;
  /** Field names the collector itself could not read. */
  unreadFields: string[];
}

export type QmVerdict = "ok" | "problem" | "stale" | "unknown";

/** Freshness wins over content: an old "all fine" is not fine now. */
export function qmVerdict(qm: QmStatus | null | undefined, now: number): QmVerdict {
  if (!qm) return "unknown";
  const age = now - Date.parse(qm.generatedAt);
  if (!Number.isFinite(age) || age > QM_STALE_MS) return "stale";
  if (qm.qmService !== "active" || qm.controlService !== "active" || !qm.healthzOk) return "problem";
  if ((qm.errors24h ?? 0) > 0 || qm.unreadFields.length > 0) return "problem";
  if (qm.spendTodayUsd !== null && qm.spendTodayUsd > QM_SPEND_CAP_USD) return "problem";
  return "ok";
}

export const QM_VERDICT_TEXT: Record<QmVerdict, string> = {
  ok: "QM работи",
  problem: "QM има проблем",
  stale: "Стари данни за QM",
  unknown: "Няма данни за QM",
};
