import type { Config, Target } from "./config.mts";
import { ReadError, getJson, parse, request } from "./http.mts";

/** One row of the status document, see docs/DATA-CONTRACT.md. The poller adds observedAt. */
export interface Row {
  id: string;
  parentId?: string;
  label?: string;
  kind?: "agent" | "mcp" | "model" | "service" | "store" | "client" | "script" | "system";
  state: "ok" | "blocked";
  active?: boolean;
  issues?: number;
  blockedReason?: string;
  about?: string;
  toolsCount?: number;
  scope?: string;
  lastUsedAt?: string;
}
export interface Link { from: string; to: string; active: boolean }
export interface Item {
  id: string;
  channel: "alerts" | "reports" | "learning";
  level: "info" | "attention" | "blocked";
  title: string;
  body?: string;
  source: string;
  occurredAt: string;
}
export interface Reading { rows: Row[]; links?: Link[]; items?: Item[] }

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const list = (v: unknown, what: string): Json[] => {
  if (!Array.isArray(v)) throw new ReadError("unreadable", `${what} is not a list`);
  return v.filter(isObject);
};
const text = (v: unknown, max: number) => {
  const clean = typeof v === "string" ? v.trim() : "";
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean || undefined;
};
const count = (v: unknown) => (Number.isInteger(v) && (v as number) >= 0 ? (v as number) : undefined);
const time = (v: unknown) => {
  if (typeof v !== "string" && typeof v !== "number") return undefined;
  const date = new Date(typeof v === "number" && v < 1e11 ? v * 1000 : v);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
};
const idPart = (v: unknown) => (typeof v === "string" && /^[a-z0-9][a-z0-9._:-]{0,79}$/i.test(v) ? v : undefined);
const scope = (v: unknown) => (v === "org" || v === "team" || v === "personal" ? v : undefined);

/** Every row passes here: no usable id or name means no row, never an invented one. */
function row(parentId: string, group: string, id: unknown, label: unknown, rest: Omit<Row, "id" | "parentId" | "label">): Row[] {
  const [part, name] = [idPart(id), text(label, 60)];
  return part && name ? [{ id: `${parentId}/${group}/${part}`, parentId, label: name, ...rest }] : [];
}

/* ---------- Archestra ---------- */
// Only the fields named below are taken. The answers also hold prompts, e-mails and settings.

const archestraHeaders = (t: Target) => ({ Authorization: t.key }); // its management API takes no "Bearer"

export async function archestraAgents(t: Target): Promise<Reading> {
  const rows: Row[] = [];
  for (let offset = 0; offset < 2000; offset += 100) {
    const query = `agentTypes=agent,mcp_gateway&includeTools=false&limit=100&offset=${offset}&sortBy=name&sortDirection=asc`;
    const page = await getJson(`${t.url}/api/agents?${query}`, archestraHeaders(t));
    if (!isObject(page) || !isObject(page.pagination)) throw new ReadError("unreadable", "agents page has another shape");
    for (const a of list(page.data, "agents")) {
      const gateway = a.agentType === "mcp_gateway";
      rows.push(...row("archestra", gateway ? "gateway" : "agent", a.id, a.name, {
        kind: gateway ? "service" : "agent",
        state: "ok",
        about: gateway ? "Врата, през която клиентите стигат до инструментите." : undefined,
        toolsCount: count(a.toolsCount),
        scope: scope(a.scope),
        lastUsedAt: time(a.lastUsedAt),
      }));
    }
    if (page.pagination.hasNext !== true) break;
  }
  return { rows };
}

/** A tool server named after a known system is the real connection to it. */
const LEADS_TO: [RegExp, string][] = [
  [/hindsight|\bbrain\b/i, "brain"], [/9 ?router/i, "ninerouter"], [/nocodb|\bregister\b/i, "register"],
  [/corpus|duckdb/i, "corpus"], [/omnigraph/i, "omnigraph"], [/baalda/i, "baalda"], [/trueforge/i, "trueforge"],
  [/coolify/i, "coolify"], [/proxmox/i, "proxmox"], [/openmausbot/i, "openmausbot"],
];

