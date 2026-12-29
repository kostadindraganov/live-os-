import type { NodeKind, NodeView, SourceHealth } from "./contract";

export type NodeState = "ok" | "blocked" | "affected" | "snoozed" | "stopped" | "unknown" | "not_connected";

/** Discovery runs every 30-60 s. Three missed rounds and we no longer claim to know. */
export const STALE_AFTER_MS = 3 * 60 * 1000;
/** The server refuses anything further ahead than this, so waiting can never make a bad time look fresh. */
export const MAX_CLOCK_SKEW_MS = 2 * 60 * 1000;

/** Only measured calls and sessions. Archestra's general lastUsedAt includes MCP housekeeping. */
export function recentWork(node: { lastWorkAt?: string }, now: number) {
  const age = now - Date.parse(node.lastWorkAt ?? "");
  return age >= 0 && age <= 5 * 60_000;
}

export function stateOf(node: Pick<NodeView, "observedAt" | "state"> & Partial<Pick<NodeView, "kind" | "lastUsedAt" | "lastWorkAt" | "cause" | "snoozedUntil" | "answerCheck" | "power" | "factory" | "catalogOnly" | "active">>, now: number): NodeState {
  if (node.observedAt === null) return "not_connected";
  const age = now - Date.parse(node.observedAt);
  if (age > STALE_AFTER_MS || age < -MAX_CLOCK_SKEW_MS) return "unknown";
  if (node.power === "unknown" && node.state !== "blocked") return "unknown";
  if (node.answerCheck && node.state !== "stopped") {
    const { at, outcome } = node.answerCheck;
    if (!at || Date.parse(at) > now + MAX_CLOCK_SKEW_MS || now - Date.parse(at) > 36 * 3600_000) return "unknown";
    if (node.state === "ok" && outcome !== "answered") return "unknown";
  }
  // A coding gateway being listed is not evidence that its worker is idle, healthy or stopped.
  if (node.factory && node.state === "ok" && node.catalogOnly && !recentWork(node, now)) return "unknown";
  // A script that has never finished a run has proved nothing yet.
  if (node.kind === "script" && node.state === "ok" && !node.lastUsedAt) return "unknown";
  if (node.state === "blocked" && node.cause && now <= node.cause.until) return "affected";
  if (node.state === "blocked" && node.snoozedUntil && now < node.snoozedUntil) return "snoozed";
  return node.state;
}

export const isActive = (node: NodeView, now: number) => node.active && stateOf(node, now) === "ok";

export const STATE_LABEL: Record<NodeState, string> = {
  ok: "Изправно",
  blocked: "Има проблем",
  affected: "Следствие",
  snoozed: "Заглушено",
  stopped: "Спряно",
  unknown: "Неизвестно",
  not_connected: "Не е свързано",
};

/** A fresh gateway with no recent work may be presented as idle, not as a verified healthy worker. */
export function codingIdle(node: NodeView, now: number) {
  const gateway = /^sf-/i.test(node.gatewayName ?? node.label);
  return ((node.kind === "agent" && (node.factory === "codeden" || node.parentId === "factory/codeden" || gateway)) ||
    (node.kind === "client" && gateway)) && node.state === "ok" && !node.issues &&
    !!node.observedAt && !isStale(node.observedAt, now) && Date.parse(node.observedAt) <= now + MAX_CLOCK_SKEW_MS &&
    (!node.power || node.power === "running") && !node.answerCheck && !recentWork(node, now);
}

export const WARNING_LABEL = "С предупреждение";

export function nodeStatusText(node: NodeView, now: number) {
  const state = stateOf(node, now);
  return codingIdle(node, now) ? "В покой" : state === "ok" && (node.issues || node.advisory) ? WARNING_LABEL
    : isActive(node, now) ? ACTIVE_LABEL : STATE_LABEL[state];
}

/** "Изправно" means ready. This means busy right now. */
export const ACTIVE_LABEL = "Работи сега";

