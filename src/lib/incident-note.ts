import type { FeedItem, MessageView, NodeView } from "./contract";
import { isOld } from "./message";
import { type Tree, ageText, isArchivedAgent, stateOf, topAncestor } from "./state";

export const where = (tree: Tree, node: NodeView) => {
  const top = topAncestor(tree, node.id);
  return top && top.id !== node.id ? `${top.label}. ` : "";
};

/** A historical recovery is not the current state. Only a later stop of this same node proves another stop. */
export function stopTimeline(node: NodeView, history: FeedItem[], now: number) {
  const stamp = (iso: string) => new Date(iso).toLocaleString("bg-BG", {
    day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Sofia",
  });
  const start = node.stoppedSince;
  const last = history.filter(item => item.nodeId === node.id && item.transition === "recovered" && Date.parse(item.occurredAt) <= now)
    .reduce<string | undefined>((time, item) => !time || Date.parse(time) < Date.parse(item.occurredAt) ? item.occurredAt : time, undefined);
  const stopped = start ? `Спряно от ${stamp(start)}.` : "Без потвърдено начало.";
  const check = `Проверка ${ageText(node.observedAt!, now)}.`;
  if (!last) return `${stopped} ${check}`;
  const order = Date.parse(last) > Date.parse(node.observedAt!) ? "Възстановяването е след проверката. Чакаме нови данни."
    : start && Date.parse(start) > Date.parse(last) ? "След това е отчетено ново спиране."
    : "Часовете не потвърждават ново спиране. Последната проверка отчита спряно състояние.";
  return `${stopped} Последно възстановяване в историята: ${stamp(last)}. ${order} ${check}`;
}

/** Snapshot evidence, not a reconstructed history. Called only with a current map snapshot. */
export function recentObservedStops(nodes: Iterable<NodeView>, now: number): MessageView[] {
  const rows: MessageView[] = [];
  for (const node of nodes) {
    const occurredAt = node.stoppedSince;
    if (!occurredAt || isArchivedAgent(node) || stateOf(node, now) !== "stopped") continue;
    const at = Date.parse(occurredAt);
    if (!(at <= now && at <= Date.parse(node.observedAt ?? "")) || isOld({ occurredAt }, now)) continue;
    rows.push({
      id: `snapshot-stop/${node.id}/${at}`, channel: "diagnostics", level: "info", times: 1,
      nodeId: node.id, occurredAt, title: `${node.label}: отчетено спиране`, source: "Карта и системи",
      body: "Часът е от първото наблюдение на спряното състояние.",
    });
  }
  return rows;
}

export const blockedNote = (tree: Tree, node: NodeView, now: number) => {
  const count = [...tree.byId.values()].filter((n) => n.cause?.root === node.id && stateOf(n, now) === "affected").length;
  const back = node.reminder ? `Напомняне${node.reminder === "changed" ? ", причината е друга" : ""}. ` : "";
  return `${back}${where(tree, node)}${node.blockedReason ?? "Има проблем, без посочена причина."}${count ? ` Засегнати: ${count}.` : ""}`;
};
