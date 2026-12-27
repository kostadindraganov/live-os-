import { time } from "./approvals.mts";
import { scrub } from "../src/server/scrub.ts";
import type { Factory } from "../src/lib/contract.ts";
import type { Link, Row } from "./readers.mts";
import { CODEDEN_GATEWAYS as KNOWN } from "../src/lib/coding-gateways.ts";

const TYPES = new Map([...KNOWN].flatMap(([slug, name]) => [[slug.slice(3), name], [name.toLowerCase(), name]] as const));
for (const name of ["Codex CLI", "Pi CLI", "OpenCode CLI"]) TYPES.set(name.toLowerCase(), name);
const HOMES: Record<Factory, string> = { codeden: "kokimoto-SF", marshal: "Kokimoto Factory", unassigned: "Кодери по машини" };
const home = (name: string): Factory => {
  if (/^(codeden|kokimoto-sf|code-factory)$/i.test(name)) return "codeden";
  if (/^(marshal|kokimoto factory)$/i.test(name)) return "marshal";
  return "unassigned";
};

type Json = Record<string, unknown>;
const string = (s: unknown) => typeof s === "string" ? s.trim() : "";

export function archived(data: Json) {
  return data.archived === true || data.isArchived === true || !!time(data.archivedAt ?? data.archived_at) ||
    string(data.status).toLowerCase() === "archived" || /^\[archived\]/i.test(string(data.name));
}

/** Extract only these join hints before reading the next page. Do not retain the raw profile. */
export function profile(row: Row, data: Json) {
  const field = (name: string) => string(data[name] ?? (data.metadata as Json | null)?.[name] ??
    (Array.isArray(data.labels) ? data.labels.find((l) => l?.key === name)?.value : (data.labels as Json | null)?.[name]));
  const slug = string(data.slug).toLowerCase();
  const label = string(row.label).toLowerCase();
  const gatewaySlug = field("gatewaySlug").toLowerCase();
  const names = [gatewaySlug, slug, label];
  const alias = names.find((s) => KNOWN.has(s));
  const factory = field("factory");
  const type = field("codingType");
  const identity = field("codingAgentId");
  const host = field("machine");
  const machine = /^[a-z0-9][a-z0-9._-]{0,59}$/i.test(host) && scrub(host) === host ? host : undefined;
  // lastUsedAt also covers MCP handshakes and tools/list. A label or a running process is not work.
  const lastWorkAt = [data.lastSessionAt, data.lastCallAt, data.lastLlmCallAt].map(time)
    .filter((at) => at && Date.parse(at) <= Date.now()).sort().at(-1);
  const hint = names.find((s) => s.startsWith("sf-"));
  const coding = !!(factory || type || identity || hint || data.codingAgent === true || TYPES.has(label) ||
    /^coding([ _-]agent)?$/i.test(string(data.agentRole ?? data.role)));
  return {
    row, slug, alias, identity, machine, lastWorkAt, coding, gateway: row.kind === "client",
    declared: factory ? home(factory) : undefined,
    type: TYPES.get(type.toLowerCase()) ?? (type && type.length <= 40 && scrub(type) === type ? type : undefined),
    inferred: (alias && KNOWN.get(alias)) || TYPES.get(label) || (hint && TYPES.get(hint.slice(3))),
    agentId: field("agentId"), gatewayId: field("gatewayId"), gatewaySlug,
    status: string(data.status).toLowerCase(), disabled: data.enabled === false || archived(data),
  };
}

export type Member = ReturnType<typeof profile>;

function codingAgent(profile: Member, gateway?: Member): Row & { factory: Factory } {
  const { row } = profile;
  const factory = profile.declared ?? gateway?.declared ?? (profile.alias || gateway?.alias ? "codeden" : "unassigned");
  const statuses = [profile.status, gateway?.status];
  const stopped = row.state === "stopped" || profile.disabled || gateway?.disabled || statuses.some((s) => s === "stopped" || s === "disabled");
  const failed = statuses.some((s) => s === "error" || s === "failed" || s === "blocked");
  const busy = statuses.some((s) => s === "busy" || s === "active" || s === "working");
  const available = statuses.some((s) => s && ["ok", "idle", "ready", "free"].includes(s));
  const catalogOnly = !available && !stopped && !failed;
  const gate = gateway ?? (profile.gateway ? profile : undefined);
  const name = gate?.slug || gate?.row.label;
  const gatewayName = name && (name !== gate?.row.key || name === gate.alias) && name.length <= 60 && scrub(name) === name &&
    /^[\p{L}\p{N}][\p{L}\p{N} ._-]*$/u.test(name) ? name : undefined;
  const conflict = profile.machine && gateway?.machine && profile.machine.toLowerCase() !== gateway.machine.toLowerCase();
  const machine = conflict ? undefined : gateway?.machine ?? profile.machine;
  // CodeDen's five original gateways predate machine labels. This is inventory, not VM or session evidence.
  const machineByFactory = !machine && !conflict && factory === "codeden" && gate?.alias ? true : undefined;
  return {
    ...row, kind: "agent", factory, parentId: `factory/${factory}`,
    codingType: profile.type ?? gateway?.type ?? profile.inferred ?? gateway?.inferred ?? "Други",
    state: stopped ? "stopped" : failed ? "blocked" : "ok", busy: busy && !failed && !stopped ? true : undefined,
    catalogOnly, unproven: catalogOnly,
    blockedReason: failed && !stopped ? "Archestra отчита проблем с агента или връзката му." : undefined,
    about: profile.gateway ? "Кодиращ агент, свързан през Archestra." : row.about,
    lastUsedAt: [row.lastUsedAt, gateway?.row.lastUsedAt].sort().filter(Boolean).at(-1),
    gatewayKey: gate?.row.key, gatewayName,
    toolsCount: gate ? gate.row.toolsCount : row.toolsCount,
    profileToolsCount: gateway && row.toolsCount !== gateway.row.toolsCount ? row.toolsCount : undefined,
    scope: gate?.row.scope ?? row.scope,
    machine: machineByFactory ? "CODE-FACTORY" : machine, machineByFactory,
    lastWorkAt: [profile.lastWorkAt, gateway?.lastWorkAt].filter(Boolean).sort().at(-1),
  };
}

