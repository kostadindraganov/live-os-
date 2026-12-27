/** Only this fixed inventory may be requested. The private graph has no journal or metadata drill-down. */
export const GRAPHS = ["agent-work", "engineering", "brain", "archive"] as const;
// Codes only. Never relay messages or metadata from a failed request.
export const GRAPH_ISSUES = ["discovery", "catalogue", "snapshot", "journal", "denied", "timeout", "offline", "invalid", "pending"] as const;
export type GraphIssue = typeof GRAPH_ISSUES[number];
export type GraphName = typeof GRAPHS[number];
export const GRAPH_POLL = 5 * 60_000;
export const GRAPH_STALE = GRAPH_POLL + 60_000;
const sofia = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Sofia", year: "numeric", month: "2-digit", day: "2-digit" });
export const graphDay = (time: number) => sofia.format(time);
/** Work in calendar days, not 24-hour steps across the summer-time change. */
export const daysBefore = (day: string, n: number) => new Date(Date.parse(day) - n * 86_400_000).toISOString().slice(0, 10);

export type GraphCounts = { nodes: number; edges: number };
export type GraphPoint = GraphCounts & { day: string };
export type GraphType = { kind: "node" | "edge"; name: string; count: number };
export type GraphWrites = {
  today: number; week: number; partialToday?: true; partialWeek?: true;
  last?: { at: string; by?: string };
};
export type GraphRow = { id: GraphName; counts?: GraphCounts; types?: GraphType[]; writes?: GraphWrites; days?: GraphPoint[] };
export interface GraphStats { checkedAt: string; responseMs: number; graphs: GraphRow[] }
