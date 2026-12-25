import { eventId, eventTime, readRequests, time, withoutRequest } from "./approvals.mts";
import type { Config, Target } from "./config.mts";
import { ReadError, getJson, parse, request } from "./http.mts";

/** One row of the status document, see docs/DATA-CONTRACT.md. The poller adds observedAt. */
export interface Row {
  id: string;
  parentId?: string;
  label?: string;
  kind?: "agent" | "mcp" | "model" | "service" | "store" | "client" | "script" | "system" | "bot" | "host";
  state: "ok" | "blocked" | "stopped";
  active?: boolean;
  issues?: number;
  blockedReason?: string;
  about?: string;
  toolsCount?: number;
  scope?: string;
  lastUsedAt?: string;
  stats?: { label: string; value: string }[];
  /** Part of the answer was missing, so an "ok" here does not prove that an earlier problem is solved. Not sent. */
  unproven?: boolean;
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
export interface Reading { rows: Row[]; links?: Link[]; items?: Item[]; /** Approval requests, as they are given to Live OS. */ requests?: Json[] }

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
  // A gateway named for a known client is the real line between Archestra and that client.
  const CLIENT: [RegExp, string][] = [
    [/^nod$/i, "nod"], [/trueforge/i, "trueforge"], [/openmausbot/i, "openmausbot"],
    [/ops-scripts|live-os-collector/i, "ops-scripts"],
  ];
  const rows: Row[] = [];
  const links: Link[] = [];
  for (let offset = 0; offset < 2000; offset += 100) {
    const query = `agentTypes=agent,mcp_gateway&includeTools=false&limit=100&offset=${offset}&sortBy=name&sortDirection=asc`;
    const page = await getJson(`${t.url}/api/agents?${query}`, archestraHeaders(t));
    if (!isObject(page) || !isObject(page.pagination)) throw new ReadError("unreadable", "agents page has another shape");
    for (const a of list(page.data, "agents")) {
      const gateway = a.agentType === "mcp_gateway";
      const name = text(a.name, 60);
      const known = gateway && name ? CLIENT.find(([pattern]) => pattern.test(name))?.[1] : undefined;
      if (gateway && name && !known) {
        // A new bot/client gateway stands on the map by itself, with a line to Archestra.
        // No manual list: whatever gateway the collector can see appears here.
        // A gateway it cannot see (personal scope, no grant) cannot be invented.
        const part = idPart(a.slug) ?? idPart(a.id);
        if (!part) continue;
        const id = `client/${part}`;
        rows.push({
          id, label: name, kind: "client", state: "ok",
          about: "Бот или клиент, свързан с Archestra през MCP gateway.",
          toolsCount: count(a.toolsCount), scope: scope(a.scope), lastUsedAt: time(a.lastUsedAt),
        });
        links.push({ from: "archestra", to: id, active: false });
        continue;
      }
      const made = row("archestra", gateway ? "gateway" : "agent", a.id, a.name, {
        kind: gateway ? "service" : "agent",
        state: "ok",
        about: gateway ? "Врата, през която клиентите стигат до инструментите." : undefined,
        toolsCount: count(a.toolsCount),
        scope: scope(a.scope),
        lastUsedAt: time(a.lastUsedAt),
      });
      rows.push(...made);
      if (gateway && known && made[0] && !links.some((l) => l.to === known)) {
        links.push({ from: made[0].id, to: known, active: false });
      }
    }
    if (page.pagination.hasNext !== true) break;
  }
  return { rows, links };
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
  // Stopped on purpose or not, a stopped site is a statistic, not an alarm.
  // Red is only for vulnerability / security update / critical errors (Kostadin, 2026-12-25).
  exited: { state: "stopped" },
  paused: { state: "stopped" },
  dead: { state: "blocked", blockedReason: "Не работи. Контейнерът се е сринал." },
};

/** Security statuses that make Coolify red. check_needed / not_checked are information only. */
const SECURITY_ALERT = new Set(["update_now", "update_available", "no_fix"]);