/** Join after pagination: a gateway and its agent can be on different pages. Never merge by type alone. */
export function groupProfiles(members: Member[]) {
  const byRef = new Map<string, Member | null>();
  const index = (id: string, g: Member) => byRef.set(id, byRef.has(id) && byRef.get(id) !== g ? null : g);
  for (const g of members) if (g.gateway) {
    if (g.row.key) index(`id:${g.row.key}`, g);
    if (g.slug) index(`slug:${g.slug}`, g);
    if (g.alias) index(`slug:${g.alias}`, g);
    if (g.agentId) index(`agent:${g.agentId}`, g);
    if (g.identity) index(`coding:${g.identity}`, g);
  }
  const resolve = (a: Member) => byRef.get(`coding:${a.identity}`) ?? byRef.get(`agent:${a.row.key}`) ?? byRef.get(`id:${a.gatewayId || a.row.key}`)
    ?? byRef.get(`slug:${a.gatewaySlug || a.alias || a.slug}`);
  const claims = Map.groupBy(members.filter((m) => !m.gateway), resolve);
  const identities = new Map<string, Row>();
  const rows: Row[] = [];
  const links: Link[] = [];
  const removed: string[] = [];
  const joined = new Set<Member>();
  const add = (member: Member, gateway?: Member, shared = false) => {
    const agent = codingAgent(member, gateway);
    if (shared) agent.gatewayAmbiguous = true;
    const identity = member.identity || gateway?.identity;
    if (identity) {
      const prior = identities.get(identity);
      if (prior) {
        // Two records claim a single worker. Count it once but don't attribute either gateway's private metrics.
        prior.key = prior.gatewayKey = prior.gatewayName = prior.machine = prior.lastWorkAt = undefined;
        prior.machineByFactory = prior.toolsCount = prior.profileToolsCount = prior.lastUsedAt = undefined;
        prior.gatewayAmbiguous = true;
        if (prior.id !== agent.id) removed.push(agent.id);
        return;
      }
      identities.set(identity, agent);
    }
    rows.push(agent);
    // A profile alone is not an MCP connection. VM power never comes from a gateway label.
    const connection = gateway ?? (member.gateway ? member : undefined);
    if (connection && !(agent.factory === "marshal" && (connection.disabled || connection.status === "disabled"))) {
      links.push({ from: agent.id, to: agent.parentId!, active: false });
    }
  };
  for (const a of members) if (!a.gateway) {
    const g = resolve(a);
    if (g && (a.coding || g.coding) && (claims.get(g)?.length ?? 0) > 1) {
      // A shared gateway cannot prove which agent spent money or invoked a tool.
      joined.add(g);
      removed.push(g.row.id);
      add(a, undefined, true);
    } else if (g && (a.coding || g.coding) && !joined.has(g) && (!a.identity || !g.identity || a.identity === g.identity) &&
      (!a.declared || !g.declared || a.declared === g.declared)) {
      joined.add(g);
      removed.push(g.row.id); // retire the former standalone client immediately, not after three snapshots
      add(a, g);
    } else if (a.coding) add(a);
    else rows.push(a.row);
  }
  for (const g of members) if (g.gateway && !joined.has(g)) {
    if (g.coding) add(g);
    else {
      rows.push(g.row);
      links.push({ from: "archestra", to: g.row.id, active: false });
    }
  }
  for (const factory of ["codeden", "marshal", "unassigned"] as const) {
    const agents = rows.filter((r) => r.factory === factory);
    if (!agents.length && factory !== "unassigned") continue;
    rows.push({ id: `factory/${factory}`, label: HOMES[factory], kind: "system", factory, state: "ok",
      about: factory === "codeden" ? "CodeDen · CODE-FACTORY" : factory === "marshal" ? "marshal" : undefined });
  }
  return { rows, links, removed };
}
