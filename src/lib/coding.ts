import type { NodeView } from "./contract";
import { ACTIVE_LABEL, STATE_LABEL, codingIdle, isStale, recentWork, stateOf, type NodeState, type Tree } from "./state";

/** A reported busy worker is not a pulse. Only a measured change of lastUsedAt drives the roads. */
export function codingStatus(node: NodeView, now: number) {
  const seen = stateOf(node, now);
  const state: NodeState = seen === "not_connected" ? "unknown" : seen === "ok" && node.issues ? "blocked" : seen;
  const working = state === "ok" && !node.garageId && recentWork(node, now);
  // A listed gateway may look idle to codingIdle, but the member says the same as the header counter: unconfirmed.
  const unconfirmed = seen === "unknown" && !isStale(node.observedAt!, now); // never seen is not_connected
  const label = unconfirmed ? "Непотвърден" : codingIdle(node, now) ? "В покой" : state === "blocked" ? "Грешка" : state === "stopped" ? "Спрян" : state !== "ok" ? STATE_LABEL[state]
    : working ? ACTIVE_LABEL : "Свободен";
  const rank = state === "blocked" ? 0 : state === "affected" || state === "snoozed" ? 1 : working ? 2 : 3;
  const at = node.problemSince ?? node.stoppedSince ?? node.lastWorkAt;
  return { node, state, unconfirmed, working, label, rank, priority: rank < 3, at: at ? Date.parse(at) : 0 };
}

/** The only roll-up, shared by both maps, the garage and the searchable roster. Never create a second incident. */
export function factoryView(tree: Tree, node: NodeView, now: number, mapOnly = false) {
  if (!node.factory || node.kind !== "system") return;
  const agents = (tree.children.get(node.id) ?? []).filter((n) => n.kind === "agent");
  const members = agents.filter((n) => !mapOnly || !n.mapHidden)
    .map((n) => codingStatus(n, now))
    .sort((a, b) => a.rank - b.rank || b.at - a.at || a.node.label.localeCompare(b.node.label, "bg", { numeric: true }) || a.node.id.localeCompare(b.node.id));
  const total = members.length;
  // Nobody left to show is a choice of his, not missing data.
  const hidden = !total && agents.length;
  const count = (state: NodeState) => members.filter((m) => m.state === state).length;
  const problems = count("blocked");
  const unconfirmed = members.filter((m) => m.unconfirmed).length;
  const own = stateOf(node, now);
  const worst = (["blocked", "affected", "snoozed", "unknown"] as const).find((s) => count(s));
  const state: NodeState = own === "unknown" && problems ? "blocked" : own !== "ok" ? own : worst ?? (total || hidden ? "ok" : "unknown");
  const stopped = count("stopped");
  const mark: NodeState = state === "ok" && stopped ? "stopped" : state;
  const activeCount = members.filter((m) => m.working).length;
  const working = mark === "ok" && activeCount > 0;
  const label = problems ? `${problems} от ${total} с грешка` : state === "stopped" ? "Спряна"
    : state === "ok" && hidden ? `Скрити: ${hidden}`
    : state !== "ok" ? (state === "unknown" && unconfirmed ? `Непотвърдени: ${unconfirmed}` : STATE_LABEL[state])
    : stopped ? `Спрени: ${stopped}` : working ? ACTIVE_LABEL : node.id === "factory/codeden" && unconfirmed ? `Непотвърдени: ${unconfirmed}` : node.id === "factory/codeden" ? "В покой" : total === 1 ? "Свободен" : "Свободни";
  return { node, members, total, activeCount, problems, state, mark, working, label, unconfirmed };
}

export type FactoryView = NonNullable<ReturnType<typeof factoryView>>;
