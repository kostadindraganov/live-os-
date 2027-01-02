import { baaldaSummary } from "./baalda.mts";
import { archived, groupProfiles, type Member, profile } from "./coding.mts";
import type { CodingAccess, CodingDay, CodingLog, Factory, UsageGap } from "../src/lib/contract.ts";
import { eventId, eventTime, readRequests, time, withoutRequest } from "./approvals.mts";
import { notifyWork, type WorkSource } from "./work.mts";
import type { Config, Target } from "./config.mts";
import { ReadError, getJson, parse, request, type Trouble } from "./http.mts";
import type { StorageReading, StorageRoot } from "../src/lib/storage.ts";
import { brainInventory, catalogue, coolifyInventory, corpusInventory, graphInventory,
  proxmoxInventory, registerInventory, total, vaultInventory } from "./storage.mts";
import { storageName } from "../src/server/storage-name.ts";

/** One row of the status document, see docs/DATA-CONTRACT.md. The poller adds observedAt. */
export interface Row {
  id: string;
  parentId?: string;
  label?: string;
  kind?: "agent" | "mcp" | "model" | "service" | "store" | "client" | "script" | "system" | "bot" | "host" | "skill";
  state: "ok" | "blocked" | "stopped";
  archived?: true;
  active?: boolean;
  failed?: boolean;
  issues?: number;
  blockedReason?: string;
  blockedBy?: string;
  independentFault?: true;
  stoppedSince?: string;
  garageId?: string;
  power?: "running" | "stopped" | "unknown";
  powerGap?: import("../src/lib/contract.ts").PowerGap;
  problemSince?: string;
  about?: string;
  role?: string;
  modelName?: string;
  catalogOnly?: boolean;
  factory?: Factory;
  codingType?: string;
  machine?: string;
  machineByFactory?: true;
  gatewayName?: string;
  gatewayAmbiguous?: true;
  profileToolsCount?: number;
  codingLog?: CodingLog;
  codingLogGap?: Trouble | "own" | "unknown";
  codingDayGap?: UsageGap;
  lastWorkAt?: string;
  codingDay?: CodingDay;
  codingAccess?: CodingAccess;
  busy?: true;
  answerCheck?: import("./answers.mts").Answer;
  toolsCount?: number;
  scope?: string;
  lastUsedAt?: string;
  stats?: { label: string; value: string }[];
  /** Part of the answer was missing, so an "ok" here does not prove that an earlier problem is solved. Not sent. */
  unproven?: boolean;
  /** What tells one version, start or setup from another. Compared here, never sent. */
  marks?: { version?: string; deployedAt?: string; config?: string; startedAt?: string };
  /** The id Archestra uses for it, to find who made a call. Not sent. */
  key?: string;
  /** A second caller id when a gateway and a coding profile are one agent. Not sent. */
  gatewayKey?: string;
}
/** One thing done in Archestra. `agentKey` is replaced by the name of the row before it is sent. */
export interface Act {
  id: string;
  from: "actions" | "guardrails";
  at: string;
  who?: string;
  nodeId?: string;
  agentKey?: string;
  /** The MCP server that was called, as Archestra names it. Not sent. */
  server?: string;
  what: string;
  result: "blocked" | "suspicious" | "failed" | "unclear" | "allowed";
  why?: string;
}
export interface Link { from: string; to: string; active: boolean; failed?: boolean }
export interface Item {
  id: string;
  nodeId?: string;
  channel: "alerts" | "reports" | "learning";
  level: "info" | "attention" | "blocked";
  title: string;
  body?: string;
  source: string;
  occurredAt: string;
  approvalNotice?: true;
  transition?: "problem" | "recovered";
}
export interface Reading { rows: Row[]; removed?: string[]; links?: Link[]; items?: Item[]; /** Approval requests, as they are given to Live OS. */ requests?: Json[];
  work?: WorkSource;
  storage?: Partial<Record<StorageRoot, StorageReading>>;
  /** Used within this cycle only. Not included in the snapshot or the saved inventory. */
  guests?: import("./garage.mts").Guest[];
  acts?: Act[];
  days?: { agent: string; values: CodingDay }[];
  usageGap?: UsageGap;
  /** Plain numbers about this part of Archestra. With `agent` they are of that agent only, "" is for the agents that did nothing. */
  facts?: { label: string; value: string; agent?: string }[];
  /** The key sees only its own rows here, so an empty list proves nothing. */
  own?: boolean;
}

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

/** Keep only public profile labels. Never forward prompt, tool settings, unstructured records or account fields. */
export function agentProfile(a: Record<string, unknown>): Partial<Row> {
  const model = isObject(a.model) ? a.model : undefined;
  const status = text(a.status, 20)?.toLowerCase();
  const isArchived = archived(a);
  const stopped = a.enabled === false || status === "disabled" || status === "stopped" || isArchived;
  const blocked = status === "blocked" || status === "error";
  return {
    role: text(a.agentRole ?? a.roleName ?? a.role, 60), about: text(a.description, 400) ?? (a.description === null || a.description === "" ? "Без описание в Archestra." : undefined),
    modelName: text(a.comboName ?? a.resolvedLlmModelName ?? a.modelName ?? model?.displayName ?? model?.name ?? a.model ?? a.llmModel, 96),
    // Only how many. The names were a long list that nobody reads.
    toolsCount: count(a.toolsCount) ?? (Array.isArray(a.tools) && a.tools.length ? a.tools.length : undefined),
    state: blocked ? "blocked" : stopped ? "stopped" : "ok",
    archived: isArchived ? true : undefined,
    catalogOnly: !stopped && !blocked && !["ok", "running", "active", "ready"].includes(status ?? ""),
  };
}

export async function archestraAgents(t: Target): Promise<Reading> {
  // A gateway named for a known client is the real line between Archestra and that client.
  const CLIENT: [RegExp, string][] = [
    [/^nod$/i, "nod"], [/trueforge/i, "trueforge"], [/openmausbot/i, "openmausbot"],
    [/ops-scripts|live-os-collector/i, "ops-scripts"],
  ];
  const rows: Row[] = [];
  const links: Link[] = [];
  const removed: string[] = [];
  const profiles: Member[] = [];
  for (let offset = 0; offset < 2000; offset += 100) {
    // includeBuiltIn: ids assigned elsewhere still resolve for agent admins; ignored otherwise, never an error.
    const query = `agentTypes=agent,mcp_gateway&includeBuiltIn=true&includeTools=false&limit=100&offset=${offset}&sortBy=name&sortDirection=asc`;
    const page = await getJson(`${t.url}/api/agents?${query}`, archestraHeaders(t));
    if (!isObject(page) || !isObject(page.pagination)) throw new ReadError("unreadable", "agents page has another shape");
    for (const a of list(page.data, "agents")) {
      const gateway = a.agentType === "mcp_gateway";
      const name = text(a.name, 60);
      const known = gateway && name ? CLIENT.find(([pattern]) => pattern.test(name))?.[1] : undefined;
      if (a.deletedAt || a.status === "deleted") {
        const part = idPart(a.id);
        if (!gateway && part) removed.push(`archestra/agent/${part}`);
        else if (gateway && known && part) removed.push(`archestra/gateway/${part}`);
        else if (gateway && name && !known) {
          const slug = idPart(a.slug) ?? part;
          if (slug) removed.push(`client/${slug}`);
        }
        continue;
      }
      if (gateway && name && !known) {
        const part = idPart(a.slug) ?? idPart(a.id);
        if (!part) continue;
        profiles.push(profile({
          id: `client/${part}`, label: name, kind: "client", state: archived(a) ? "stopped" : "ok",
          about: "Бот или клиент, свързан с Archestra през MCP gateway.",
          toolsCount: count(a.toolsCount) ?? (Array.isArray(a.tools) && a.tools.length ? a.tools.length : undefined),
          scope: scope(a.scope), lastUsedAt: time(a.lastUsedAt ?? a.lastActivityAt), key: idPart(a.id),
        }, a));
        continue;
      }
      const made = row("archestra", gateway ? "gateway" : "agent", a.id, a.name, {
        kind: gateway ? "service" : "agent",
        state: archived(a) ? "stopped" : "ok",
        about: gateway ? "Врата, през която клиентите стигат до инструментите." : undefined,
        toolsCount: count(a.toolsCount),
        scope: scope(a.scope),
        lastUsedAt: time(a.lastUsedAt ?? a.lastActivityAt),
        ...(!gateway ? agentProfile(a) : {}),
        key: idPart(a.id),
        marks: count(a.latestVersion) ? { config: String(a.latestVersion) } : undefined,
      });
      if (!gateway && made[0]) profiles.push(profile(made[0], a));
      else rows.push(...made);
      if (gateway && known && made[0] && !links.some((l) => l.to === known)) {
        links.push({ from: made[0].id, to: known, active: false });
      }
    }
    if (page.pagination.hasNext !== true) break;
  }
  const inventory = groupProfiles(profiles);
  return { rows: [...rows, ...inventory.rows], links: [...links, ...inventory.links], removed: [...removed, ...inventory.removed] };
}