export async function coolify(t: Target): Promise<Reading> {
  const headers = { Authorization: `Bearer ${t.key}` };
  const [answer, serversAnswer, vulnAnswer] = await Promise.all([
    getJson(`${t.url}/api/v1/resources`, headers),
    getJson(`${t.url}/api/v1/servers`, headers).catch(() => null),
    getJson(`${t.url}/api/v1/vulnerabilities`, headers).catch(() => null),
  ]);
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
  const running = rows.filter((r) => r.state === "ok").length;
  const stopped = rows.filter((r) => r.state === "stopped").length;
  const servers = Array.isArray(serversAnswer) ? list(serversAnswer, "servers") : [];
  const unreachable = servers.filter((srv) => srv.is_reachable === false || srv.is_usable === false).length;

  const vulnRows = isObject(vulnAnswer) && Array.isArray(vulnAnswer.resources) ? list(vulnAnswer.resources, "vulnerabilities") : null;
  const security = (vulnRows ?? []).map((r) => (isObject(r.security) ? r.security : {}));
  const alerts = security.filter((sec) => SECURITY_ALERT.has(String(sec.status)));
  const noFix = security.filter((sec) => sec.status === "no_fix").length;
  const exploited = security.reduce((sum, sec) => sum + (count(sec.exploited_count) ?? 0), 0);
  const checkNeeded = security.filter((sec) => sec.status === "check_needed").length;

  const stats = [
    ...(servers.length ? [{ label: "Машини", value: String(servers.length) }] : []),
    { label: "Работещи сайтове", value: String(running) },
    { label: "Спрени сайтове", value: String(stopped) },
    ...(vulnRows ? [
      { label: "Security алерти", value: String(alerts.length) },
      ...(noFix ? [{ label: "Без поправка", value: String(noFix) }] : []),
      ...(exploited ? [{ label: "Вече експлоатирани", value: String(exploited) }] : []),
      ...(checkNeeded ? [{ label: "За проверка", value: String(checkNeeded) }] : []),
    ] : []),
  ];
  const blockedReason = alerts.length
    ? `Има ${alerts.length} ${alerts.length === 1 ? "security алерт" : "security алерта"} за обновяване${exploited ? `, ${exploited} вече експлоатирани` : ""}. Подробностите са в Coolify.`
    : unreachable
      ? `${unreachable} ${unreachable === 1 ? "машина не отговаря" : "машини не отговарят"} на Coolify.`
      : undefined;
  rows.push({
    id: "coolify", kind: "system",
    state: blockedReason ? "blocked" : "ok",
    blockedReason,
    issues: vulnRows ? checkNeeded : 1,
    about: vulnRows ? undefined : "Алертите за сигурност не се четат в момента.",
    unproven: !vulnRows || !Array.isArray(serversAnswer),
    stats,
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
export interface ToolCall { name: string; args?: Json }

/** One MCP session, many tool calls. A failed call is returned as its error, the rest still run. */
async function callEach(t: Target, calls: ToolCall[]): Promise<(unknown | Error)[]> {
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
  const results: (unknown | Error)[] = [];
  for (const [i, call] of calls.entries()) {
    try {
      const result = await send(i + 2, "tools/call", { name: call.name, arguments: call.args ?? {} });
      if (result?.isError === true) throw new ReadError("unreadable", `tool ${call.name} answered with an error`);
      if (isObject(result?.structuredContent)) {
        const structured = result.structuredContent;
        // Some servers wrap the answer: {results: [...]}, {result: [...]} or {result: "<json>"}.
        if (Array.isArray(structured.results)) results.push(structured.results);
        else if (Array.isArray(structured.result)) results.push(structured.result);
        else if (typeof structured.result === "string") results.push(parse(structured.result));
        else results.push(structured);
      }
      else {
        const part = Array.isArray(result?.content) ? result.content.filter(isObject).find((c) => c.type === "text") : undefined;
        const parsed = parse(String(part?.text ?? ""));
        // Some servers wrap their JSON answer in a "result" string.
        results.push(isObject(parsed) && typeof parsed.result === "string" ? parse(parsed.result) : parsed);
      }
    } catch (error) {
      results.push(error instanceof Error ? error : new Error("tool failed"));
    }
  }
  return results;
}

async function callTools(t: Target, names: string[]): Promise<unknown[]> {
  const results = await callEach(t, names.map((name) => ({ name })));
  for (const r of results) if (r instanceof Error) throw r;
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

const eventList = (answer: unknown) =>
  Array.isArray(answer) ? answer : isObject(answer) ? EVENT_LISTS.map((k) => answer[k]).find(Array.isArray) : undefined;

/**
 * An event without an id, a title, a time or a known channel or type is an error,
 * never dropped in silence. `--probe` prints the real field names, without any values.
 */
export function readEvents(answer: unknown): Item[] {
  const raw = eventList(answer);
  if (!raw) throw new ReadError("unreadable", "Notify events have another shape");
  // Probe messages from wiring the channel up ("TEST", "TEST доклад: ...") are not reports.
  const real = raw.filter((e) => {
    const title = isObject(e) ? String(e.title ?? e.subject ?? "").trim() : "";
    return !/^TEST(\s|:|$)/.test(title);
  });
  const items = real.map((e): Item => {
    const event = isObject(e) ? e : {};
    const id = idPart(eventId(event));
    const title = text(event.title ?? event.subject ?? event.message ?? event.text, 200);
    const body = text(event.body ?? event.details ?? (event.title || event.subject ? event.message ?? event.text : undefined), 4000);
    const occurredAt = eventTime(event);
    const typed = lookup(NOTIFY_TYPE, event.type);
    const level = lookup(LEVEL, event.level ?? event.severity ?? event.priority) ?? typed?.level;
    const channel = lookup(CHANNEL, event.channel ?? event.topic ?? event.category) ?? typed?.channel
      ?? lookup(CHANNEL, event.type) ?? (level && level !== "info" ? "alerts" : undefined);
    if (!id || !title || !occurredAt || !channel) throw new ReadError("unreadable", "a Notify event has another shape");
    return { id: `notify/${id}`, channel, level: level ?? (channel === "alerts" ? "attention" : "info"), title, body: withoutRequest(body), source: text(event.source ?? event.sender ?? event.agent, 60) ?? "Notify", occurredAt };
  });
  return items.sort((a, b) => b.occurredAt.localeCompare(a.occurredAt)).slice(0, 900);
}

export async function notify(t: Target, tools: Config["notifyTools"]): Promise<Reading> {
  const [status, events] = await callTools(t, [tools.status, tools.events]);
  const items = readEvents(events);
  const bad = isObject(status) && (status.ok === false || status.healthy === false || ["error", "down", "failed", "unhealthy"].includes(String(status.status).toLowerCase()));
  return {
    rows: [{
      id: "ops-scripts/service/notify", parentId: "ops-scripts", label: "Notify", kind: "service", state: bad ? "blocked" : "ok",
      about: "Изпраща алармите и докладите.", blockedReason: bad ? "Notify казва, че не е наред." : undefined,
    }],
    items,
    requests: readRequests(eventList(events)),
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

/* ---------- Pillars through the read-only Archestra gateway ---------- */

interface PillarReading {
  state: Row["state"];
  stats?: { label: string; value: string }[];
  issues?: number;
  about?: string;
  blockedReason?: string;
  children?: Row[];
}

const stat = (label: string, value: unknown) =>
  count(value) === undefined ? [] : [{ label, value: String(value) }];

/**
 * Brain, Register, Corpus, OmniGraph, Baalda, Nod, OpenMausBot and the vault,
 * counted through the live-os-collector gateway in Archestra. Only counts and
 * names of containers are taken, never contents. One pillar failing does not
 * hide the others: it shows as blocked with the reason, the rest stay live.
 */
export async function pillars(t: Target, gatewaySlug: string): Promise<Reading> {
  const gateway: Target = { url: `${t.url}/v1/mcp/${gatewaySlug}`, key: t.key };
  const calls: ToolCall[] = [
    { name: "hindsight__list_documents", args: { limit: 1 } },
    { name: "hindsight__list_tags", args: { limit: 1 } },
    { name: "nocodb__listworkspaces" },
    { name: "duckdb_corpus_read__list_tables" },
    { name: "omnigraph__graphs" },
    { name: "baalda__list_vaults" },
    { name: "nod_control__health" },
    { name: "nod_control__list_bots" },
    { name: "archestra__list_runtime_credentials" },
  ];
  const [docs, tags, workspaces, tables, graphs, vaults, nodHealth, bots, credentials] = await callEach(gateway, calls);
  const ok = (v: unknown): v is Json => isObject(v);
  const failed = (what: string): PillarReading => ({
    state: "blocked",
    blockedReason: `${what} не се чете през Archestra в момента.`,
  });

  const brain: PillarReading = ok(docs)
    ? { state: "ok", stats: [...stat("Документи", docs.total), ...(ok(tags) ? stat("Тагове", tags.total) : [])] }
    : failed("Brain");

  let register: PillarReading = failed("Register");
  if (ok(workspaces) && Array.isArray(workspaces.list) && isObject(workspaces.list[0])) {
    const workspaceId = workspaces.list[0].id;
    const [bases] = typeof workspaceId === "string"
      ? await callEach(gateway, [{ name: "nocodb__listbases", args: { workspaceId } }])
      : [new Error("no workspace")];
    if (Array.isArray(bases)) {
      const baseRows = list(bases, "bases");
      const tableCounts = await callEach(gateway, baseRows.slice(0, 5).map((b) => ({
        name: "nocodb__gettableslist", args: { baseId: String(b.id) },
      })));
      const tableTotal = tableCounts.reduce((sum: number, tc) => sum + (ok(tc) && Array.isArray(tc.list) ? tc.list.length : 0), 0);
      register = {
        state: "ok",
        stats: [{ label: "Бази", value: String(baseRows.length) }, { label: "Таблици", value: String(tableTotal) }],
        children: baseRows.flatMap((b) => row("register", "base", b.id, b.title, { kind: "store", state: "ok" })),
      };
    }
  }

  const corpusTables = ok(tables) && tables.success === true && Array.isArray(tables.tables) ? list(tables.tables, "tables") : null;
  const corpus: PillarReading = corpusTables
    ? {
        state: "ok",
        stats: [{ label: "Таблици", value: String(corpusTables.length) }],
        children: corpusTables.slice(0, 30).flatMap((tb) =>
          row("corpus", "table", `${String(tb.schema ?? "main")}.${String(tb.name ?? "")}`, tb.name, { kind: "store", state: "ok" })),
      }
    : ok(tables)
      ? { state: "ok", issues: 1, about: "Базата е заключена от друг процес в момента, таблиците не се четат." }
      : failed("Corpus");

  const graphRows = ok(graphs) && Array.isArray(graphs.graphs) ? list(graphs.graphs, "graphs") : null;
  const omnigraph: PillarReading = graphRows
    ? {
        state: "ok",
        stats: [{ label: "Графи", value: String(graphRows.length) }],
        children: graphRows.flatMap((g) => row("omnigraph", "graph", g.graph_id, g.display_name ?? g.graph_id, { kind: "store", state: "ok" })),
      }
    : failed("OmniGraph");

  let baalda: PillarReading = failed("Baalda");
  if (Array.isArray(vaults)) {
    const vaultRows = list(vaults, "vaults");
    const noteCounts = await callEach(gateway, vaultRows.slice(0, 5).map((v) => ({
      name: "baalda__list_notes", args: { vaultId: String(v.vaultId) },
    })));
    const notes = noteCounts.reduce((sum: number, n) => sum + (Array.isArray(n) ? n.length : 0), 0);
    baalda = {
      state: "ok",
      stats: [{ label: "Хранилища", value: String(vaultRows.length) }, { label: "Бележки", value: String(notes) }],
      children: vaultRows.flatMap((v) => row("baalda", "vault", v.vaultId, v.name, { kind: "store", state: "ok" })),
    };
  }

  const nodOk = ok(nodHealth) && isObject(nodHealth.health) && nodHealth.health.ok === true;
  const nod: PillarReading = ok(nodHealth)
    ? {
        state: nodOk ? "ok" : "blocked",
        blockedReason: nodOk ? undefined : "Nod казва, че не е наред.",
        stats: [...stat("Ботове", nodHealth.bots), ...stat("Задачи", nodHealth.tasks)],
      }
    : failed("Nod");

  const botRows = Array.isArray(bots) ? list(bots, "bots") : null;
  const openmausbot: PillarReading = botRows
    ? {
        state: "ok",
        stats: [
          { label: "Ботове", value: String(botRows.length) },
          { label: "Чакат теб", value: String(botRows.filter((b) => b.status === "needs_you").length) },
        ],
        children: botRows.flatMap((b) => row("openmausbot", "bot", b.id, b.name, {
          kind: "bot",
          state: b.status === "needs_you" ? "blocked" : "ok",
          blockedReason: b.status === "needs_you" ? "Чака теб: задал е въпрос или иска одобрение. Отвори чата му в OpenMausBot и отговори." : undefined,
        })),
      }
    : failed("OpenMausBot");

  const vault: PillarReading = ok(credentials) && Array.isArray(credentials.credentials)
    ? { state: "ok", stats: [{ label: "Ключове в сейфа", value: String(credentials.credentials.length) }] }
    : failed("Сейфът");

  const byPillar: Record<string, PillarReading> = {
    brain, register, corpus, omnigraph, baalda, nod, openmausbot, vault,
  };
  const rows: Row[] = [];
  const links: Link[] = [];
  for (const [id, reading] of Object.entries(byPillar)) {
    rows.push({
      id, kind: "system", state: reading.state, issues: reading.issues,
      about: reading.about, blockedReason: reading.blockedReason, stats: reading.stats,
    });
    rows.push(...(reading.children ?? []));
    links.push({ from: "archestra", to: id, active: false });
  }
  return { rows, links };
}

/* ---------- Proxmox, direct read-only API token ---------- */

/** Containers and virtual machines apart. A template never runs, so it is not a stopped one. */
function guestStats(guests: Json[]): { label: string; value: string }[] {
  const real = guests.filter((g) => g.template !== 1);
  const having = (list: Json[], ...status: string[]) => String(list.filter((g) => status.includes(String(g.status))).length);
  const [boxes, machines] = [real.filter((g) => g.type === "lxc"), real.filter((g) => g.type === "qemu")];
  const lost = real.filter((g) => g.status !== "running" && g.status !== "stopped").length;
  return [
    { label: "Контейнери работят", value: having(boxes, "running") },
    { label: "Контейнери спрени", value: having(boxes, "stopped") },
    ...(machines.length ? [
      { label: "Виртуални машини работят", value: having(machines, "running") },
      { label: "Виртуални машини спрени", value: having(machines, "stopped") },
    ] : []),
    ...(lost ? [{ label: "С неизвестно състояние", value: String(lost) }] : []),
    ...(real.length < guests.length ? [{ label: "Шаблони", value: String(guests.length - real.length) }] : []),
  ];
}

export async function proxmox(t: Target): Promise<Reading> {
  const answer = await getJson(`${t.url}/api2/json/cluster/resources`, {
    Authorization: `PVEAPIToken=${t.key}`,
  });
  const resources = isObject(answer) && Array.isArray(answer.data) ? list(answer.data, "resources") : null;
  if (!resources) throw new ReadError("unreadable", "cluster resources have another shape");
  const nodes = resources.filter((r) => r.type === "node");
  const guests = resources.filter((r) => r.type === "lxc" || r.type === "qemu");
  const offline = nodes.filter((r) => r.status !== "online");
  const rows: Row[] = nodes.flatMap((n) => row("proxmox", "host", n.node, n.node, {
    kind: "host",
    state: n.status === "online" ? "ok" : "blocked",
    blockedReason: n.status === "online" ? undefined : "Машината не отговаря.",
    stats: guestStats(guests.filter((g) => g.node === n.node)),
  }));
  rows.push({
    id: "proxmox", kind: "system",
    state: offline.length ? "blocked" : "ok",
    blockedReason: offline.length ? `${offline.length} ${offline.length === 1 ? "машина не отговаря" : "машини не отговарят"}.` : undefined,
    stats: [
      { label: "Машини", value: String(nodes.length) },
      ...guestStats(guests),
    ],
  });
  return { rows, links: [{ from: "archestra", to: "proxmox", active: false }] };
}