export async function archestraMcp(t: Target): Promise<Reading> {
  const [catalog, installed] = await Promise.all([
    getJson(`${t.url}/api/internal_mcp_catalog`, archestraHeaders(t)),
    getJson(`${t.url}/api/mcp_server`, archestraHeaders(t)),
  ]);
  const installs = Map.groupBy(list(installed, "installed servers"), (s) => s.catalogId);
  const rows: Row[] = [];
  const links: Link[] = [];
  for (const item of list(catalog, "catalog")) {
    const copies = installs.get(item.id) ?? [];
    // In the catalog but never installed: nothing runs, so there is nothing to report.
    if (copies.length === 0 && item.serverType !== "builtin") continue;
    const failed = copies.filter((s) => s.localInstallationStatus === "error");
    const locked = copies.filter((s) => s.localInstallationStatus !== "error" && typeof s.oauthRefreshError === "string");
    const broken = failed.length + locked.length;
    const stopped = copies.length > 0 && broken === copies.length;
    const lastUsedAt = copies.map((s) => time(s.lastUsedAt)).filter((v) => v !== undefined).sort().at(-1);
    const made = row("archestra", "mcp", item.id, item.name, {
      kind: "mcp",
      state: stopped ? "blocked" : "ok",
      blockedReason: !stopped ? undefined : failed.length > 0 ? "Инсталацията завърши с грешка. Подробностите са в Archestra." : "Достъпът до услугата е изтекъл. Трябва нов вход в Archestra.",
      issues: stopped ? 0 : broken + copies.filter((s) => s.reinstallRequired === true).length,
      toolsCount: count(item.toolCount),
      scope: scope(item.scope),
      lastUsedAt,
    });
    rows.push(...made);
    const to = LEADS_TO.find(([pattern]) => pattern.test(String(item.name).replace(/[_-]/g, " ")))?.[1];
    if (made[0] && to && !links.some((l) => l.to === to)) links.push({ from: made[0].id, to, active: false });
  }
  return { rows, links };
}

/* ---------- 9Router ---------- */

/** The list shows what can be asked for, not whether a model answers. The rows say so. */
export async function ninerouter(t: Target): Promise<Reading> {
  const answer = await getJson(`${t.url}/v1/models`, { Authorization: `Bearer ${t.key}` });
  const models = list(isObject(answer) ? answer.data : undefined, "models");
  if (models.length === 0) throw new ReadError("unreadable", "the list of models is empty");
  const rows = models.filter((m) => m.owned_by === "combo").flatMap((m) => row("ninerouter", "combo", m.id, m.id, {
    kind: "model", state: "ok", about: "Комбинация от модели. Тук се вижда, че е настроена, не дали всеки модел отговаря.",
  }));
  // Hundreds of single models would bury the map, so they are counted by provider.
  const providers = Map.groupBy(models.filter((m) => m.owned_by !== "combo"), (m) => String(m.owned_by ?? ""));
  for (const [name, own] of providers) {
    rows.push(...row("ninerouter", "provider", name, name, {
      kind: "model", state: "ok", about: `Доставчик. Модели в списъка: ${own.length}. Не проверяваме дали всеки отговаря.`,
    }));
  }
  return { rows };
}

/* ---------- Coolify ---------- */

const COOLIFY: Record<string, Pick<Row, "state" | "blockedReason" | "issues">> = {
  running: { state: "ok" },
  starting: { state: "ok", issues: 1 },
  restarting: { state: "ok", issues: 1 },
  degraded: { state: "blocked", blockedReason: "Част от него не работи." },
  exited: { state: "blocked", blockedReason: "Не работи. Контейнерът е спрян." },
  paused: { state: "blocked", blockedReason: "На пауза." },
  dead: { state: "blocked", blockedReason: "Не работи. Контейнерът се е сринал." },
};