/** A tool server named after a known system is the real connection to it. Not 9Router: Archestra does not reach it through MCP. */
const LEADS_TO: [RegExp, string][] = [
  [/hindsight|\bbrain\b/i, "brain"], [/nocodb|\bregister\b/i, "register"],
  [/corpus|duckdb/i, "corpus"], [/omnigraph/i, "omnigraph"], [/baalda/i, "baalda"], [/trueforge/i, "trueforge"],
  [/coolify/i, "coolify"], [/proxmox/i, "proxmox"], [/openmausbot/i, "openmausbot"],
];

export async function archestraMcp(t: Target): Promise<Reading> {
  const [catalog, installed] = await Promise.all([
    getJson(`${t.url}/api/internal_mcp_catalog`, archestraHeaders(t)),
    getJson(`${t.url}/api/mcp_server`, archestraHeaders(t)),
  ]);
  const installs = Map.groupBy(list(installed, "installed servers"), (s) => s.catalogId);
  const removed: string[] = [];
  const rows: Row[] = [];
  const links: Link[] = [];
  for (const item of list(catalog, "catalog")) {
    const allCopies = installs.get(item.id) ?? [];
    const copies = allCopies.filter((s) => !s.deletedAt && s.status !== "deleted");
    if (item.deletedAt || item.status === "deleted" || (allCopies.length && !copies.length && item.serverType !== "builtin")) {
      const part = idPart(item.id);
      if (part) removed.push(`archestra/mcp/${part}`);
      continue;
    }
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
      // A measured installation or account failure is independent of the hub.
      independentFault: stopped ? true : undefined,
      blockedReason: !stopped ? undefined : failed.length > 0 ? "Инсталацията завърши с грешка. Подробностите са в Archestra." : "Достъпът до услугата е изтекъл. Трябва нов вход в Archestra.",
      issues: stopped ? 0 : broken + copies.filter((s) => s.reinstallRequired === true).length,
      toolsCount: count(item.toolCount),
      scope: scope(item.scope),
      lastUsedAt,
      // Of the entry in the catalog, not of its installs: those also change when an install fails, and that is the problem itself.
      marks: { config: time(item.updatedAt) },
    });
    rows.push(...made);
    const to = LEADS_TO.find(([pattern]) => pattern.test(String(item.name).replace(/[_-]/g, " ")))?.[1];
    if (made[0] && to && !links.some((l) => l.to === to)) links.push({ from: made[0].id, to, active: false });
  }
  return { rows, links, removed };
}

/* ---------- Archestra: skills, the log, limits and usage ---------- */
// Each of these needs a permission of its own, so each is a source of its own: one refusal hides nothing else.

/** Every skill the key may see. A new one appears by itself, and one that is gone leaves the map after 3 looks. */
export async function archestraSkills(t: Target): Promise<Reading> {
  const rows: Row[] = [];
  for (let offset = 0; offset < 2000; offset += 100) {
    const page = await getJson(`${t.url}/api/skills?includeContent=false&limit=100&offset=${offset}&sortBy=name&sortDirection=asc`, archestraHeaders(t));
    if (!isObject(page) || !isObject(page.pagination)) throw new ReadError("unreadable", "skills page has another shape");
    for (const s of list(page.data, "skills")) {
      const late = typeof s.lastSyncError === "string" && s.lastSyncError !== "";
      const about = text(s.description, 300);
      rows.push(...row("archestra", "skill", s.id, s.name, {
        kind: "skill", state: "ok", issues: late ? 1 : 0,
        about: late ? `Последното обновяване от източника му не мина. ${about ?? ""}`.trim() : about,
        scope: scope(s.scope), lastUsedAt: time(s.lastUsedAt),
      }));
    }
    if (page.pagination.hasNext !== true) break;
  }
  return { rows };
}

export type LogScope = "own" | "admin" | "unknown";

/** Which role the operator says our key has. `account` lets the key prove it. */
export interface RoleClaim { id: string; name: string; account?: string }

/** Archestra makes the fixed `role` of a custom role from its first name: "live-os-collector" is stored as "live_os_collector". */
const roleKey = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");

/** The role of the service account that owns our key, told by the key itself: Archestra shows the first 16 characters of each of its keys. */
async function ownRole(t: Target, account: string): Promise<string | undefined> {
  const found = await getJson(`${t.url}/api/service-accounts/${encodeURIComponent(account)}`, archestraHeaders(t));
  if (!isObject(found) || found.id !== account || found.disabled !== false || typeof found.role !== "string" || !Array.isArray(found.tokens)) return undefined;
  const start = t.key.slice(0, 16);
  const ours = start.length === 16 && found.tokens.some((k) => isObject(k) && k.disabled === false && k.tokenStart === start);
  return ours ? found.role : undefined;
}

/**
 * What the role of our key grants, from GET /api/roles/:roleId (needs ac:read): `{ id, role, permission: { log: [...] }, ... }`.
 * The path takes the id of the role. Its fixed name must be the expected one as well, so an id that was
 * copied from another role proves nothing. A role without ac:read cannot be the one our key has just read it with.
 * With `account` the key must also be shown to have this very role. If that fails, the word of the operator is not used instead.
 */
async function roleRights(t: Target, { id, name, account }: RoleClaim): Promise<Json | undefined> {
  const found = await getJson(`${t.url}/api/roles/${encodeURIComponent(id)}`, archestraHeaders(t));
  if (!isObject(found) || found.id !== id || !isObject(found.permission)) return undefined;
  if (found.role !== name && found.role !== roleKey(name)) return undefined;
  if (account && await ownRole(t, account) !== found.role) return undefined;
  const { ac } = found.permission;
  return Array.isArray(ac) && ac.includes("read") ? found.permission : undefined;
}

/**
 * Only grants for this caller in this poll. Account lists and scoped resource permissions do not prove log access.
 * What Archestra says about the caller itself always comes first. The role the operator names is read only when it says nothing.
 */
