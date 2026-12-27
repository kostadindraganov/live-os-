import type { CodingAccess } from "../src/lib/contract.ts";
import { scrub } from "../src/server/scrub.ts";
import type { Target } from "./config.mts";
import { getJson, ReadError, type Trouble } from "./http.mts";
import type { Act, Row } from "./readers.mts";

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const object = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const names = (items: unknown[]) => {
  const values = items.flatMap((v) => typeof v === "string" && /^[\p{L}\p{N}][\p{L}\p{M}\p{N} ._+/-]{0,59}$/u.test(v) && scrub(v) === v ? [v] : []);
  if (items.length && !values.length) return undefined;
  return [...new Set(values)].slice(0, 60);
};

/** The current log page is not a 24-hour bill. Keep its counts separate from the last real call time. */
export function recordCalls(agents: Row[], events: Act[], now: number) {
  const calls = new Map<string, Act[]>();
  const seen = new Set<string>();
  for (const event of events) {
    const key = event.agentKey;
    if (!key || event.from !== "actions" || !(Date.parse(event.at) <= now) || seen.has(event.id)) continue;
    seen.add(event.id);
    const group = calls.get(key) ?? [];
    group.push(event);
    calls.set(key, group);
  }
  for (const agent of agents) {
    if (!agent.factory || agent.kind !== "agent") continue;
    // A standalone gateway has the same key in both positions. Do not count it twice.
    const own = [...new Set([agent.key, agent.gatewayKey])].flatMap((k) => k ? calls.get(k) ?? [] : []);
    if (!own.length) continue;
    agent.codingLog = { calls: own.length, failed: own.filter((e) => e.result === "failed").length,
      unclear: own.filter((e) => e.result === "unclear").length };
    const latest = own.reduce((a, b) => a.at > b.at ? a : b);
    if (latest.at >= (agent.lastWorkAt ?? "")) {
      agent.lastWorkAt = latest.at;
      if (agent.state === "ok" && latest.result === "failed" && now - Date.parse(latest.at) <= 300_000) agent.issues = Math.max(1, agent.issues ?? 0);
    }
  }
}

type Result = { data?: unknown; gap?: Trouble };

/** Each inventory has its own read scope. A missing catalogue cannot invalidate a gateway's counts. */
function grantFacts(at: string, profile: unknown, profileGap: Trouble | undefined, assigned: Result, catalogue: Map<string, string>): CodingAccess {
  const record: CodingAccess = { at };
  const tools = object(profile) && Array.isArray(profile.tools) ? profile.tools.filter(object) : undefined;
  const count = object(profile) ? profile.toolsCount : undefined;
  if (typeof count === "number" && Number.isInteger(count) && count >= 0 && count <= 100_000) record.toolsCount = count;
  // Agent list references can include delegations, which toolsCount deliberately excludes.
  const direct = tools?.filter((t) => !t.delegateToAgentId && !t.delegateToA2aConnectionId);
  if (record.toolsCount === undefined && direct?.length) record.toolsCount = direct.length;
  if (record.toolsCount === 0 && direct?.length) record.toolsGap = true;
  if (record.toolsCount === 0 && !direct?.length) record.mcp = [];
  else if (direct?.length) {
    const refs = direct.map((t) => typeof t.catalogId === "string" ? catalogue.get(`archestra/mcp/${t.catalogId}`) : undefined);
    record.mcp = names(refs);
    if (refs.some((n) => !n) || direct.length !== record.toolsCount) record.mcpGap = "partial";
  } else record.mcpGap = profileGap ?? "unreadable";

  // Older versions omit mcpSkills. The assignment count is independent of readable public names.
  const data = assigned.data;
  if (object(data) && (Array.isArray(data.skills) || Array.isArray(data.skillIds))) {
    const skills = Array.isArray(data.skills) ? data.skills : [];
    const extra = Array.isArray(data.mcpSkills) ? data.mcpSkills : [];
    const total = (Array.isArray(data.skillIds) ? data.skillIds.length : skills.length) + extra.length;
    // Do not present "no assignments" if the response itself lists assignments.
    if (Array.isArray(data.skills) && Array.isArray(data.skillIds) && data.skillIds.length !== skills.length) {
      record.skillsGap = "unreadable";
    } else record.skillsCount = total;
    if (typeof data.accessAllSkills === "boolean") record.allSkills = data.accessAllSkills;
    const labels = [...skills, ...extra].map((s) => object(s) ? s.name : undefined);
    if (labels.length || total === 0) record.skills = names(labels);
  } else record.skillsGap = assigned.gap ?? "unreadable";
  return record;
}

/** At most eight dedicated gateway reads per cycle, bounded by a single deadline. No bodies in the cache. */
export class CodingGrants {
  private readonly seen = new Map<string, CodingAccess>();

  async read(t: Target, agents: Row[], servers: Row[], now: number) {
    const ids = new Set(agents.flatMap((a) => a.factory && a.gatewayKey && uuid.test(a.gatewayKey) ? [a.gatewayKey] : []));
    for (const [id, record] of this.seen) {
      if (!ids.has(id) || now - Date.parse(record.at) > 10 * 60_000 || Date.parse(record.at) > now) this.seen.delete(id);
      if (!servers.length && record.mcp?.length) { delete record.mcp; record.mcpGap = "partial"; }
    }
    const batch = [...ids].sort((a, b) => (this.seen.get(a)?.at ?? "").localeCompare(this.seen.get(b)?.at ?? "")).slice(0, 8);
    if (!batch.length) return;
    const at = new Date(now).toISOString();
    const signal = AbortSignal.timeout(2000);
    const read = async (path: string): Promise<Result> => {
      try { return { data: await getJson(`${t.url}/api/agents${path}`, { Authorization: t.key }, signal) }; }
      catch (error) { return { gap: error instanceof ReadError ? error.trouble : "unreadable" }; }
    };
    const catalogue = new Map(servers.flatMap((r) => r.kind === "mcp" && r.label ? [[r.id, r.label] as const] : []));
    const [profiles, skills] = await Promise.all([
      read(`?agentTypes=mcp_gateway&ids=${batch.join(",")}&includeTools=true&limit=${batch.length}`),
      Promise.all(batch.map((id) => read(`/${id}/skills`))),
    ]);
    const page = profiles.data;
    const data = object(page) && Array.isArray(page.data) ? page.data.filter(object) : [];
    batch.forEach((id, i) => {
      const candidates = data.filter((r) => r.id === id);
      const profile = candidates.length === 1 ? candidates[0] : undefined;
      this.seen.set(id, grantFacts(at, profile, profiles.gap, skills[i]!, catalogue));
    });
  }

  forAgent(id?: string) { return id ? this.seen.get(id) : undefined; }
}
