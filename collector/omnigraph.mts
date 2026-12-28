import { createHash } from "node:crypto";
import { GRAPHS, GRAPH_POLL, daysBefore, graphDay, type GraphIssue, type GraphName, type GraphPoint, type GraphRow, type GraphStats, type GraphType, type GraphWrites } from "../src/lib/omnigraph.ts";
import type { StorageReading } from "../src/lib/storage.ts";
import { storageName } from "../src/server/storage-name.ts";
import type { Target } from "./config.mts";
import { ReadError } from "./http.mts";
import { callEach, UnlistedTool, type ToolCall } from "./readers.mts";

// No receipt IDs, authors, type names, paths or private graph history on disk.
interface Journal { head?: string; incompleteThrough?: string; days: { day: string; count: number }[] }
interface History { points: GraphPoint[]; journal?: Journal }
export type GraphMemory = { attempted?: number; history: Partial<Record<Exclude<GraphName, "brain">, History>> };
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v) && !(v instanceof Error);
const natural = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const PAGE = 100;
const DEADLINE = 1400;
const fingerprint = (id: string) => createHash("sha256").update(id).digest("hex");

/** v0.18.1 snapshot: sizes come from manifest metadata. No entity or edge data query. */
function inventory(raw: unknown, id: GraphName): GraphRow {
  if (!record(raw) || raw.error || raw.graph_branch !== "main" || !Array.isArray(raw.datasets) || raw.datasets.length > 2048) return { id };
  const counts = { nodes: 0, edges: 0 };
  const types: GraphType[] = [];
  const seen = new Set<string>();
  for (const table of raw.datasets) {
    if (!record(table) || !natural(table.entity_count)) return { id };
    const kind = table.entity_kind;
    if (kind !== "node" && kind !== "edge") return { id };
    const key = kind === "node" ? "nodes" : "edges";
    counts[key] += table.entity_count;
    if (!Number.isSafeInteger(counts[key])) return { id };
    if (id === "brain") continue; // do not even project its type names
    const name = storageName(table.type_name);
    if (!name) continue;
    if (seen.has(`${kind}:${name}`)) return { id };
    seen.add(`${kind}:${name}`);
    if (types.length < 80) types.push({ kind, name, count: table.entity_count });
  }
  return id === "brain" ? { id, counts } : { id, counts, types };
}

/** First-parent published history only. A page containing a previous head extends the earlier daily totals.
 * If the page cannot reach it, never stitch the two sides of a gap together as if nothing were missed. */
function journal(raw: unknown, history: History, now: number, day: string): GraphWrites | undefined {
  if (!record(raw) || raw.error || !Array.isArray(raw.commits) || raw.commits.length > PAGE) return;
  const more = !!raw.next_page_token;
  const receipts: { id: string; day: string; ms: number; by?: string; parent?: string }[] = [];
  const seen = new Set<string>();
  for (const commit of raw.commits) {
    if (!record(commit) || typeof commit.graph_commit_id !== "string" || !commit.graph_commit_id || !natural(commit.created_at) ||
        commit.published === false || (commit.kind !== undefined && commit.kind !== "published")) return;
    const ms = Math.floor(commit.created_at / 1000); // Unix microseconds, not milliseconds
    if (ms < Date.UTC(2000, 0, 1) || ms > now + 120_000) return;
    const id = fingerprint(commit.graph_commit_id);
    if (seen.has(id)) continue;
    seen.add(id);
    const handle = typeof commit.actor_id === "string" ? storageName(commit.actor_id.replace(/^principal:/, "")) : undefined;
    const by = handle && /^\p{L}[\p{L}\p{N} ._-]{0,47}$/u.test(handle) && !/^[a-f0-9-]{32,}$/i.test(handle) ? handle : undefined;
    receipts.push({ id, day: graphDay(ms), ms, by,
      parent: typeof commit.parent_commit_id === "string" ? fingerprint(commit.parent_commit_id) : undefined });
  }
  const head = receipts[0];
  const oldest = receipts.at(-1);
  if (more && !oldest) return;
  const first = daysBefore(day, 6);
  const previous = history.journal;
  const overlap = previous?.head && more ? receipts.findIndex((r) => r.id === previous.head) : -1;
  const extend = previous?.head && more && (overlap >= 0 || oldest?.parent === previous.head);
  const values = new Map((extend ? previous.days : []).filter((p) => p.day >= first && p.day <= day).map((p) => [p.day, p.count]));
  for (const r of overlap < 0 ? receipts : receipts.slice(0, overlap)) {
    if (r.day >= first && r.day <= day) values.set(r.day, (values.get(r.day) ?? 0) + 1);
  }
  // The cut is only the tail this page cannot reach. Never carry an old cut forward: once the page
  // reaches back past the week, the daily totals are complete again and must not stay "partial".
  const cut = more ? oldest?.day : undefined;
  const days = [...values].map(([day, count]) => ({ day, count }));
  history.journal = { days, head: head?.id, incompleteThrough: cut };
  return {
    today: values.get(day) ?? 0, week: days.reduce((total, entry) => total + entry.count, 0),
    partialToday: cut && cut >= day ? true : undefined, partialWeek: cut && cut >= first ? true : undefined,
    last: head && { at: new Date(head.ms).toISOString(), by: head.by },
  };
}

