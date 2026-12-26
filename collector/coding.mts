import type { Factory } from "../src/lib/contract.ts";
import type { Link, Row } from "./readers.mts";

/** Only these exact gateway aliases establish ownership. An sf- prefix is a discovery hint, not ownership. */
const KNOWN = new Map([
  ["sf-claude", "Claude Code"], ["sf-codex", "Codex"], ["sf-opencode", "OpenCode"],
  ["sf-cursor", "Cursor"], ["sf-agy", "agy"],
]);
const TYPES = new Map([...KNOWN].flatMap(([slug, name]) => [[slug.slice(3), name], [name.toLowerCase(), name]] as const));
const HOMES: Record<Factory, string> = { codeden: "kokimoto-SF", marshal: "Kokimoto Factory", unassigned: "Неразпределени" };
const home = (name: string): Factory => {
  if (/^(codeden|kokimoto-sf|code-factory)$/i.test(name)) return "codeden";
  if (/^(marshal|kokimoto factory)$/i.test(name)) return "marshal";
  return "unassigned";
};

type Json = Record<string, unknown>;
const string = (s: unknown) => typeof s === "string" ? s.trim() : "";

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
  const hint = names.find((s) => s.startsWith("sf-"));
  const coding = !!(factory || type || identity || hint || data.codingAgent === true || TYPES.has(label) ||
    /^coding([ _-]agent)?$/i.test(string(data.agentRole ?? data.role)));
  return {
    row, slug, alias, identity, coding, gateway: row.kind === "client",
    declared: factory ? home(factory) : undefined,
    type: TYPES.get(type.toLowerCase()) ?? (type && type.length <= 40 ? type : undefined),
    inferred: (alias && KNOWN.get(alias)) || TYPES.get(label) || (hint && TYPES.get(hint.slice(3))),
    agentId: field("agentId"), gatewayId: field("gatewayId"), gatewaySlug,
    power: field("factoryStatus").toLowerCase(), status: string(data.status).toLowerCase(), disabled: data.enabled === false,
  };
}

export type Member = ReturnType<typeof profile>;

function codingAgent(profile: Member, gateway?: Member): Row & { factory: Factory } {
  const { row } = profile;
  const factory = profile.declared ?? gateway?.declared ?? (profile.alias || gateway?.alias ? "codeden" : "unassigned");
  const statuses = [profile.status, gateway?.status];
  const stopped = profile.disabled || gateway?.disabled || statuses.some((s) => s === "stopped" || s === "disabled");
  const failed = statuses.some((s) => s === "error" || s === "failed" || s === "blocked");
  const busy = statuses.some((s) => s === "busy" || s === "active" || s === "working");
  const available = busy || statuses.some((s) => s && ["ok", "idle", "ready", "free", "running"].includes(s));
  const catalogOnly = !available && !stopped && !failed;
  return {
    ...row, kind: "agent", factory, parentId: `factory/${factory}`,
    codingType: profile.type ?? gateway?.type ?? profile.inferred ?? gateway?.inferred ?? "Други",
    state: stopped ? "stopped" : failed ? "blocked" : "ok", busy: busy && !failed && !stopped ? true : undefined,
    catalogOnly, unproven: catalogOnly,
    blockedReason: failed && !stopped ? "Archestra отчита проблем с агента или връзката му." : undefined,
    about: profile.gateway ? "Кодиращ агент, свързан през Archestra." : row.about,
    lastUsedAt: [row.lastUsedAt, gateway?.row.lastUsedAt].sort().filter(Boolean).at(-1),
    gatewayKey: gateway?.row.key,
  };
}

/** Join after pagination: a gateway and its agent can be on different pages. Never merge by type alone. */
export function groupProfiles(members: Member[]) {
  const byRef = new Map<string, Member>();
  for (const g of members) if (g.gateway) {
    if (g.row.key) byRef.set(`id:${g.row.key}`, g);
    if (g.slug) byRef.set(`slug:${g.slug}`, g);
    if (g.alias) byRef.set(`slug:${g.alias}`, g);
    if (g.agentId) byRef.set(`agent:${g.agentId}`, g);
    if (g.identity) byRef.set(`coding:${g.identity}`, g);
  }
  const rows: Row[] = [];
  const links: Link[] = [];
  const removed: string[] = [];
  const joined = new Set<Member>();
  const power = new Map<Factory, string>();
  const add = (member: Member, gateway?: Member) => {
    const agent = codingAgent(member, gateway);
    rows.push(agent);
    const factory = agent.factory;
    for (const signal of [member.power, gateway?.power]) {
      if (factory !== "unassigned" && (signal === "stopped" || (signal === "running" && !power.has(factory)))) power.set(factory, signal);
    }
  };
  for (const a of members) if (!a.gateway) {
    const g = byRef.get(`coding:${a.identity}`) ?? byRef.get(`agent:${a.row.key}`) ?? byRef.get(`id:${a.gatewayId || a.row.key}`)
      ?? byRef.get(`slug:${a.gatewaySlug || a.alias || a.slug}`);
    if (g && (a.coding || g.coding) && !joined.has(g) && (!a.declared || !g.declared || a.declared === g.declared)) {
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
    if (!agents.length && factory === "unassigned") continue;
    // Marshal is parked by the operator. Only a factory signal can override it, not a listed or idle client.
    const parked = (power.get(factory) ?? (factory === "marshal" ? "stopped" : "running")) === "stopped";
    const id = `factory/${factory}`;
    rows.push({ id, label: HOMES[factory], kind: "system", factory, state: parked ? "stopped" : "ok",
      catalogOnly: !parked && !agents.length,
      about: factory === "codeden" ? "CodeDen · CODE-FACTORY" : factory === "marshal" ? "marshal" : undefined });
    for (const agent of agents) {
      if (parked) { agent.state = "stopped"; agent.busy = undefined; agent.blockedReason = undefined; }
      else if (factory !== "unassigned") links.push({ from: agent.id, to: id, active: false });
    }
  }
  return { rows, links, removed };
}
