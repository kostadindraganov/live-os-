import "server-only";
import { z } from "zod";
import { Id } from "@/lib/contract";
import { BOTS, CORE, type Audit, type Rating } from "@/lib/scores";
import { publicId, scrub } from "./scrub";

const stamp = z.iso.datetime({ offset: true });
const report = z.object({
  version: z.literal(1), source: z.literal("audit-agent"), table: z.literal("evolution_scores"), auditedAt: stamp,
  previousAudits: z.array(stamp).max(8).default([]).catch([]), entries: z.array(z.unknown()).min(1).max(512),
});
const mark = z.number().min(0).max(10).refine((n) => Number(n.toFixed(2)) === n);
const text = (max: number) => z.string().trim().min(1).max(max).regex(/^[^\p{C}\p{Zl}\p{Zp}]+$/u).transform(scrub);
const subject = z.enum([...CORE, ...BOTS, "agent"]);
const row = z.object({
  subject, nodeId: Id.optional(), score: mark, scriptScore: mark.optional(), ceiling: mark.optional(), auditedAt: stamp.optional(),
  basis: text(240).optional(), factors: z.array(z.object({ label: text(60), score: mark })).max(8).optional(),
});

/** A new report replaces the entire old report. Do not fill blanks from other dates, telemetry or names. */
export function readRatings(raw: unknown, asOf: number): Audit | null | undefined {
  if (raw === undefined) return undefined;
  const parsed = report.safeParse(raw);
  if (!parsed.success || Date.parse(parsed.data.auditedAt) > asOf) return null;
  const { auditedAt, entries, previousAudits } = parsed.data;
  // Only two measured consecutive intervals justify a ten-day exception, not a single missed write.
  const current = Date.parse(auditedAt);
  const dates = [current, ...new Set(previousAudits.map((iso) => Date.parse(iso)).filter((n) => n < current).sort((a, b) => b - a))];
  const cadenceVerified = dates.length >= 3;
  const tenDays = cadenceVerified && [1, 2].every((i) => Math.abs((dates[i - 1]! - dates[i]!) / 3600_000 - 240) <= 24);
  const out: Audit = { auditedAt, cadenceVerified, staleAfterHours: tenDays ? 264 : 96, partial: false, scores: {}, agents: [] };
  const unique = new Map<string, z.output<typeof row> | null>();
  for (const value of entries) {
    const r = row.safeParse(value);
    const who = subject.safeParse((value as { subject?: unknown } | null)?.subject);
    if (!who.success) { out.partial = true; continue; }
    const id = Id.safeParse((value as { nodeId?: unknown }).nodeId);
    const key = who.data === "agent" ? id.success && `agent:${id.data}` : who.data;
    if (!key) { out.partial = true; continue; }
    if (!r.success || unique.has(key) || (r.data.auditedAt && r.data.auditedAt !== auditedAt) ||
        (r.data.scriptScore !== undefined && r.data.score > r.data.scriptScore) ||
        (r.data.ceiling !== undefined && r.data.score > r.data.ceiling) ||
        (who.data !== "agent" && r.data.nodeId !== undefined)) {
      unique.set(key, null); out.partial = true;
    } else unique.set(key, r.data);
  }
  for (const r of unique.values()) {
    if (!r) continue;
    const value: Rating = { score: r.score, scriptScore: r.scriptScore, ceiling: r.ceiling, basis: r.basis, factors: r.factors };
    if (r.subject === "agent") out.agents.push({ ...value, nodeId: publicId(r.nodeId!) });
    else out.scores[r.subject] = value;
  }
  return out.agents.length || Object.keys(out.scores).length ? out : null;
}
