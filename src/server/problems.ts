import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import { forbiddenIn } from "@/lib/approvals";
import type { StalledTask } from "@/lib/briefing";
import { SIGHTS, type ActivityView, type NodeView, type SourceHealth, type StatusView } from "@/lib/contract";
import { PROBLEM_KINDS, type Problem, type ProblemRef, type ProblemStatus, type Target } from "@/lib/repair";
import { buildTree, STALE_AFTER_MS, stateOf, topAncestor } from "@/lib/state";
import { judge } from "@/lib/supplies";
import { getActivity, getStatus, getVisitFeed, refreshNow } from "./data";
import { scrub } from "./scrub";
import { stalled } from "./work";

export const refSchema = z.strictObject({
  kind: z.enum(PROBLEM_KINDS), id: z.string().regex(/^#?[a-z0-9][a-z0-9._:/-]{0,119}$/i),
  incident: z.string().regex(/^[a-f0-9]{64}$/).optional(),
});
export type Owner = "Ops Watcher" | "DevOps" | "Jarvis" | "Kostadin";
export interface Incident extends Target {
  title: string; description: string; since: string; owner: Owner; approval: boolean;
  source: string; nodeId?: string; anchor?: string; status: ProblemStatus; severity: Problem["severity"];
}
export interface ProblemFacts {
  status: StatusView;
  activity: ActivityView;
  feed: Awaited<ReturnType<typeof getVisitFeed>>;
}
export async function problemFacts(refresh = false): Promise<ProblemFacts> {
  if (refresh) await refreshNow();
  const [status, activity, feed] = await Promise.all([getStatus(), getActivity(), getVisitFeed()]);
  return { status, activity, feed };
}
const fresh = (stamp: string | null | undefined, now: number) => !!stamp && Date.parse(stamp) <= now && now - Date.parse(stamp) <= STALE_AFTER_MS;
const healthy = (source: SourceHealth, now: number) => source.state === "ok" && !source.rejected && fresh(source.generatedAt, now);
const security = (text: string) => !!forbiddenIn(text) || /security|сигурност|уязвим|изтичане|breach|unauthori[sz]ed|достъп|сертификат|\bcve-|\[скрито\]|(?:stop|спри|спиране).{0,20}(?:agent|агент)/iu.test(text);

/** A display name is never an executable destination. Only these server-owned routes exist. */
function route(node?: NodeView, group?: string): Owner {
  if (node?.kind === "agent" || node?.kind === "bot") return "Jarvis";
  if (node?.kind === "script" || group === "proxmox" || group === "scripts" || group === "ops-scripts") return "DevOps";
  return group === "coolify" ? "Ops Watcher" : "Jarvis";
}
function issue(target: Target, title: string, description: string, since: string, status: ProblemStatus,
  source: string, owner: Owner, nodeId?: string, sensitive = false): Incident {
  const approval = sensitive || nodeId === "vault" || owner === "Kostadin" || security(`${source} ${title} ${description}`);
  return { kind: target.kind, id: target.id, title: scrub(title), description: scrub(description), since, status,
    source: scrub(source), nodeId, owner: approval ? "Kostadin" : owner, approval,
    severity: status === "blocked" ? "blocked" : status === "success" ? "info" : "attention" };
}
export function nodeIncident(n: NodeView, now: number, root = n.parentId ?? n.id): Incident | null {
  const state = stateOf(n, now);
  if (state !== "blocked" && !(state === "ok" && n.issues > 0)) return null;
  const error = n.blockedReason ?? (n.exitCode ? `Код от последното пускане: ${n.exitCode}.`
    : state === "blocked" ? "Системата не е посочила причина." : `Отчетени грешки: ${n.issues}.`);
  return issue({ kind: "node", id: n.id }, n.label, error, n.problemSince ?? n.observedAt!,
    state === "blocked" ? "blocked" : "error", root, route(n, root), n.id);
}
export function taskIncident(t: StalledTask): Incident {
  const description = `Без движение от ${t.since}. ${t.owner ?? "Няма отговорник"}${t.waitingFor ? ` чака ${t.waitingFor}` : ""}.`;
  const owner = t.owner === "DevOps" || t.owner === "Ops Watcher" || t.owner === "Kostadin" ? t.owner : "Jarvis";
  return issue({ kind: "task", id: t.id }, t.title, description, t.since, "error", "Борд", owner);
}

/** Retain existing incident keys for a panel/task across upgrades. No polling timestamp in a sight key. */
export function fingerprint(r: Incident) {
  const key = r.kind === "node" || r.kind === "task" ? [r.kind, r.id, r.since, r.description]
    : r.kind === "supply" && r.anchor ? [r.kind, r.id, r.source, r.anchor]
    : [r.kind, r.id, r.anchor ?? r.since, r.status, r.source, r.nodeId, r.title, r.description];
  return createHash("sha256").update(JSON.stringify(key)).digest("hex");
}

/** Only recognized, current facts may be acted on. Historical or incomplete facts can still be explained as such. */
export function resolveProblem(ref: ProblemRef, facts: ProblemFacts, now = Date.now()) {
  const { status, feed, activity } = facts;
  const tree = buildTree(status.nodes);
  const valid = healthy(status.source, now);
  const primary = (n: NodeView) => stateOf(n, now) === "affected" && n.cause ? tree.byId.get(n.cause.root) : n;
  const nodeIssue = (n: NodeView) => nodeIncident(n, now, topAncestor(tree, n.id)?.id);
  const observed = (r: Incident, actionable: boolean, stable?: string) => {
    const incident = fingerprint({ ...r, anchor: stable });
    if (ref.incident && ref.incident !== incident) return null;
    const repairable = status.mode === "live" && actionable && r.status !== "success" && r.status !== "unknown" && Date.parse(r.since) <= now;
    const problem: Problem = { kind: ref.kind, id: ref.id, incident, source: r.source, nodeId: r.nodeId,
      title: r.title, error: r.description, at: r.since, severity: r.severity, status: r.status, owner: r.owner, approval: r.approval, repairable };
    return { problem, issue: repairable ? { ...r, anchor: stable } : null };
  };
  switch (ref.kind) {
    case "node": {
      const selected = tree.byId.get(ref.id);
      const n = selected && primary(selected);
      if (!n) return null;
      const actual = nodeIssue(n);
      if (actual) return observed(actual, valid);
      if (stateOf(n, now) !== "unknown" || !n.observedAt) return null;
      return observed(issue(ref, n.label, fresh(n.observedAt, now) ? "Има скорошна проверка, но състоянието не е потвърдено." : "Няма потвърдени свежи данни.", n.observedAt, "unknown", n.parentId ?? n.id, "Jarvis", n.id), false);
    }
    case "task": {
      const task = stalled(feed.work, now).find((t) => t.id === ref.id);
      if (!task) return null;
      return observed(taskIncident(task), healthy(feed.source, now) && feed.work?.origin === "board" &&
        !feed.work.partial && fresh(feed.work.generatedAt, now));
    }
    case "event": {
      const e = activity.events.find((row) => row.id === ref.id);
      if (!e) return null;
      const n = e.nodeId ? tree.byId.get(e.nodeId) : undefined;
      const sight = activity.sights?.find((s) => s.id === e.from);
      const result = e.status ?? "unknown";
      const error = e.why || e.what;
      const source = e.from === "guardrails" ? "Archestra · Guardrails" : "Archestra · MCP";
      const r = issue(ref, e.what, error, e.at, result, !n && e.who ? `${source} · ${e.who}` : source,
        route(n, n && topAncestor(tree, n.id)?.id), n?.id, e.from === "guardrails" || e.result === "blocked");
      return observed(r, valid && healthy(activity.source, now) && !activity.rejected && !!sight &&
        (sight.state === "ok" || sight.state === "own") && fresh(sight.readAt, now));
    }
    case "feed": {
      const m = feed.items.find((row) => row.id === ref.id);
      if (!m || m.approvalNotice) return null; // Never turn a request for permission into a repair.
      const n = m.nodeId ? tree.byId.get(m.nodeId) : undefined;
      const available = healthy(feed.source, now) && !feed.items.some((i) => i.id.startsWith("collector/notify-") && m.id.startsWith("notify/"));
      // An outage is announced on the third miss. Its map key starts at the first miss.
      // Code 10 is an attention change, not a blocked transition. History must not start a new repair.
      const scriptAlert = m.channel === "scripts" && m.id.startsWith("change/") && !m.transition && m.level === "attention";
      const outage = m.id.startsWith("collector/") && m.channel === "alerts" && m.body && m.body === n?.blockedReason;
      const linked = scriptAlert ? n?.exitCode === 10 : (m.transition === "problem" || outage) && n?.state === "blocked";
      if (linked && n?.problemSince && m.level !== "info" && Date.parse(n.problemSince) <= Date.parse(m.occurredAt)) {
        const root = primary(n);
        const current = root && nodeIssue(root);
        if (current) return observed(current, available && valid);
      }
      const result = m.transition === "recovered" || m.level === "info" ? "success" : m.level === "blocked" ? "blocked" : "suspicious";
      const group = n ? topAncestor(tree, n.id)?.id : m.channel === "scripts" ? "scripts" : m.source.toLowerCase();
      return observed(issue(ref, m.title, m.body || m.title, m.occurredAt, result, m.source, route(n, group), n?.id),
        available && !m.transition && !scriptAlert && !outage && (!m.nodeId || (!!n && valid && stateOf(n, now) !== "stopped")));
    }
    case "supply": {
      const row = status.supplies?.rows.find((s) => s.id === ref.id);
      if (!row || (!row.checkedAt && !status.source.generatedAt)) return null;
      const { tone, old, text } = judge(row, now);
      if (tone === "fine") return null;
      const result = tone === "unread" ? "unknown" : tone === "soon" ? "suspicious" : "error";
      const error = row.expiresAt ? `${text}. Срок: ${row.expiresAt}` : text;
      return observed(issue(ref, row.label, error, row.checkedAt ?? status.source.generatedAt!, result, row.source, "Kostadin"),
        valid && !old && !status.supplies?.rejected, row.expiresAt);
    }
    case "sight": {
      const at = activity.source.generatedAt;
      if (!at || !SIGHTS.some((id) => id === ref.id)) return null;
      const s = activity.sights?.find((item) => item.id === ref.id);
      // #28 separates a successful read from the visibility it proves. Match the gaps shown by #32.
      const unknown = (message: string) => observed(issue(ref, `Archestra · ${ref.id}`, message, s?.readAt ?? at,
        "unknown", "Archestra", "Jarvis", "archestra"), false, "unverified");
      if (!s) return activity.source.state === "ok" ? unknown("В снимката липсват данни за този източник.") : null;
      if (s.state === "pending") return null;
      const log = s.id === "actions" || s.id === "guardrails";
      if (s.state === "ok") {
        if (!s.readAt) return null;
        if (!fresh(s.readAt, now)) return unknown("Няма потвърдени свежи данни.");
        if (!log || s.scope === "admin") return null;
        if (s.scope !== "own") return unknown("Дневникът се чете, но не е потвърдено дали обхваща всички агенти.");
      }
      const state = s.state === "ok" ? "own" : s.state;
      const denied = state === "denied" || state === "own";
      const message = { own: "Виждат се само собствените записи.", denied: "Отказан достъп до източника.",
        unreadable: "Отговорът от източника не се чете.", unreachable: "Източникът не отговаря." }[state];
      return observed(issue(ref, `Archestra · ${s.id}`, message, at, denied ? "blocked" : "error",
        "Archestra", "Jarvis", "archestra", denied), healthy(activity.source, now) && !activity.rejected &&
        (state !== "own" || fresh(s.readAt, now)), state === "own" ? "own" : s.readAt ?? "first-read");
    }
  }
}