export const KIND_LABEL: Record<NodeKind, [one: string, many: string]> = {
  system: ["Система", "Системи"],
  agent: ["Агент", "Агенти"],
  bot: ["Бот", "Ботове"],
  model: ["Модел", "Модели"],
  mcp: ["MCP сървър", "MCP сървъри"],
  client: ["Клиент", "Клиенти"],
  script: ["Скрипт", "Скриптове"],
  service: ["Услуга", "Услуги"],
  host: ["Машина", "Машини"],
  store: ["Хранилище", "Хранилища"],
  skill: ["Скил", "Скилове"],
  other: ["Друго", "Други"],
};

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export const blockedInsideText = (n: number) => `${n} ${n === 1 ? "проблем" : "проблема"} вътре`;
export const stoppedInsideText = (n: number) => `${n} ${n === 1 ? "спряно" : "спрени"} вътре`;

export function ageText(iso: string, now: number): string {
  const seconds = Math.round((now - Date.parse(iso)) / 1000);
  if (seconds < -MAX_CLOCK_SKEW_MS / 1000) return "с грешен час";
  if (seconds < 10) return "току-що";
  if (seconds < 60) return `преди ${seconds} сек`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `преди ${minutes} мин`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `преди ${plural(hours, "час", "часа")}`;
  return `преди ${Math.floor(hours / 24)} дни`;
}

export interface Tree {
  top: NodeView[];
  byId: Map<string, NodeView>;
  children: Map<string, NodeView[]>;
}

export function buildTree(nodes: NodeView[]): Tree {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const children = new Map<string, NodeView[]>();
  const top: NodeView[] = [];
  for (const node of nodes) {
    if (node.parentId === null) top.push(node);
    else children.set(node.parentId, [...(children.get(node.parentId) ?? []), node]);
  }
  return { top, byId, children };
}

export function descendants(tree: Tree, id: string): NodeView[] {
  const direct = tree.children.get(id) ?? [];
  return direct.flatMap((child) => [child, ...descendants(tree, child.id)]);
}

export function topAncestor(tree: Tree, id: string): NodeView | undefined {
  let node = tree.byId.get(id);
  while (node?.parentId) node = tree.byId.get(node.parentId);
  return node;
}

/** MCP servers of Archestra stand on the map themselves. Everything else is inside its system. */
export const isUnit = (node: NodeView) => node.kind === "mcp" && node.parentId === "archestra";

/** The building on the map that stands for this part. */
export function mapAncestor(tree: Tree, id: string): NodeView | undefined {
  let node = tree.byId.get(id);
  while (node?.parentId && !isUnit(node)) node = tree.byId.get(node.parentId);
  return node;
}

/** Placement is independent of health. A parked MCP can also be hidden in settings. */
export function mcpPlacement(tree: Tree, node: NodeView) {
  if (node.mapHidden || (node.garageId && tree.byId.get(node.garageId)?.mapHidden)) return "hidden";
  return node.garageId ? "garage" : "map";
}

/** Stable positions: a change of health or activity never reorders the dock. */
export function dockOrder(tree: Tree): NodeView[] {
  return (tree.children.get("archestra") ?? []).filter((n) => isUnit(n) && mcpPlacement(tree, n) === "map")
    .toSorted((a, b) => a.id.localeCompare(b.id));
}

export const SCOPE_LABEL: Record<string, string> = { org: "Цялата фабрика", team: "Екип", personal: "Лично" };
export const scopeText = (scope: string | undefined) => scope && (Object.hasOwn(SCOPE_LABEL, scope) ? SCOPE_LABEL[scope] : scope);

export const isArchivedAgent = (node: NodeView) => node.kind === "agent" && node.archived === true;

export interface Summary {
  healthy: NodeView[];
  snoozed: NodeView[];
  blocked: NodeView[];
  stopped: NodeView[];
  /** Stops to call out, not deliberately archived agents. */
  stoppedForReview: NodeView[];
  unknown: NodeView[];
  stale: NodeView[];
  unconfirmed: NodeView[];
  notConnected: NodeView[];
  withIssues: NodeView[];
}

