import "server-only";
import { isWaiting, type ApprovalsView } from "@/lib/approvals";
import type { Briefing, BriefGroup, BriefRow } from "@/lib/briefing";
import type { FeedItem, SourceHealth, StatusView } from "@/lib/contract";
import { STALE_AFTER_MS, summarize } from "@/lib/state";
import { getApprovals } from "./approvals";
import { getVisitFeed, getStatus } from "./data";
import { db } from "./db";
import { env } from "./env";
import { visits } from "./visits";
import { stalled, type Work } from "./work";

interface BriefInput {
  visit: ReturnType<typeof visits>;
  status: StatusView;
  feed: { items: FeedItem[]; source: SourceHealth; work: Work };
  approvals: ApprovalsView;
}

const fresh = (stamp: string | null, now: number) => stamp !== null && Date.parse(stamp) <= now && now - Date.parse(stamp) <= STALE_AFTER_MS;
const usable = (source: SourceHealth, now: number) => source.state === "ok" && fresh(source.generatedAt, now);

export function makeBriefing({ visit, status, feed, approvals }: BriefInput, now: number): Briefing {
  const { since, opened } = visit;
  const between = (at: string) => since !== null && opened !== null && Date.parse(at) > since && Date.parse(at) <= opened;
  const groups: BriefGroup[] = [];
  const missing: string[] = [];
  const row = (item: FeedItem): BriefRow => ({ label: item.title, time: item.occurredAt, nodeId: item.nodeId });
  const feedOk = usable(feed.source, now);
  const behind = (stamp: string | null) => since !== null && opened !== null && stamp !== null && Date.parse(stamp) < opened;
  const historyLimited = !!feed.source.rejected || feed.items.length >= 1000 || behind(feed.source.generatedAt);
  const events = feedOk ? feed.items.filter((i) => between(i.occurredAt)) : [];
  // Suppress only a recorded consequence whose cause is in this very observation. Never use today's graph.
  const roots = (items: FeedItem[]) => {
    const seen = new Set(items.filter((i) => !i.causeId && i.nodeId).map((i) => `${i.nodeId}|${i.occurredAt}`));
    return items.filter((i) => !i.causeId || !seen.has(`${i.causeId}|${i.occurredAt}`));
  };
  const problems = roots(events.filter((i) => i.transition === "problem" || (i.level === "blocked" && i.transition !== "recovered")));
  const recovered = roots(events.filter((i) => i.transition === "recovered"));
  if (!feedOk) missing.push("Промените не се четат.");
  else if (behind(feed.source.generatedAt)) missing.push("Промените още не обхващат края на периода.");
  else if (historyLimited) missing.push("Част от историята може да липсва.");
  if (problems.length) groups.push({ title: "Нови проблеми", limited: historyLimited, rows: problems.map(row), path: "/channels/diagnostics" });

  const waiting = usable(approvals.source, now) ? approvals.items.filter((i) => isWaiting(i, now)) : [];
  if (!usable(approvals.source, now)) missing.push("Одобренията не се четат.");
  else if (approvals.source.rejected) missing.push("Част от заявките не се четат.");
  if (waiting.length) groups.push({ title: "Чакат одобрение сега", path: "/approvals", limited: approvals.source.rejected > 0,
    rows: waiting.map((i) => ({ label: `${i.agent} · ${i.task.title}`, time: i.requestedAt })) });

  // A visit is an interval, not a filter on current critical incidents. Count the same roots as Диагностика.
  const checked = usable(status.source, now) && status.nodes.some(n => fresh(n.observedAt, now));
  const summary = checked ? summarize(status.nodes, now) : null;
  const limited = !!status.source.rejected;
  const diagnosis = summary ? { at: status.source.generatedAt!, healthy: summary.healthy.length, critical: summary.blocked.length, limited,
    unconfirmed: summary.unconfirmed.length, stale: summary.stale.length, stopped: summary.stopped.length } : null;
  const person = (n: StatusView["nodes"][number]) => n.kind === "agent" || n.kind === "bot";
  if (!summary) missing.push("Няма свежи данни за състоянието на системите.");
  else {
    if (limited) missing.push("Част от системите не се четат.");
    if (summary.unknown.some(person)) missing.push("Има непрочетени данни за агентите.");
    for (const agent of [false, true]) {
      const rows = summary.blocked.filter(n => person(n) === agent).map(n => ({ label: n.label, nodeId: n.id, time: n.observedAt! }));
      if (rows.length) groups.push({ title: agent ? "Блокирани агенти сега" : "Други критични проблеми сега", limited, rows });
    }
  }
  if (recovered.length) groups.push({ title: "Оправени проблеми", limited: historyLimited, rows: recovered.map(row), path: "/channels/diagnostics" });

  const work = feedOk && feed.work && fresh(feed.work.generatedAt, now) ? feed.work : null;
  if (!work) missing.push("Бордът не се чете.");
  else if (work.partial) missing.push(work.origin === "notify" ? "Бордът не се чете. Показани са само данни от Notify." : "Част от задачите не се четат.");
  if (work && behind(work.generatedAt)) missing.push("Бордът още не обхваща края на периода.");
  const done = work?.tasks.filter((t) => t.status === "done" && t.completedAt && between(t.completedAt)) ?? [];
  if (done.length) groups.push({ title: "Завършени задачи", limited: work!.partial || behind(work!.generatedAt), rows: done.map((t) => ({ label: `${t.id} · ${t.title}`, time: t.completedAt! })) });
  const first = groups[0];
  const lead = !problems.length && diagnosis?.critical ? `Критични сега: ${limited ? "поне " : ""}${diagnosis.critical}`
    : first ? `${first.title}: ${first.limited ? "поне " : ""}${first.rows.length}`
    : since === null ? "Първо влизане" : missing.length ? "Непълни данни" : "Нищо ново";
  return { since, opened, at: now, lead, groups, missing, diagnosis,
    sources: { changes: feed.source.generatedAt, approvals: approvals.source.generatedAt, board: feed.work?.generatedAt ?? null },
    work: work && { at: work.generatedAt, origin: work.origin, partial: work.partial, rows: stalled(work, now) } };
}

export async function getBriefing() {
  const mode = env().LIVEOS_DATA_MODE;
  if (mode !== "live") return null; // Demo traffic is never personal history.
  const visit = visits(db(), mode);
  const [status, feed, approvals] = await Promise.all([getStatus(), getVisitFeed(), getApprovals()]);
  return makeBriefing({ visit, status, feed, approvals }, Date.now());
}