async function logGrants(t: Target, claim?: RoleClaim): Promise<Json[]> {
  const headers = archestraHeaders(t);
  try {
    const rights = await getJson(`${t.url}/api/user/permissions`, headers);
    return isObject(rights) ? [rights] : [];
  } catch (error) {
    // http.mts reports a missing member (404) as unreadable. Do not retry a denied or unreachable source.
    if (!(error instanceof ReadError) || error.trouble !== "unreadable") return [];
    // Empty sources are not proof of either admin or own-only.
    const sources = await getJson(`${t.url}/api/user/permission-sources`, headers, AbortSignal.timeout(2_000)).catch(() => []);
    if (!Array.isArray(sources)) return [];
    if (!sources.length) {
      const named = claim && await roleRights(t, claim).catch(() => undefined);
      return named ? [named] : [];
    }
    const grants: Json[] = [];
    for (const source of sources) {
      if (!isObject(source) || typeof source.role !== "string" || !source.role.trim() || !isObject(source.permissions)) return [];
      grants.push(source.permissions);
    }
    return grants;
  }
}

export async function archestraLogScopes(t: Target, claim?: RoleClaim): Promise<Record<Act["from"], LogScope>> {
  const grants = await logGrants(t, claim);
  const scopeFor = (resource: "log" | "guardrailsLog"): LogScope => {
    const actions = new Set<string>();
    for (const rights of grants) {
      const list = rights[resource];
      if (list === undefined) continue;
      if (!Array.isArray(list) || !list.every((v) => typeof v === "string")) return "unknown";
      for (const action of list) actions.add(action);
    }
    if (!actions.has("read")) return "unknown";
    return actions.has("admin") ? "admin" : "own";
  };
  return { actions: scopeFor("log"), guardrails: scopeFor("guardrailsLog") };
}

/** Count distinct agent IDs on this page only, before history is appended. Never infer grants from activity. */
function logReading(acts: Act[]): Reading {
  const agents = new Set(acts.map((a) => a.agentKey).filter(Boolean)).size;
  return { rows: [], acts, facts: agents > 1 ? [{ label: "Различни агенти", value: String(agents) }] : undefined };
}

/** Optional for attribution only. One read per page, never a lookup per call or a stored directory. */
async function serviceAccountNames(t: Target) {
  const names = new Map<string, string>();
  const accounts = await getJson(`${t.url}/api/service-accounts`, archestraHeaders(t), AbortSignal.timeout(2_000)).catch(() => null);
  if (!Array.isArray(accounts)) return names;
  for (const account of accounts) {
    if (!isObject(account)) continue;
    const id = idPart(account.id);
    const name = typeof account.name === "string" ? account.name.trim() : "";
    if (id && /^[\p{L}\p{N}][\p{L}\p{N} _.()-]{0,79}$/u.test(name)) names.set(id, name);
  }
  return names;
}

const TOOL_ERROR = "Инструментът върна грешка. Подробностите са в Archestra.";

/** Prefer Archestra's typed errors. Only fixed labels leave here, never a message, URL or arbitrary code. */
function toolFailure(result: Json): string {
  if (result.__redacted || result.__encryptedChatSealed) return TOOL_ERROR;
  const first = Array.isArray(result.content) ? result.content[0] : undefined;
  for (const error of [
    isObject(result._meta) ? result._meta.archestraError : undefined,
    isObject(result.structuredContent) ? result.structuredContent.archestraError : undefined,
    result.error,
    isObject(result.structuredContent) ? result.structuredContent.error : undefined,
    isObject(first) && first.type === "text" ? first.text : undefined,
  ]) {
    const type = isObject(error) ? text(error.type ?? error.code, 48)?.toLowerCase() : undefined;
    if (type === "auth_required") return "Няма credential за този MCP";
    if (type === "auth_expired") return "Достъпът до този MCP е изтекъл";
    if (type === "assigned_credential_unavailable") return "Зададеният credential за този MCP не е достъпен";
    if (type === "timeout" || type === "etimedout") return "Изтече времето";
    if (type === "validation" || type === "validation_error" || type === "invalid_params" || (isObject(error) && error.code === -32602)) return "Грешни параметри";
    if (type === "not_found" || type === "task_not_found") return "Не е намерено";
    // Older calls only have an error string or the first MCP text block. Match the start, not arbitrary payloads.
    let message = text(isObject(error) ? error.message : error, 200) ?? "";
    // Some MCP servers wrap the failure as JSON text: {"error":"/api/task/<id>: Task not found"}.
    // Read only that error field, then match it like any other message. The raw text never leaves.
    if (message.startsWith("{")) {
      try {
        const parsed: unknown = JSON.parse(message);
        if (isObject(parsed) && typeof parsed.error === "string") message = parsed.error.slice(0, 200);
      } catch { /* not JSON: keep the original, the anchored patterns below will not match it */ }
    }
    if (/^(?:auth_required|credential not found)(?:$|[\s:.,])/i.test(message)) return "Няма credential за този MCP";
    if (/^(?:MCP error -32001: )?(?:tool call |request |connection )?(?:timeout|timed out|etimedout)(?:$|[\s:.,])/i.test(message)) return "Изтече времето";
    if (/^(?:MCP error -32602: )?(?:validation(?:[ _]error)?|invalid params)(?:$|[:.,])/i.test(message)) return "Грешни параметри";
    if (/^(?:error: )?(?:task[ _])?not[ _]found(?:$|[\s:.,])/i.test(message)) return "Не е намерено";
    // Kaneo shape: a path, then the fixed words. The path itself is never copied out.
    if (/^\/[\w\-./]*: (?:task )?not found\.?$/i.test(message.trim())) return "Не е намерено";
    if (/^\/[\w\-./?=&]*: (?:\w+: )?invalid [\w ]{0,40}\.?$/i.test(message.trim())) return "Грешни параметри";
  }
  return TOOL_ERROR;
}

/** Collector.acts resolves agentKey against agents and gateways first. A service account is only a fallback. */
export async function archestraActions(t: Target): Promise<Reading> {
  const page = await getJson(`${t.url}/api/mcp-tool-calls?limit=100`, archestraHeaders(t));
  // Listing tools is housekeeping between programs, not something somebody did.
  const calls = list(isObject(page) ? page.data : undefined, "tool calls").filter((c) => c.method === "tools/call");
  const caller = (c: Json) => text(c.userName, 80) ?? text(c.appName, 80);
  const names = calls.some((c) => !caller(c) && idPart(c.serviceAccountId)) ? await serviceAccountNames(t) : undefined;
  const acts = calls.flatMap((c): Act[] => {
    const [id, at, server] = [idPart(c.id), time(c.createdAt), text(c.mcpServerName, 60)];
    if (!id || !at || (!server && !idPart(c.agentId))) return [];
    // "server__tool": the server is named on its own, so only the tool is left.
    const tool = isObject(c.toolCall) ? text(text(c.toolCall.name, 200)?.split("__").at(-1), 120) : undefined;
    // Missing or redacted output is not evidence that the call succeeded.
    const result = isObject(c.toolResult) ? c.toolResult : undefined;
    const error = result?.isError === true || result?.error != null;
    const success = !result?.__redacted && (result?.isError === false || (result?.isError === undefined && Array.isArray(result?.content)));
    // A caller id we cannot resolve is still a fact worth saying in words: built-in and
    // personal-scope callers are not in the lists this key can read, and agent:admin is
    // far too broad for a read-only collector. Never invent a name, never show the id.
    const who = caller(c) ?? names?.get(idPart(c.serviceAccountId) ?? "")
      ?? (idPart(c.serviceAccountId) ? "Служебен акаунт без видимо име"
        : idPart(c.agentId) ? "Агент без видимо име" : undefined);
    return [{
      id: `call/${id}`, from: "actions", at, who, agentKey: idPart(c.agentId), server,
      what: !server ? "MCP извикване без име на сървъра" : tool ? `Ползва ${tool} от ${server}` : `Ползва инструмент от ${server}`,
      result: error ? "failed" : success ? "allowed" : "unclear",
      why: error && result ? toolFailure(result) : undefined,
    }];
  });
  return logReading(acts);
}

