import { z } from "zod";
import type { QmStatus } from "@/lib/qm";
import { MAX_CLOCK_SKEW_MS } from "@/lib/state";

const time = z.iso.datetime({ offset: true });
const count = z.int().nonnegative().nullable().catch(null);
const service = z.enum(["active", "inactive", "failed", "unknown"]).catch("unknown");

const doc = z.object({
  generated_at: time,
  qm_service: service,
  control_service: service,
  healthz: z.object({ ok: z.boolean().catch(false) }).catch({ ok: false }),
  counts: z.object({
    personas: count, crons_enabled: count, webhooks_enabled: count,
    approvals_pending: count, skills: count,
  }).catch({ personas: null, crons_enabled: null, webhooks_enabled: null, approvals_pending: null, skills: null }),
  runs: z.object({ running: count, done_24h: count }).catch({ running: null, done_24h: null }),
  errors_24h: count,
  spend_today_usd: z.number().nonnegative().nullable().catch(null),
  last_run_at: time.nullable().catch(null),
  errors: z.array(z.object({ field: z.string().max(60) })).max(20).catch([]),
});

const envelope = z.object({
  file: z.enum(["ok", "missing", "unreadable"]).catch("unreadable"),
  rows: z.array(z.unknown()).max(1).catch([]),
});

/**
 * undefined: the collector does not send QM yet. null: it sends something
 * unreadable, or the facts file is missing — the panel says "unknown",
 * never healthy. Stale documents are kept and labelled by age in the UI;
 * only a document from the future (beyond clock skew) is refused.
 */
export function readQm(raw: unknown, latest: number): QmStatus | null | undefined {
  if (raw === undefined) return undefined;
  const read = envelope.safeParse(raw);
  if (!read.success || read.data.file !== "ok" || read.data.rows.length !== 1) return null;
  const parsed = doc.safeParse(read.data.rows[0]);
  if (!parsed.success) return null;
  const d = parsed.data;
  if (Date.parse(d.generated_at) > latest + MAX_CLOCK_SKEW_MS) return null;
  return {
    generatedAt: d.generated_at,
    qmService: d.qm_service,
    controlService: d.control_service,
    healthzOk: d.healthz.ok,
    personas: d.counts.personas,
    cronsEnabled: d.counts.crons_enabled,
    webhooksEnabled: d.counts.webhooks_enabled,
    approvalsPending: d.counts.approvals_pending,
    skills: d.counts.skills,
    runsRunning: d.runs.running,
    runsDone24h: d.runs.done_24h,
    errors24h: d.errors_24h,
    spendTodayUsd: d.spend_today_usd,
    lastRunAt: d.last_run_at,
    unreadFields: d.errors.map((e) => e.field),
  };
}
