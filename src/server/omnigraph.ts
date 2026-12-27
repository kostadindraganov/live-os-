import { z } from "zod";
import { daysBefore, graphDay, GRAPHS, GRAPH_STALE, type GraphStats } from "@/lib/omnigraph";
import { MAX_CLOCK_SKEW_MS } from "@/lib/state";
import { storageName } from "./storage-name";

const time = z.iso.datetime({ offset: true });
const count = z.int().nonnegative();
const label = z.string().refine((v) => storageName(v) === v);
const totals = z.object({ nodes: count, edges: count });
const series = totals.extend({ day: z.iso.date() });
const receipt = z.object({ today: count, week: count, partialToday: z.literal(true).optional(), partialWeek: z.literal(true).optional(),
  last: z.object({ at: time, by: label.optional().catch(undefined) }).optional() });
const basic = z.object({ id: z.enum(GRAPHS), counts: totals.optional() });
const details = z.object({
  types: z.array(z.object({ kind: z.enum(["node", "edge"]), name: label, count })).max(80).optional().catch(undefined),
  days: z.array(series).max(8).optional().catch(undefined), writes: receipt.optional().catch(undefined),
});
const header = z.object({ checkedAt: time, responseMs: count, graphs: z.array(z.unknown()).max(4) });

/** Never forward raw data from a snapshot. Even an over-generous sender cannot supply a private graph's types or log. */
export function readGraphStats(raw: unknown, latest: number): GraphStats | null {
  const read = header.safeParse(raw);
  if (!read.success) return null;
  const { checkedAt, responseMs, graphs } = read.data;
  const at = Date.parse(checkedAt);
  if (at > latest + MAX_CLOCK_SKEW_MS || latest - at > GRAPH_STALE) return null;
  const day = graphDay(at);
  const records = graphs.map((row) => ({ basic: basic.safeParse(row).data, row }));
  const safe = GRAPHS.map((id) => {
    const found = records.filter((r) => r.basic?.id === id);
    const only = found.length === 1 ? found[0] : undefined;
    if (!only?.basic?.counts) return { id };
    if (id === "brain") return only.basic;
    const { types, days, writes } = details.parse(only.row);
    const points = days?.every((p, i) => p.day <= day && p.day >= daysBefore(day, 7) && (!i || days[i - 1]!.day < p.day)) ? days : undefined;
    const valid = writes && writes.week >= writes.today && (!writes.last || Date.parse(writes.last.at) <= at + MAX_CLOCK_SKEW_MS);
    return { ...only.basic, types, days: points, writes: valid ? writes : undefined };
  });
  return safe.some((r) => r.counts) ? { checkedAt, responseMs, graphs: safe } : null;
}