export async function coolify(t: Target): Promise<Reading> {
  const answer = await getJson(`${t.url}/api/v1/resources`, { Authorization: `Bearer ${t.key}` });
  const rows = list(answer, "resources").flatMap((r) => {
    const [status = "", health = ""] = String(r.status ?? "").split(":");
    const known = Object.hasOwn(COOLIFY, status) ? COOLIFY[status] : undefined;
    if (!known) return []; // a status we do not know is not guessed
    return row("coolify", "app", r.uuid, r.name, {
      kind: String(r.type).startsWith("standalone-") ? "store" : "service",
      ...known,
      ...(status === "running" && health === "unhealthy" ? { issues: 1, about: "Работи, но проверката на здравето му не минава." } : {}),
    });
  });
  return { rows };
}

/* ---------- TrueForge ---------- */

export async function trueforge(t: Target): Promise<Reading> {
  const headers: Record<string, string> = t.key ? { Authorization: `Bearer ${t.key}` } : {};
  const rows: Row[] = [];
  let next = "";
  for (let page = 0; page < 20; page++) {
    const answer = await getJson(`${t.url}/api/v1/agents?limit=100${next && `&page_token=${encodeURIComponent(next)}`}`, headers);
    if (!isObject(answer)) throw new ReadError("unreadable", "agents page has another shape");
    rows.push(...list(answer.data, "agents").flatMap((a) => row("trueforge", "agent", a.id, a.name, {
      kind: "agent", state: "ok", about: text(a.description, 400),
    })));
    next = isObject(answer.pagination) && typeof answer.pagination.next_page_token === "string" ? answer.pagination.next_page_token : "";
    if (!next) break;
  }
  return { rows };
}

/* ---------- Notify ---------- */

/**
 * Calls one tool of an MCP server. Only the two names in the settings are ever called.
 * Answers come as JSON or as one server-sent event.
 */
async function callTools(t: Target, names: string[]): Promise<unknown[]> {
  const headers: Record<string, string> = { Accept: "application/json, text/event-stream", ...(t.key ? { Authorization: `Bearer ${t.key}` } : {}) };
  const send = async (id: number | null, method: string, params: Json) => {
    const answer = await request(t.url, headers, { jsonrpc: "2.0", ...(id === null ? {} : { id }), method, params });
    const session = answer.headers.get("mcp-session-id");
    if (session) headers["Mcp-Session-Id"] = session;
    if (id === null) return undefined;
    const messages = answer.headers.get("content-type")?.includes("event-stream")
      ? answer.text.split(/\r?\n\r?\n/).map((e) => e.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("\n")).filter(Boolean).map(parse)
      : [parse(answer.text)];
    const reply = messages.filter(isObject).find((m) => m.id === id);
    if (!reply || !isObject(reply.result)) throw new ReadError("unreadable", `${method} was refused`);
    return reply.result;
  };
  const hello = await send(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "live-os-collector", version: "1" } });
  if (typeof hello?.protocolVersion === "string") headers["MCP-Protocol-Version"] = hello.protocolVersion;
  await send(null, "notifications/initialized", {});
  const results: unknown[] = [];
  for (const [i, name] of names.entries()) {
    const result = await send(i + 2, "tools/call", { name, arguments: {} });
    if (result?.isError === true) throw new ReadError("unreadable", `tool ${name} answered with an error`);
    if (isObject(result?.structuredContent)) results.push(result.structuredContent);
    else {
      const part = Array.isArray(result?.content) ? result.content.filter(isObject).find((c) => c.type === "text") : undefined;
      results.push(parse(String(part?.text ?? "")));
    }
  }
  return results;
}

