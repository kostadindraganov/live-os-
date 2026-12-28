import type { NodeView } from "./contract";
import { STATE_LABEL, ageText, isStale, stateOf } from "./state";

/** How the last run of a script ended, in words. */
export function runText(node: NodeView, now: number): string {
  const state = stateOf(node, now);
  if (state === "blocked" && node.exitCode) return `Грешка, код ${node.exitCode}`;
  if (state !== "ok") return STATE_LABEL[state];
  if (node.exitCode === 10) return "Откри проблем";
  if (node.issues > 0) return "Работи с дребни грешки";
  return node.exitCode === 0 ? "Мина успешно" : STATE_LABEL.ok;
}

export function untilText(iso: string, now: number): string {
  const ahead = Date.parse(iso) - now;
  if (ahead < 0) return `Очаквано ${ageText(iso, now)} · няма нов час`;
  if (ahead < 60_000) return "всеки момент";
  // The same words as for ages, turned forward.
  return ageText(new Date(now - ahead).toISOString(), now).replace("преди", "след");
}

export function nextRunText(node: NodeView, now: number) {
  if (node.kind !== "script") return;
  if (!node.observedAt || isStale(node.observedAt, now)) return "Няма актуален график";
  return node.nextRunAt ? untilText(node.nextRunAt, now) : "Няма потвърден час";
}

/** What needs attention first, then by name. */
export function scriptsOf(nodes: NodeView[], now: number): { trouble: NodeView[]; fine: NodeView[] } {
  const rank = (n: NodeView) => ({ blocked: 0, affected: 1, snoozed: 1, stopped: 1, unknown: 2, not_connected: 3, ok: n.issues > 0 ? 1 : 4 })[stateOf(n, now)];
  const scripts = nodes.filter((n) => n.kind === "script")
    .toSorted((a, b) => rank(a) - rank(b) || a.label.localeCompare(b.label, "bg"));
  return { trouble: scripts.filter((n) => rank(n) < 4), fine: scripts.filter((n) => rank(n) === 4) };
}