export function summarize(nodes: NodeView[], now: number): Summary {
  const pick = (state: NodeState) => nodes.filter((n) => stateOf(n, now) === state);
  const unknown = pick("unknown");
  const ok = pick("ok");
  const stopped = pick("stopped");
  return {
    healthy: ok.filter(n => !n.issues && !n.advisory),
    blocked: pick("blocked"),
    snoozed: pick("snoozed"),
    stopped,
    stoppedForReview: stopped.filter((n) => !isArchivedAgent(n)),
    unknown, // Superset for the combined badge. The two diagnostic buckets below are disjoint.
    stale: unknown.filter((n) => n.observedAt && isStale(n.observedAt, now)),
    unconfirmed: unknown.filter((n) => n.observedAt && !isStale(n.observedAt, now)),
    notConnected: pick("not_connected"),
    withIssues: ok.filter(n => n.issues > 0 || n.advisory),
  };
}

export const isStale = (iso: string, now: number) => now - Date.parse(iso) > STALE_AFTER_MS;

function sourceTrouble(source: SourceHealth, now: number): string | null {
  if (source.state === "failing") return "Източникът не отговаря";
  if (source.state === "invalid") return "Данните от източника не се четат";
  if (source.state === "ok" && source.generatedAt && isStale(source.generatedAt, now)) {
    return "Източникът не праща нови данни";
  }
  return null;
}

/** What is wrong with a source and how old its last good data is, or null when nothing is. */
export function sourceProblem(source: SourceHealth, now: number): string | null {
  const trouble = sourceTrouble(source, now);
  const last = source.generatedAt ? `Последни данни ${ageText(source.generatedAt, now)}.` : "Още няма данни.";
  return trouble && `${trouble}. ${last}`;
}

/** Why the page may not say that all is well, or null when it may. */
export function doubtAbout(source: SourceHealth, now: number, online: boolean): string | null {
  if (!online) return "Няма връзка с Live OS";
  return sourceTrouble(source, now) ?? (source.rejected > 0 ? "Част от данните не се четат" : null);
}

/** One sentence that answers "is everything fine?". It never says yes without fresh, complete data. */
export function verdict(nodes: NodeView[], now: number, doubt: string | null): string {
  const { blocked, snoozed, stoppedForReview: stopped, withIssues, unknown, unconfirmed, notConnected } = summarize(nodes, now);
  if (notConnected.length === nodes.length) return doubt ?? "Още няма свързани системи";
  if (blocked.length > 0) return plural(blocked.length, "проблем", "проблема");
  if (unknown.length > 0) {
    if (unconfirmed.length) return `Неясно състояние: ${unknown.length}`;
    return unknown.length === 1 ? "За 1 нещо няма свежи данни" : `За ${unknown.length} неща няма свежи данни`;
  }
  if (doubt) return doubt;
  if (snoozed.length > 0) return `Заглушени проблеми: ${snoozed.length}`;
  if (withIssues.length || stopped.length) return `С предупреждения: ${withIssues.length}. Спрени: ${stopped.length}.`;
  return notConnected.length > 0 ? "Всичко свързано работи" : "Всичко работи";
}

/** The same answer in one or two words, for the header. Green only when nothing is in doubt. */
export function headline(nodes: NodeView[], now: number, doubt: string | null): { tone: "problem" | "warning" | "doubt" | "fine"; count: number | null; text: string } {
  const { blocked, snoozed, stoppedForReview: stopped, withIssues, unknown, unconfirmed, notConnected } = summarize(nodes, now);
  if (blocked.length > 0) return { tone: "problem", count: blocked.length, text: blocked.length === 1 ? "проблем" : "проблема" };
  if (doubt || notConnected.length === nodes.length) return { tone: "doubt", count: null, text: "Неясно" };
  if (unknown.length > 0) return { tone: "doubt", count: unknown.length, text: unconfirmed.length ? "неясни" : "без данни" };
  // Quiet is not fixed.
  if (snoozed.length > 0) return { tone: "doubt", count: snoozed.length, text: "заглушени" };
  if (withIssues.length) return { tone: "warning", count: withIssues.length, text: withIssues.length === 1 ? "предупреждение" : "предупреждения" };
  if (stopped.length) return { tone: "doubt", count: stopped.length, text: stopped.length === 1 ? "спрян" : "спрени" };
  return { tone: "fine", count: null, text: "Наред" };
}