const CHANNEL: Record<string, Item["channel"]> = {
  alerts: "alerts", alert: "alerts", alarms: "alerts", alarm: "alerts", "аларми": "alerts",
  reports: "reports", report: "reports", "доклади": "reports",
  learning: "learning", learn: "learning", "учене": "learning",
};
const LEVEL: Record<string, Item["level"]> = {
  blocked: "blocked", critical: "blocked", error: "blocked", urgent: "blocked",
  attention: "attention", warning: "attention", warn: "attention", high: "attention",
  info: "info", ok: "info", success: "info", normal: "info", low: "info", default: "info",
};
const lookup = <T,>(map: Record<string, T>, v: unknown) => {
  const key = String(v ?? "").trim().toLowerCase();
  return Object.hasOwn(map, key) ? map[key] : undefined;
};
const EVENT_LISTS = ["events", "items", "notifications", "data", "result"];
/** The real Notify types, seen live with `--probe` on 2026-12-25: {id, ts, type, source, title, body}. */
const NOTIFY_TYPE: Record<string, { channel: Item["channel"]; level: Item["level"] }> = {
  info: { channel: "reports", level: "info" },
  alarm: { channel: "alerts", level: "attention" },
  bot_stuck: { channel: "alerts", level: "blocked" },
  approval_request: { channel: "alerts", level: "attention" },
  decision: { channel: "reports", level: "info" },
  approved: { channel: "reports", level: "info" },
  approval_decision: { channel: "reports", level: "info" },
};

/**
 * An event without an id, a title, a time or a known channel or type is an error,
 * never dropped in silence. `--probe` prints the real field names, without any values.
 */
export function readEvents(answer: unknown): Item[] {
  const raw = Array.isArray(answer) ? answer : isObject(answer) ? EVENT_LISTS.map((k) => answer[k]).find(Array.isArray) : undefined;
  if (!raw) throw new ReadError("unreadable", "Notify events have another shape");
  const items = raw.map((e): Item => {
    const event = isObject(e) ? e : {};
    const rawId = event.id ?? event.event_id ?? event.uuid;
    const id = idPart(typeof rawId === "number" ? String(rawId) : rawId);
    const title = text(event.title ?? event.subject ?? event.message ?? event.text, 200);
    const body = text(event.body ?? event.details ?? (event.title || event.subject ? event.message ?? event.text : undefined), 4000);
    const occurredAt = time(event.occurredAt ?? event.occurred_at ?? event.created_at ?? event.createdAt ?? event.timestamp ?? event.time ?? event.ts);
    const typed = lookup(NOTIFY_TYPE, event.type);
    const level = lookup(LEVEL, event.level ?? event.severity ?? event.priority) ?? typed?.level;
    const channel = lookup(CHANNEL, event.channel ?? event.topic ?? event.category) ?? typed?.channel
      ?? lookup(CHANNEL, event.type) ?? (level && level !== "info" ? "alerts" : undefined);
    if (!id || !title || !occurredAt || !channel) throw new ReadError("unreadable", "a Notify event has another shape");
    return { id: `notify/${id}`, channel, level: level ?? (channel === "alerts" ? "attention" : "info"), title, body, source: text(event.source ?? event.sender ?? event.agent, 60) ?? "Notify", occurredAt };
  });
  return items.sort((a, b) => b.occurredAt.localeCompare(a.occurredAt)).slice(0, 900);
}

export async function notify(t: Target, tools: Config["notifyTools"]): Promise<Reading> {
  const [status, events] = await callTools(t, [tools.status, tools.events]);
  const bad = isObject(status) && (status.ok === false || status.healthy === false || ["error", "down", "failed", "unhealthy"].includes(String(status.status).toLowerCase()));
  return {
    rows: [{
      id: "ops-scripts/service/notify", parentId: "ops-scripts", label: "Notify", kind: "service", state: bad ? "blocked" : "ok",
      about: "Изпраща алармите и докладите.", blockedReason: bad ? "Notify казва, че не е наред." : undefined,
    }],
    items: readEvents(events),
  };
}

/** Field names and types only. Safe to paste in a chat. */
export function outline(value: unknown, depth = 0): unknown {
  if (Array.isArray(value)) return value.length ? [outline(value[0], depth + 1)] : [];
  if (isObject(value)) return depth > 4 ? "object" : Object.fromEntries(Object.entries(value).slice(0, 60).map(([k, v]) => [k, outline(v, depth + 1)]));
  return value === null ? "null" : typeof value;
}
export const probeNotify = async (t: Target, tools: Config["notifyTools"]) => {
  const [status, events] = await callTools(t, [tools.status, tools.events]);
  return { [tools.status]: outline(status), [tools.events]: outline(events) };
};
