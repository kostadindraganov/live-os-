import type { CodingAccess } from "../src/lib/contract.ts";
import { scrub } from "../src/server/scrub.ts";
import type { Target } from "./config.mts";
import { getJson } from "./http.mts";
import type { Act, Row } from "./readers.mts";

const object = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const names = (items: unknown[]) => {
  const values = items.flatMap((v) => typeof v === "string" && /^[\p{L}\p{N}][\p{L}\p{M}\p{N} ._+/-]{0,59}$/u.test(v) && scrub(v) === v ? [v] : []);
  if (items.length && !values.length) return undefined;
  const unique = [...new Set(values)];
  return unique.length <= 60 ? unique : undefined;
};

/** Keep only the newest actual tools/call seen for each caller, even after it rolls off the 100-event window. */
export function recordCalls(agents: Row[], events: Act[], now: number) {
  const calls = new Map<string, Act>();
  for (const event of events) {
    const key = event.agentKey;
    if (key && event.from === "actions" && Date.parse(event.at) <= now && event.at > (calls.get(key)?.at ?? "")) calls.set(key, event);
  }
  for (const agent of agents) {
    if (!agent.factory || agent.kind !== "agent") continue;
    const latest = [agent.key, agent.gatewayKey].flatMap((k) => k ? calls.get(k) ?? [] : [])
      .sort((a, b) => b.at.localeCompare(a.at))[0];
    if (latest && latest.at >= (agent.lastWorkAt ?? "")) {
      agent.lastWorkAt = latest.at;
      if (agent.state === "ok" && latest.result === "failed" && now - Date.parse(latest.at) <= 300_000) agent.issues = Math.max(1, agent.issues ?? 0);
    }
  }
}

/** One small batch per minute for dedicated gateways only. No tool configuration or skill body ever enters the cache. */
export class CodingGrants {
  private readonly seen = new Map<string, CodingAccess>();

  async read(t: Target, agents: Row[], servers: Row[], now: number, skillsReadable: boolean) {
    const ids = new Set(agents.flatMap((a) => a.factory && a.gatewayKey && /^[a-f0-9-]{36}$/i.test(a.gatewayKey) ? [a.gatewayKey] : []));
    for (const [id, record] of this.seen) {
      if (!ids.has(id) || now - Date.parse(record.at) > 10 * 60_000 || Date.parse(record.at) > now) this.seen.delete(id);
      if (!skillsReadable) { delete record.skills; delete record.allSkills; }
      if (!servers.length) delete record.mcp;
    }
    const batch = [...ids].sort((a, b) => (this.seen.get(a)?.at ?? "").localeCompare(this.seen.get(b)?.at ?? "")).slice(0, 8);
    if (!batch.length) return;
    const at = new Date(now).toISOString();
    const signal = AbortSignal.timeout(2000);
    const read = (path: string) => getJson(`${t.url}/api/agents${path}`, { Authorization: t.key }, signal).catch(() => null);
    const catalogue = new Map(servers.filter((r) => r.kind === "mcp").map((r) => [r.id, r.label]));
    const [profiles, skills] = await Promise.all([
      servers.length ? read(`?ids=${batch.join(",")}&includeTools=true&limit=${batch.length}`) : null,
      Promise.all(batch.map((id) => skillsReadable ? read(`/${id}/skills`) : null)),
    ]);
    const data = object(profiles) && Array.isArray(profiles.data) ? profiles.data.filter(object) : [];
    batch.forEach((id, i) => {
      const record: CodingAccess = { at };
      const profile = data.find((r) => r.id === id);
      if (profile && Array.isArray(profile.tools) && profile.tools.length === profile.toolsCount) {
        const refs = profile.tools.flatMap((tool) => object(tool) && typeof tool.catalogId === "string" ? [tool.catalogId] : []);
        if (refs.length || !profile.tools.length) record.mcp = names(refs.map((ref) => catalogue.get(`archestra/mcp/${ref}`)));
      }
      const allowed = skills[i];
      if (object(allowed) && Array.isArray(allowed.skills) && Array.isArray(allowed.mcpSkills) && typeof allowed.accessAllSkills === "boolean") {
        record.skills = names([...allowed.skills, ...allowed.mcpSkills].map((s) => object(s) ? s.name : undefined));
        record.allSkills = allowed.accessAllSkills;
      }
      this.seen.set(id, record);
    });
  }

  forAgent(id?: string) { return id ? this.seen.get(id) : undefined; }
}