/** One optional session per five minutes through the same gateway. A failure must not fail the other pillars. */
export class OmniGraphMeter {
  private memory: GraphMemory = { history: {} };
  private current: GraphStats | null = null;
  private lastIssue?: GraphIssue;
  get issue() { return this.lastIssue; }

  private failure(error: unknown, tool: "snapshot" | "journal", deadline: AbortSignal): GraphIssue {
    if (error instanceof UnlistedTool) return error.complete ? tool : "catalogue";
    if (error instanceof ReadError && error.trouble === "denied") return "denied";
    if (deadline.aborted) return "timeout";
    return error instanceof ReadError && error.trouble === "unreachable" ? "offline" : "invalid";
  }

  async read(target: Target, slug: string, catalogue: StorageReading, now: number): Promise<GraphStats | null> {
    const listed = new Set(catalogue.groups.flatMap((g) => g.items.map((i) => i.nodeId)));
    const allowed = GRAPHS.filter((id) => listed.has(`omnigraph/graph/${id}`));
    if (!allowed.length) {
      const gap = catalogue.groups[0]?.gap;
      this.lastIssue = gap === "denied" ? "denied" : gap === "unreachable" ? "offline" : "discovery";
      return this.current = null;
    }
    const { attempted, history } = this.memory;
    if (attempted !== undefined && now >= attempted && now - attempted < GRAPH_POLL) {
      if (!this.current) {
        if (!this.lastIssue || this.lastIssue === "discovery") this.lastIssue = "pending";
        return null;
      }
      return { ...this.current, graphs: this.current.graphs.map((r) => allowed.includes(r.id) ? r : { id: r.id }) };
    }
    this.memory.attempted = now;
    this.current = null;
    const start = performance.now();
    this.lastIssue = undefined;
    // Counts first: a slow optional journal must not consume the whole budget before the next snapshot.
    const calls: ToolCall[] = allowed.map((graph) => ({ name: "omnigraph__snapshot", args: { graph, branch: "main" }, onlyIfListed: true }));
    const logIds = allowed.filter((id) => id !== "brain");
    for (const graph of logIds) calls.push({ name: "omnigraph__commits_list", args: { graph, branch: "main", limit: PAGE },
      onlyIfListed: true, requiresResult: allowed.indexOf(graph) });
    const gateway = { url: `${target.url}/v1/mcp/${slug}`, key: target.key };
    const deadline = AbortSignal.timeout(DEADLINE);
    let results: unknown[];
    try { results = await callEach(gateway, calls, deadline); }
    catch (error) { this.lastIssue = this.failure(error, "snapshot", deadline); return null; }
    const day = graphDay(now);
    let logIssue: GraphIssue | undefined;
    const graphs = GRAPHS.map((id): GraphRow => {
      if (!allowed.includes(id)) return { id };
      const manifest = results[allowed.indexOf(id)];
      const row = inventory(manifest, id);
      if (!row.counts) { this.lastIssue ??= this.failure(manifest, "snapshot", deadline); return row; }
      if (id === "brain") return row;
      const commits = results[allowed.length + logIds.indexOf(id)];
      const previous = history[id] ?? { points: [] };
      // Last observed value per calendar day. No rows for downtime or for days before first launch.
      const points = previous.points.filter((p) => p.day < day && p.day >= daysBefore(day, 7));
      points.push({ day, ...row.counts });
      const writes = journal(commits, previous, now, day);
      if (!writes) logIssue ??= this.failure(commits, "journal", deadline);
      history[id] = { points, journal: previous.journal };
      return { ...row, days: points, writes };
    });
    this.lastIssue ??= logIssue;
    if (!graphs.some((g) => g.counts)) return null;
    this.current = { checkedAt: new Date(now).toISOString(), responseMs: Math.ceil(performance.now() - start), graphs };
    return this.current;
  }

  get saved() { return this.memory; }
  restore(saved?: GraphMemory) {
    if (saved?.history && natural(saved.attempted)) this.memory = saved;
  }
}