const NO = new Set(["deny", "denied", "block", "blocked", "reject", "rejected", "refuse", "refused"]);
const YES = new Set(["ok", "allow", "allowed", "approve", "approved", "accept", "accepted"]);

/** A completed check can label data as suspicious without blocking the action. Never copy recipients or raw answers. */
function consultDecision(consult: Json): Pick<Act, "result" | "why"> {
  if (consult.outcome !== "answered") {
    const why = consult.outcome === "timeout" ? "Времето за проверката изтече." : `Проверката не завърши (${idPart(consult.outcome) ?? "без причина"}).`;
    return { result: "suspicious", why };
  }
  const answer = isObject(consult.answer) ? consult.answer : {};
  const said = text(answer.verdict ?? answer.decision, 20)?.toLowerCase() ?? "";
  if (NO.has(said)) return { result: "blocked", why: "Правилата спряха действието." };
  if (!("delta" in answer || "requires" in answer)) {
    if (YES.has(said)) return { result: "allowed" };
    return { result: "unclear", why: "Записано е, но не разбираме дали е пуснато или спряно. Виж в Archestra." };
  }

  const { trust, audience } = isObject(answer.delta) ? answer.delta : {};
  const changes: string[] = [];
  if (trust === "trusted") changes.push("Доверието е повишено: данните са надеждни.");
  if (trust === "suspicious") changes.push("Доверието е понижено: данните са подозрителни.");
  if (audience === "internal") changes.push("Само за вътрешно ползване.");
  if (audience === "public") changes.push("Разрешено е публично споделяне.");
  if (audience === "self") changes.push("Само за лично ползване.");
  if (Array.isArray(audience)) changes.push("Само за посочените получатели.");
  return { result: "allowed", why: changes.join(" ") || "Без промяна в доверието и видимостта." };
}

/** What Guardrails recorded: its checks, and the reports of agents that a rule stopped. */
export async function archestraGuardrails(t: Target): Promise<Reading> {
  const page = await getJson(`${t.url}/api/openappa/guardrail-events?limit=100`, archestraHeaders(t));
  const acts = list(isObject(page) ? page.data : undefined, "guardrail events").flatMap((e): Act[] => {
    if (e.type === "yell" && isObject(e.yell)) {
      const { yell } = e;
      const [id, at] = [idPart(yell.id), time(yell.createdAt)];
      if (!id || !at) return [];
      return [{
        id: `yell/${id}`, from: "guardrails", at, agentKey: idPart(yell.agentId),
        who: text(isObject(yell.agent) ? yell.agent.name : isObject(yell.caller) ? yell.caller.name : undefined, 80),
        what: time(yell.resolvedAt) ? "Каза, че правилата му пречат. Вече е прегледано" : "Каза, че правилата му пречат да си свърши работата",
        result: time(yell.resolvedAt) ? "allowed" : "suspicious", why: text(yell.message, 400),
      }];
    }
    if (e.type !== "consult" || !isObject(e.consult)) return [];
    const { consult } = e;
    const [id, at] = [idPart(consult.id), time(consult.createdAt)];
    if (!id || !at) return [];
    return [{
      id: `consult/${id}`, from: "guardrails", at, agentKey: idPart(consult.agentId),
      who: text(isObject(e.agent) ? e.agent.name : undefined, 80),
      what: `Проверка от ${text(consult.externalName, 80) ?? "Guardrails"}`,
      ...consultDecision(consult),
    }];
  });
  return logReading(acts);
}

const amount = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined);

export async function archestraLimits(t: Target): Promise<Reading> {
  const limits = list(await getJson(`${t.url}/api/limits`, archestraHeaders(t)), "limits");
  const reached = limits.filter((l) => {
    const max = amount(l.limitValue);
    const used = isObject(l.throughputUsage) ? amount(l.throughputUsage.currentUsage)
      : Array.isArray(l.modelUsage) ? l.modelUsage.filter(isObject).reduce((sum, m) => sum + (amount(m.cost) ?? 0), 0) : undefined;
    return max !== undefined && used !== undefined && used >= max;
  }).length;
  return { rows: [], facts: [{ label: "Лимити", value: String(limits.length) }, { label: "Достигнати лимити", value: String(reached) }] };
}

const AGENT_NUMBERS = [["Сесии за 24 часа", "sessions"], ["Заявки за 24 часа", "requests"], ["Грешки на модела за 24 часа", "failedRequests"], ["Ползвани инструменти за 24 часа", "toolCalls"], ["Разход за 24 часа", "billedCost"]] as const;
const numbers = (agent: string, row: Json) => AGENT_NUMBERS.map(([label, field]) => {
  const n = amount(row[field]);
  return { agent, label, value: n === undefined ? "Не се чете" : field === "billedCost" ? `$${n.toFixed(2)}` : String(n) };
});

export async function archestraUsage(t: Target): Promise<Reading> {
  let usageGap: UsageGap | undefined;
  const [answer, byAgent] = await Promise.all([
    getJson(`${t.url}/api/statistics/overview?timeframe=24h`, archestraHeaders(t)),
    getJson(`${t.url}/api/statistics/agent-usage?timeframe=24h&groupBy=agent`, archestraHeaders(t)).catch((error) => {
      usageGap = error instanceof ReadError ? error.trouble : "unreadable";
      return null;
    }),
  ]);
  const [requests, tokens, cost] = isObject(answer) ? [amount(answer.totalRequests), amount(answer.totalTokens), amount(answer.totalCost)] : [];
  if (requests === undefined || tokens === undefined || cost === undefined) throw new ReadError("unreadable", "usage has another shape");
  // Without member:read Archestra answers with the caller's own usage and does not say so. Then its total is
  // smaller than that of the whole factory, and no agent gets a number.
  const seen = isObject(byAgent) && isObject(byAgent.totals) && Array.isArray(byAgent.data) ? amount(byAgent.totals.requests) : undefined;
  const whole = seen !== undefined && seen >= requests * 0.9;
  if (!whole) usageGap ??= seen === undefined ? "unreadable" : "partial";
  // Only a unique agent row measures usage. A missing row, duplicate or client total cannot establish even zero.
  const measured = whole ? list((byAgent as Json).data, "usage by agent").filter(r => r.kind !== "client") : [];
  const perAgent = !whole ? [] : [...numbers("", {}), ...Array.from(Map.groupBy(measured, r => idPart(r.agentId)))
    .flatMap(([id, rows]) => id && rows.length === 1 ? numbers(id, rows[0]!) : [])];
  // A connected client with no attributable agent ID is not a zero-cost agent. Never split totals by name or type.
  const days = measured.flatMap((r) => {
    const agent = idPart(r.agentId);
    if (!agent) return [];
    return [{ agent, values: { requests: amount(r.requests), sessions: amount(r.sessions), toolCalls: amount(r.toolCalls), failedRequests: amount(r.failedRequests),
      totalTokens: amount(r.totalTokens), billedCost: amount(r.billedCost), subscriptionCost: amount(r.subscriptionCost) } }];
  });
  return { rows: [], days, usageGap, facts: [...perAgent,
    ...(whole ? [] : [{ label: "Разход по агент", value: "Не се чете. Трябва member:read" }]),
    { label: "Заявки за 24 часа", value: String(requests) }, { label: "Токени за 24 часа", value: String(tokens) },
    { label: "Разход за 24 часа", value: `$${cost.toFixed(2)}` },
  ] };
}

