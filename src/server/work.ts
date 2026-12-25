import "server-only";
import { z } from "zod";
import { scrubDeep } from "./scrub";

const date = z.iso.datetime({ offset: true });
const label = (max: number) => z.string().trim().min(1).max(max).regex(/^[^\p{C}\p{Zl}\p{Zp}]+$/u);
const item = z.object({
  id: z.string().regex(/^#?[a-z0-9][a-z0-9._:-]{0,79}$/i), title: label(160),
  status: z.enum(["in_progress", "in_review", "waiting", "blocked", "ready", "backlog", "done", "cancelled"]),
  owner: label(60).optional(), waitingFor: label(80).optional(),
  lastActivityAt: date.optional(), completedAt: date.optional(),
});
export type Task = z.output<typeof item>;
const source = z.object({
  origin: z.enum(["board", "notify"]), generatedAt: date,
  tasks: z.array(z.unknown()).max(1000), partial: z.boolean().default(false),
});

/** A broken board must not blank the factory feed. An ambiguous task is not an actionable assignment. */
export function readWork(value: unknown, asOf: number) {
  const parsed = source.safeParse(value);
  if (!parsed.success || Date.parse(parsed.data.generatedAt) > asOf + 2000) return null;
  const { origin, generatedAt, tasks } = parsed.data;
  const stamp = Date.parse(generatedAt);
  let partial = origin === "notify" || parsed.data.partial;
  const unique = new Map<string, Task | null>();
  for (const raw of tasks) {
    const result = item.safeParse(raw);
    if (!result.success) {
      partial = true;
      // A conflicting row need not itself be readable to make the ID ambiguous.
      const id = item.shape.id.safeParse((raw as { id?: unknown } | null)?.id);
      if (id.success) unique.set(id.data, null);
      continue;
    }
    const t = scrubDeep(result.data);
    const clock = t.status === "done" ? t.completedAt : t.lastActivityAt;
    if (unique.has(t.id) || (!clock && !["backlog", "ready", "cancelled"].includes(t.status)) || (clock && Date.parse(clock) > stamp)) {
      partial = true;
      unique.set(t.id, null);
    } else unique.set(t.id, t);
  }
  return { origin, generatedAt, partial, tasks: [...unique.values()].filter((v) => v !== null) };
}
export type Work = ReturnType<typeof readWork>;

/** Only the timestamp of a board action counts. A collector poll or generic 'last used' is not progress. */
export function stalled(work: Work, now: number): import("@/lib/briefing").StalledTask[] {
  const hours = 3600_000;
  const rows: import("@/lib/briefing").StalledTask[] = [];
  for (const t of work?.tasks ?? []) {
    if (!t.lastActivityAt || t.completedAt) continue;
    const working = t.status === "in_progress";
    if (!working && !["waiting", "blocked", "in_review"].includes(t.status)) continue;
    if (now - Date.parse(t.lastActivityAt) <= (working ? 2 : 24) * hours) continue;
    rows.push({ id: t.id, title: t.title, owner: t.owner, waitingFor: t.waitingFor,
      since: t.lastActivityAt, state: working ? "working" : "waiting" });
  }
  return rows.sort((a, b) => Date.parse(a.since) - Date.parse(b.since));
}