/* ---------- 9Router ---------- */

/** The list shows what can be asked for, not whether a model answers. The rows say so. */
export async function ninerouter(t: Target, probes?: Config["probes"]): Promise<Reading> {
  const answer = await getJson(`${t.url}/v1/models`, { Authorization: `Bearer ${t.key}` });
  const models = list(isObject(answer) ? answer.data : undefined, "models");
  if (models.length === 0) throw new ReadError("unreadable", "the list of models is empty");
  const rows = models.filter((m) => m.owned_by === "combo").flatMap((m) => row("ninerouter", "combo", m.id, m.id, {
    kind: "model", state: "ok", about: "Комбинация от модели. Тук се вижда, че е настроена, не дали всеки модел отговаря.",
  }));
  // Only a selected, currently listed model gets a separate row. A provider is not a model.
  for (const a of probes?.aliases ?? []) {
    if (!a.node.startsWith("ninerouter/model/") || (!probes?.paid && a.cost !== "free")) continue;
    if (models.some((m) => m.owned_by !== "combo" && m.id === a.route)) {
      rows.push(...row("ninerouter", "model", a.node.slice("ninerouter/model/".length), a.route, { kind: "model", state: "ok" }));
    }
  }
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

/** Versions and starts of the apps. Read together with the state, so a change is seen in the minute in which it shows. */
function appMarks(r: Json): Row["marks"] {
  const word = (v: unknown) => (typeof v === "string" && v.length >= 6 && v.length <= 128 && v !== "HEAD" ? v : undefined);
  // The hash is made by Coolify at a deploy. It is compared, never shown.
  return { version: word(r.git_commit_sha), config: word(r.config_hash), startedAt: time(r.last_restart_at) };
}

/** When each app was last deployed. One question per app, so it is asked every 5 minutes and only for apps, not for databases. */
const DEPLOYS_EVERY_MS = 5 * 60_000;
export function coolifyDeploys(now = Date.now) {
  let next = 0;
  let known = new Map<string, string>();
  return async (t: Target, apps: string[]): Promise<Map<string, string>> => {
    if (now() < next) return known;
    next = now() + DEPLOYS_EVERY_MS;
    const headers = { Authorization: `Bearer ${t.key}` };
    const fresh = new Map(known);
    for (let i = 0; i < Math.min(apps.length, 80); i += 8) {
      await Promise.all(apps.slice(i, i + 8).map(async (id) => {
        const answer = await getJson(`${t.url}/api/v1/deployments/applications/${id}?take=5`, headers).catch(() => null);
        const done = isObject(answer) && Array.isArray(answer.deployments) ? answer.deployments.filter(isObject).filter((d) => d.status === "finished") : [];
        const last = done.map((d) => time(d.finished_at) ?? time(d.updated_at)).filter((v) => v !== undefined).sort().at(-1);
        if (last) fresh.set(id, last);
      }));
    }
    return (known = fresh);
  };
}

/** Archived in Coolify means gone from Live OS entirely (Kostadin, 2027-01-02):
 * no row, no stopped count, no security problem, whatever state it is in. */
const ARCHIVE_ENV = new Set(["archive", "archived", "архив"]);

export async function coolify(t: Target, deploys?: ReturnType<typeof coolifyDeploys>, volumeReader?: Target): Promise<Reading> {
  const headers = { Authorization: `Bearer ${t.key}` };
  const [answer, serversAnswer, vulnAnswer, appsAnswer, servicesAnswer, databasesAnswer, projectsAnswer] = await Promise.all([
    getJson(`${t.url}/api/v1/resources`, headers),
    getJson(`${t.url}/api/v1/servers`, headers).catch(() => null),
    getJson(`${t.url}/api/v1/vulnerabilities`, headers).catch(() => null),
    getJson(`${t.url}/api/v1/applications`, headers).catch(() => null),
    getJson(`${t.url}/api/v1/services`, headers).catch(() => null),
    getJson(`${t.url}/api/v1/databases`, headers).catch(() => null),
    getJson(`${t.url}/api/v1/projects`, headers).catch(() => null),
  ]);
  const archivedIds = new Set<string>();
  const archivedEnvs = new Set<string>();
  const archivedEnvIds = new Set<number>();
  let archiveKnown = false;
  // Real Coolify lists carry environment_id (number), not environment_name:
  // resolve archive environments through projects -> environments.
  const projectRows = Array.isArray(projectsAnswer) ? projectsAnswer.filter(isObject) : [];
  await Promise.all(projectRows.flatMap((pr) => typeof pr.uuid === "string" ? [
    getJson(`${t.url}/api/v1/projects/${pr.uuid}/environments`, headers).catch(() => null)
      .then((envs) => {
        for (const e of Array.isArray(envs) ? envs.filter(isObject) : []) {
          if (ARCHIVE_ENV.has(String(e.name ?? "").trim().toLowerCase())) {
            if (typeof e.id === "number") archivedEnvIds.add(e.id);
            if (typeof e.uuid === "string") archivedEnvs.add(e.uuid);
          }
        }
      }),
  ] : []));
  for (const part of [appsAnswer, servicesAnswer, databasesAnswer]) {
    const rowsInPart = Array.isArray(part) ? part.filter(isObject)
      : isObject(part) && Array.isArray(part.data) ? part.data.filter(isObject) : [];
    if (Array.isArray(part) || (isObject(part) && Array.isArray(part.data))) archiveKnown = true;
    for (const r of rowsInPart) {
      if (ARCHIVE_ENV.has(String(r.environment_name ?? "").trim().toLowerCase())
        || (typeof r.environment_id === "number" && archivedEnvIds.has(r.environment_id))) {
        if (typeof r.uuid === "string") archivedIds.add(r.uuid);
        if (typeof r.environment_uuid === "string") archivedEnvs.add(r.environment_uuid);
      }
    }
  }
  const resources = list(answer, "resources").filter((r) => !archivedIds.has(String(r.uuid)));
  const [deployed, inventory] = await Promise.all([
    deploys?.(t, resources.filter((r) => r.type === "application").flatMap((r) => idPart(r.uuid) ?? [])),
    coolifyInventory(resources, volumeReader),
  ]);
  const rows = resources.flatMap((r) => {
    const [status = "", health = ""] = String(r.status ?? "").split(":");
    const known = Object.hasOwn(COOLIFY, status) ? COOLIFY[status] : undefined;
    if (!known) return []; // a status we do not know is not guessed
    return row("coolify", "app", r.uuid, r.name, {
      kind: String(r.type).startsWith("standalone-") ? "store" : "service",
      ...known,
      marks: { ...appMarks(r), deployedAt: deployed?.get(String(r.uuid)) },
      ...(status === "running" && health === "unhealthy" ? { issues: 1, about: "Работи, но проверката на здравето му не минава." } : {}),
    });
  });
  const running = rows.filter((r) => r.state === "ok").length;
  const stopped = rows.filter((r) => r.state === "stopped").length;
  const serversReadable = Array.isArray(serversAnswer) || (isObject(serversAnswer) && Array.isArray(serversAnswer.servers));
  const servers = serversReadable ? list(serversAnswer, "servers") : [];
  const unreachable = servers.filter((srv) => srv.is_reachable === false || srv.is_usable === false).length;

  const vulnRows = isObject(vulnAnswer) && Array.isArray(vulnAnswer.resources)
    ? list(vulnAnswer.resources, "vulnerabilities").filter((r) => !archivedIds.has(String(r.uuid)) && !archivedEnvs.has(String(r.environment_uuid)))
    : null;
  // The runtime inventory, the security report and the number of findings are different populations.
  const security = (vulnRows ?? []).map((r) => (isObject(r.security) ? r.security : {}));
  const alerts = security.filter((sec) => SECURITY_ALERT.has(String(sec.status)));
  const noFix = security.filter((sec) => sec.status === "no_fix").length;
  const exploited = security.reduce((sum, sec) => sum + (count(sec.exploited_count) ?? 0), 0);
  const checkNeeded = security.filter((sec) => sec.status === "check_needed").length;
  const unknown = security.length - alerts.length - checkNeeded - security.filter((s) => s.status === "ok").length;
  const failed = rows.length - running - stopped;
  const unhealthy = rows.filter(r => r.state === "ok" && r.issues).length;
  const ratio = (n: number, total: number) => `${n} от ${total}`;
  const stats = [
    { label: "Машини", value: serversReadable ? String(servers.length) : "Не се чете" },
    { label: "Работещи ресурси", value: ratio(running, resources.length) },
    ...(unhealthy ? [{ label: "От работещите · с проблем в проверката", value: ratio(unhealthy, running) }] : []),
    { label: "Спрени ресурси", value: ratio(stopped, resources.length) },
    ...(failed ? [{ label: "Ресурси с грешка", value: ratio(failed, resources.length) }] : []),
    ...(resources.length > rows.length ? [{ label: "Без потвърден статус", value: ratio(resources.length - rows.length, resources.length) }] : []),
    ...(security.length ? [
      { label: "Сигурност · записи с проблем", value: ratio(alerts.length, security.length) },
      ...(noFix ? [{ label: "От тях без поправка", value: ratio(noFix, alerts.length) }] : []),
      ...(checkNeeded ? [{ label: "Записи за проверка", value: ratio(checkNeeded, security.length) }] : []),
      ...(unknown ? [{ label: "Непроверени или неясни записи", value: ratio(unknown, security.length) }] : []),
      ...(exploited ? [{ label: "Експлоатирани уязвимости · сбор по записи", value: String(exploited) }] : []),
    ] : [{ label: "Справка за сигурността", value: vulnRows ? "Без записи" : "Не се чете" }]),
  ];
  const blockedReason = alerts.length
    ? `Сигурност: ${ratio(alerts.length, security.length)} записа са с проблем. Броят на уязвимостите е отделен от броя на ресурсите.`
    : unreachable
      ? `${unreachable} ${unreachable === 1 ? "машина не отговаря" : "машини не отговарят"} на Coolify.`
      : undefined;
  rows.push({
    id: "coolify", kind: "system",
    state: blockedReason ? "blocked" : "ok",
    blockedReason,
    issues: security.length ? checkNeeded + unknown : resources.length || !vulnRows ? 1 : 0,
    about: !vulnRows ? "Алертите за сигурност не се четат в момента." : "Ресурсите са приложения, услуги и бази. Справката за сигурност е отделен списък и може да не включва всички ресурси.",
    unproven: !vulnRows || !serversReadable || !archiveKnown || (resources.length > 0 && !security.length),
    stats,
  });
  return { rows, storage: { coolify: inventory } };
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

/** The caller provides fixed tool names, never names taken from an MCP response. */
export interface ToolCall { name: string; args?: Json; onlyIfListed?: boolean; requiresResult?: number }
export class UnlistedTool extends ReadError {
  constructor(complete: boolean) {
    super("denied", "Metadata catalogue not exposed");
    this.complete = complete;
  }
  readonly complete: boolean;
}

/** One MCP session, many tool calls. A failed call is returned as its error, the rest still run. */
export async function callEach(t: Target, calls: ToolCall[], signal?: AbortSignal): Promise<(unknown | Error)[]> {
  const headers: Record<string, string> = { Accept: "application/json, text/event-stream", ...(t.key ? { Authorization: `Bearer ${t.key}` } : {}) };
  const send = async (id: number | null, method: string, params: Json) => {
    if (signal?.aborted) throw new ReadError("unreachable", "metadata deadline");
    const answer = await request(t.url, headers, { jsonrpc: "2.0", ...(id === null ? {} : { id }), method, params },
      signal ? 1024 * 1024 : undefined, signal);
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
  const need = new Set(calls.filter((c) => c.onlyIfListed).map((c) => c.name));
  // Optional readers may follow up to three cursors, with or without a deadline: pillars()
  // has no signal, and a first-page-only scan falsely marks Brain/Corpus partial when their
  // catalogue tools sit on a later page. The scan stops as soon as every needed tool is
  // advertised; never call a tool that wasn't advertised or retain the catalogue itself.
  const cursors = new Set<string>();
  let cursor: string | undefined, complete = false, validPages = true;
  let listError: unknown;
  for (let page = 0; need.size && page < 4; page++) {
    try {
      const list = await send(-1 - page, "tools/list", cursor ? { cursor } : {});
      if (list?.isError === true || !Array.isArray(list?.tools)) break;
      for (const tool of list.tools) {
        if (isObject(tool) && typeof tool.name === "string" && tool.name.trim()) need.delete(tool.name);
        else validPages = false;
      }
      const next = list.nextCursor;
      if (next == null || next === "") { complete = validPages; break; }
      if (typeof next !== "string" || next.length > 2048 || cursors.has(next)) break;
      cursors.add(next);
      cursor = next;
    } catch (error) { listError = error; break; }
  }
  for (const [i, call] of calls.entries()) {
    try {
      if (call.onlyIfListed && need.has(call.name)) {
        if (listError instanceof ReadError && listError.trouble !== "unreadable") throw listError;
        throw new UnlistedTool(complete);
      }
      if (call.requiresResult !== undefined && results[call.requiresResult] instanceof Error) throw results[call.requiresResult];
      const result = await send(i + 2, "tools/call", { name: call.name, arguments: call.args ?? {} });
      if (result?.isError === true) throw new ReadError("unreadable", `tool ${call.name} answered with an error`);
      if (isObject(result?.structuredContent)) {
        const structured = result.structuredContent;
        // Some servers wrap the answer: {results: [...]}, {result: [...]} or {result: "<json>"}.
        // Baalda's cursor is a sibling of results. Unwrapping that array silently loses the next page.
        if ((call.name.startsWith("baalda__") || call.name.startsWith("omnigraph__")) && isObject(structured.result)) results.push(structured.result);
        else if (call.name.startsWith("baalda__") && Array.isArray(structured.results)) results.push(structured);
        else if (Array.isArray(structured.results)) results.push(structured.results);
        else if (Array.isArray(structured.result)) results.push(structured.result);
        else if (typeof structured.result === "string") results.push(parse(structured.result));
        else results.push(structured);
      }
      else {
        const part = Array.isArray(result?.content) ? result.content.filter(isObject).find((c) => c.type === "text") : undefined;
        const parsed = parse(String(part?.text ?? ""));
        // Some servers wrap their JSON answer in a "result" string.
        if (call.name.startsWith("omnigraph__") && isObject(parsed) && !parsed.error && isObject(parsed.result)) results.push(parsed.result);
        else results.push(isObject(parsed) && typeof parsed.result === "string" ? parse(parsed.result) : parsed);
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
  task_update: { channel: "reports", level: "info" },
  task_done: { channel: "reports", level: "info" },
  bot_stuck: { channel: "alerts", level: "blocked" },
  approval_request: { channel: "alerts", level: "attention" },
  decision: { channel: "reports", level: "info" },
  approved: { channel: "reports", level: "info" },
  approval_decision: { channel: "reports", level: "info" },
};

const eventList = (answer: unknown) =>
  Array.isArray(answer) ? answer : isObject(answer) ? EVENT_LISTS.map((k) => answer[k]).find(Array.isArray) : undefined;

/**
 * An event without an id, a title, a time or a known channel or type is quarantined:
 * counted in `report.rejected` and shown on the Notify row, never silently dropped,
 * and never allowed to blind every other event (2027-01-01: one new type, task_done,
 * hid Notify and approvals for 5 hours). `--probe` prints field names, without values.
 */
const PROBE = /^[\[(]?(?:TEST|ТЕСТ)[\])]?(?=[\s:.,!–—-]|$)/u;
/** Capital letters only: "Тестовете минаха" and "Test run finished" are real reports. The body counts only for plain information, never for an alarm. */
function isProbe(e: unknown): boolean {
  if (!isObject(e)) return false;
  const starts = (v: unknown) => typeof v === "string" && PROBE.test(v.trim());
  return starts(e.title ?? e.subject) || (String(e.type).trim().toLowerCase() === "info" && starts(e.body ?? e.message ?? e.text));
}

/**
 * A retry publishes the same report or lesson again under the same `ref_id`. It is one message, the newest one.
 * Only for plain reports and lessons of one sender: alarms, requests, decisions and task updates are each an event of their own.
 */
function refOf(event: Json, item: Item): string | undefined {
  const ref = typeof event.ref_id === "string" || typeof event.ref_id === "number" ? String(event.ref_id).trim() : "";
  const plain = item.channel === "learning" || (item.channel === "reports" && String(event.type).trim().toLowerCase() === "info");
  return ref && plain ? JSON.stringify([item.channel, item.source, ref]) : undefined;
}

/** `ignored`: ids of events that the operator named. Notify has no tool to delete one. */
export function readEvents(answer: unknown, ignored: ReadonlySet<string> = new Set(), report?: { rejected: number }): Item[] {
  const raw = eventList(answer);
  if (!raw) throw new ReadError("unreadable", "Notify events have another shape");
  // Probe messages from wiring the channel up ("TEST", "TEST доклад: ...") are not reports.
  const real = raw.filter((e) => !isProbe(e) && !(isObject(e) && ignored.has(String(eventId(e) ?? ""))));
  const items = real.flatMap((e): { item: Item; ref?: string }[] => {
    const event = isObject(e) ? e : {};
    const id = idPart(eventId(event));
    const title = text(event.title ?? event.subject ?? event.message ?? event.text, 200);
    const body = text(event.body ?? event.details ?? (event.title || event.subject ? event.message ?? event.text : undefined), 4000);
    const occurredAt = eventTime(event);
    const typed = lookup(NOTIFY_TYPE, event.type);
    const level = lookup(LEVEL, event.level ?? event.severity ?? event.priority) ?? typed?.level;
    const channel = lookup(CHANNEL, event.channel ?? event.topic ?? event.category) ?? typed?.channel
      ?? lookup(CHANNEL, event.type) ?? (level && level !== "info" ? "alerts" : undefined);
    if (!id || !title || !occurredAt || !channel) { if (report) report.rejected += 1; return []; }
    const item: Item = { id: `notify/${id}`, approvalNotice: String(event.type).trim().toLowerCase() === "approval_request" ? true : undefined, channel, level: level ?? (channel === "alerts" ? "attention" : "info"), title, body: withoutRequest(body), source: text(event.source ?? event.sender ?? event.agent, 60) ?? "Notify", occurredAt };
    // Some lessons are only a long message. Never lose the rest at the 200-character title boundary.
    if (!item.body && !item.approvalNotice && (channel === "learning" || (channel === "reports" && event.type === "info"))) {
      const longer = text(event.title ?? event.subject ?? event.message ?? event.text, 4000);
      if (longer && longer.length > 200) item.body = withoutRequest(longer);
    }
    return [{ item, ref: refOf(event, item) }];
  });
  // Smart alarms (Kostadin, 2027-01-02): a later task_done/report naming the
  // same reference (LIVEOS-FIX-J3-20270102, #366) resolves the earlier alarm
  // at once; the 12-hour window stays only for unresolved alarms.
  const refTokens = (text: string) => new Set(text.match(/#\d+|[A-Z][A-Z0-9]+(?:-[A-Z0-9]+)+/g) ?? []);
  const resolvedAt = new Map<string, string>();
  for (const { item } of items) {
    if (item.channel === "alerts") continue;
    for (const tok of refTokens(`${item.title} ${item.body ?? ""}`)) {
      if (!resolvedAt.has(tok) || resolvedAt.get(tok)! < item.occurredAt) resolvedAt.set(tok, item.occurredAt);
    }
  }
  for (const { item } of items) {
    if (item.channel !== "alerts" || item.approvalNotice) continue;
    for (const tok of refTokens(`${item.title} ${item.body ?? ""}`)) {
      // A repair alarm may carry a shortened reference (LIVEOS-FIX) for the
      // full one in the closing report (LIVEOS-FIX-J3-20270102).
      const at = resolvedAt.get(tok)
        ?? [...resolvedAt].find(([ref]) => ref.startsWith(`${tok}-`))?.[1];
      if (at && at > item.occurredAt) { item.transition = "recovered"; break; }
    }
  }
  const refs = new Set<string>();
  return items.sort((a, b) => b.item.occurredAt.localeCompare(a.item.occurredAt))
    .filter(({ ref }) => !ref || (!refs.has(ref) && refs.add(ref)))
    .map(({ item }) => item).slice(0, 900);
}

export async function notify(t: Target, tools: Config["notifyTools"], ignored?: ReadonlySet<string>): Promise<Reading> {
  const [status, events] = await callTools(t, [tools.status, tools.events]);
  const report = { rejected: 0 };
  const items = readEvents(events, ignored, report);
  // Everything quarantined is not an empty feed: keep the earlier messages and say so.
  if (report.rejected && !items.length) throw new ReadError("unreadable", "a Notify event has another shape");
  const bad = isObject(status) && (status.ok === false || status.healthy === false || ["error", "down", "failed", "unhealthy"].includes(String(status.status).toLowerCase()));
  return {
    rows: [{
      id: "ops-scripts/service/notify", parentId: "ops-scripts", label: "Notify", kind: "service", state: bad ? "blocked" : "ok",
      about: report.rejected ? `Изпраща алармите и докладите. ${report.rejected} съобщения не се разпознават и са отделени, останалите се четат.` : "Изпраща алармите и докладите.",
      issues: report.rejected || undefined,
      blockedReason: bad ? "Notify казва, че не е наред." : undefined,
    }],
    items,
    requests: readRequests(eventList(events)),
    work: notifyWork(eventList(events)),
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
  blockedBy?: string;
  children?: Row[];
}

const stat = (label: string, value: unknown) =>
  count(value) === undefined ? [] : [{ label, value: String(value) }];

/** The servers this program itself calls every minute, below. Their "last used" is often only us. */
const OURS = ["hindsight", "nocodb", "duckdbcorpusread", "omnigraph", "baalda", "nodcontrol", "archestra"];
export const calledByUs = (label: string | undefined) => {
  const name = (label ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
  return OURS.some((o) => name.includes(o));
};

/**
 * Brain, Register, Corpus, OmniGraph, Baalda, Nod, OpenMausBot and the vault,
 * counted through the live-os-collector gateway in Archestra. Only counts and
 * names of containers are taken, never contents. One pillar failing does not
 * hide the others: it shows as blocked with the reason, the rest stay live.
 */
export async function pillars(t: Target, gatewaySlug: string): Promise<Reading> {
  const gateway: Target = { url: `${t.url}/v1/mcp/${gatewaySlug}`, key: t.key };
  const listWorkspaces = { name: "nocodb__listworkspaces" };
  const calls: ToolCall[] = [
    { name: "hindsight__list_documents", args: { limit: 1 } },
    { name: "hindsight__list_tags", args: { limit: 1 } },
    listWorkspaces,
    { name: "duckdb_corpus_read__list_tables" },
    { name: "omnigraph__graphs" },
    { name: "baalda__list_vaults" },
    { name: "nod_control__health" },
    { name: "nod_control__list_bots" },
    { name: "archestra__list_runtime_credentials" },
    { name: "hindsight__list_banks", onlyIfListed: true },
    { name: "duckdb_corpus_read__list_collections", onlyIfListed: true },
  ];
  const [docs, tags, workspaces, tables, graphs, vaults, nodHealth, bots, credentials, banks, collections] = await callEach(gateway, calls);
  const ok = (v: unknown): v is Json => isObject(v) && !(v instanceof Error);
  const absent = (v: unknown) => v instanceof UnlistedTool && v.complete;
  const docsOk = ok(docs) && !docs.error && docs.success !== false && (Array.isArray(docs.items) || count(docs.total) !== undefined);
  const tableReply = ok(tables) && tables.success === true ? tables : undefined;
  const corpusTables = catalogue(tableReply, "tables");
  const corpusCollections = corpusTables && Array.isArray(tableReply?.collections) ? tableReply.collections : collections;
  const storage: Reading["storage"] = {
    brain: brainInventory(banks, absent(banks) && docsOk), omnigraph: graphInventory(graphs), vault: vaultInventory(credentials),
    corpus: corpusInventory(tables, corpusCollections, absent(corpusCollections)),
    register: { groups: [], gap: "unreadable" },
  };
  const failed = (what: string): PillarReading => ({
    state: "blocked",
    blockedBy: "archestra",
    blockedReason: `${what} не се чете през Archestra в момента.`,
  });

  const brain: PillarReading = docsOk
    ? { state: "ok", stats: [...stat("Документи", docs.total), ...(ok(tags) ? stat("Тагове", tags.total) : [])] }
    : failed("Brain");

  // Retry only the unreadable Register step, never the whole pillar sweep.
  // One readable page already proves reachability, even if the inventory is partial.
  const registerPages = async (queries: ToolCall[], initial?: unknown[]) => {
    const read = () => callEach(gateway, queries).catch(() => []);
    const page = (answer: unknown) => catalogue(answer, "list");
    const first = (initial ?? await read()).map(page);
    return first.some(Boolean) ? first : (await read()).map(page);
  };
  let register: PillarReading = failed("Register");
  const [spaces] = await registerPages([listWorkspaces], [workspaces]);
  if (spaces?.rows.length) {
    const ids = spaces.rows.slice(0, 5).flatMap(s => idPart(s.id) ?? []);
    const pages = ids.length ? await registerPages(ids.map(workspaceId => ({ name: "nocodb__listbases", args: { workspaceId } }))) : [];
    if (pages.some(Boolean)) {
      const allBases = pages.flatMap(p => p?.rows ?? []);
      // A shared base can appear in several workspaces. Never merge two different IDs by title.
      const byId = Map.groupBy(allBases, (b) => idPart(b.id));
      const more = spaces.more || spaces.rows.length !== pages.length || pages.some(p => !p || p.more) || byId.has(undefined)
        || [...byId.values()].some((copies) => copies.some((b) => b.title !== copies[0]?.title));
      const baseRows = [...byId].flatMap(([id, copies]) => id ? [copies[0]!] : []);
      const tableLists = baseRows.length ? await callEach(gateway, baseRows.slice(0, 5).map(b => ({
        name: "nocodb__gettableslist", args: { baseId: b.id },
      }))).catch(() => []) : [];
      storage.register = registerInventory(baseRows, tableLists, more);
      register = {
        state: "ok", stats: [...stat("Бази", more ? undefined : baseRows.length), ...stat("Таблици", total(storage.register))],
        children: baseRows.flatMap(b => row("register", "base", b.id, storageName(b.title), { kind: "store", state: "ok" })),
      };
    }
  }

  const corpus: PillarReading = corpusTables
    ? {
        state: "ok",
        stats: stat("Таблици", storage.corpus?.groups[1]?.count),
        children: [...new Map(corpusTables.rows.map((tb) => [JSON.stringify([tb.schema ?? "main", tb.name]), tb])).values()].slice(0, 30).flatMap((tb) =>
          row("corpus", "table", `${String(tb.schema ?? "main")}.${String(tb.name ?? "")}`, storageName(tb.name), { kind: "store", state: "ok" })),
      }
    : ok(tables)
      ? { state: "ok", issues: 1, about: "Списъкът с таблиците не се чете в момента." }
      : failed("Corpus");

  const graphRows = catalogue(graphs, "graphs");
  const omnigraph: PillarReading = graphRows
    ? {
        state: "ok",
        stats: stat("Графи", graphRows.count),
        children: graphRows.rows.flatMap((g) => row("omnigraph", "graph", g.graph_id, g.graph_id === "brain" ? "brain" : storageName(g.display_name ?? g.graph_id), { kind: "store", state: "ok" })),
      }
    : failed("OmniGraph");

  const baalda: PillarReading = await baaldaSummary(vaults, (vaultId, cursor) => callEach(gateway, [
    { name: "baalda__list_notes", args: { vaultId, limit: 500, ...(cursor && { cursor }) } },
    ...(cursor ? [] : [{ name: "baalda__list_folders", args: { vaultId } }]),
  ])) ?? failed("Baalda");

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

  const definitions = catalogue(credentials, "credentials");
  const vault: PillarReading = definitions
    ? { state: "ok", stats: stat("Ключове в сейфа", definitions.count) }
    : failed("Сейфът");

  const byPillar: Record<string, PillarReading> = {
    brain, register, corpus, omnigraph, baalda, nod, openmausbot, vault,
  };
  const rows: Row[] = [];
  const links: Link[] = [];
  for (const [id, reading] of Object.entries(byPillar)) {
    rows.push({
      id, kind: "system", state: reading.state, issues: reading.issues,
      about: reading.about, blockedReason: reading.blockedReason, blockedBy: reading.blockedBy, stats: reading.stats,
    });
    rows.push(...(reading.children ?? []));
    links.push({ from: "archestra", to: id, active: false });
  }
  return { rows, links, storage };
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

const started = (uptime: unknown) => (count(uptime) ? new Date(Date.now() - Number(uptime) * 1000).toISOString() : undefined);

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
    marks: { startedAt: started(n.uptime) },
  }));
  rows.push({
    id: "proxmox", kind: "system",
    state: offline.length ? "blocked" : "ok",
    // A single measured host outage is the cause, not a second problem with the cluster.
    blockedBy: offline.length === 1 ? rows.find((r) => r.state === "blocked")?.id : undefined,
    blockedReason: offline.length ? `${offline.length} ${offline.length === 1 ? "машина не отговаря" : "машини не отговарят"}.` : undefined,
    stats: [
      { label: "Машини", value: String(nodes.length) },
      ...guestStats(guests),
    ],
  });
  const online = new Set(nodes.filter((n) => n.status === "online").map((n) => n.node));
  return { rows, links: [{ from: "archestra", to: "proxmox", active: false }], storage: { proxmox: proxmoxInventory(resources) },
    guests: guests.flatMap((g) => {
      const id = count(g.vmid);
      if (!id || g.template === 1 || g.template === true) return [];
      const state = online.has(g.node) && (g.status === "running" || g.status === "stopped") ? g.status : undefined;
      return [{ id, kind: g.type === "lxc" ? "lxc" : "qemu", name: typeof g.name === "string" ? g.name : "", state, hostUnconfirmed: !online.has(g.node) }];
    }) };
}
