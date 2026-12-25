import type { Target } from "./config.mts";
import { getJson, ReadError } from "./http.mts";
import { callEach } from "./readers.mts";

const obj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const bad = (): never => { throw new ReadError("unreadable", "not a single published audit"); };
const field = (v: unknown, max: number) => typeof v === "string" && v.length <= max ? v : undefined;
const numeric = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 10 ? v : null;

/** A separate read-only projection of one published run. Never the audit log or raw evidence. */
function project(row: unknown) {
  if (!obj(row)) return null;
  const factors = Array.isArray(row.factors) && row.factors.length <= 8 ? row.factors.map((f) => obj(f)
    ? { label: field(f.label, 60), score: numeric(f.score) } : null) : undefined;
  return {
    subject: field(row.subject, 16), nodeId: row.nodeId == null || row.nodeId === "" ? undefined : field(row.nodeId, 120) ?? "", score: numeric(row.score),
    scriptScore: row.scriptScore === undefined ? undefined : numeric(row.scriptScore),
    ceiling: row.ceiling === undefined ? undefined : numeric(row.ceiling),
    basis: field(row.basis, 240), factors,
  };
}

/** NocoDB v2: a narrow view containing only the last complete, published Audit Agent run.
 * Reject mixed runs or an incomplete transfer rather than merging different audit dates. */
async function viewRows(target: Target, view: string) {
  const url = new URL(target.url);
  url.searchParams.set("viewId", view);
  url.searchParams.set("fields", "auditedAt,subject,nodeId,score,scriptScore,ceiling,basis");
  url.searchParams.set("limit", "100");
  const rows: unknown[] = [];
  let total: number | undefined;
  for (let page = 0; page < 6; page++) {
    url.searchParams.set("offset", String(rows.length));
    const r = await getJson(url.href, { "xc-token": target.key });
    if (!obj(r) || !Array.isArray(r.list) || !obj(r.pageInfo) || !r.list.length || r.list.length > 100) return bad();
    const n = r.pageInfo.totalRows;
    if (typeof n !== "number" || !Number.isInteger(n) || n > 512 || n < 1 || (total !== undefined && total !== n)) return bad();
    total = n;
    rows.push(...r.list);
    if (rows.length === total && r.pageInfo.isLastPage === true) {
      const auditedAt = obj(rows[0]) && rows[0].auditedAt;
      if (!auditedAt || rows.some((row) => !obj(row) || row.auditedAt !== auditedAt)) return bad();
      return { version: 1, source: "audit-agent", table: "evolution_scores", auditedAt, entries: rows };
    }
    if (rows.length >= total || r.pageInfo.isLastPage !== false) return bad();
  }
  return bad();
}

/** Optional second view of the same Register table, dates only. One repeated timestamp is still one audit. */
async function previousDates(target: Target, view: string, latest: string) {
  const url = new URL(target.url);
  url.searchParams.set("viewId", view);
  url.searchParams.set("fields", "auditedAt");
  url.searchParams.set("sort", "-auditedAt");
  url.searchParams.set("limit", "100");
  const dates = new Set<string>();
  let offset = 0;
  for (let page = 0; page < 12; page++) {
    url.searchParams.set("offset", String(offset));
    const doc = await getJson(url.href, { "xc-token": target.key });
    if (!obj(doc) || !Array.isArray(doc.list) || !doc.list.length || doc.list.length > 100) break;
    for (const row of doc.list) {
      if (!obj(row) || typeof row.auditedAt !== "string") return [];
      if (Date.parse(row.auditedAt) < Date.parse(latest)) dates.add(row.auditedAt);
      if (dates.size === 2) return [...dates];
    }
    if (!obj(doc.pageInfo) || doc.pageInfo.isLastPage !== false) break;
    offset += doc.list.length;
  }
  return [...dates];
}

export async function readAudit(target: Target, view?: string, datesView?: string) {
  const doc: unknown = view ? await viewRows(target, view) : await getJson(target.url, { Authorization: `Bearer ${target.key}` });
  if (!obj(doc) || doc.version !== 1 || doc.source !== "audit-agent" || doc.table !== "evolution_scores" || typeof doc.auditedAt !== "string" ||
      !Number.isFinite(Date.parse(doc.auditedAt)) || Date.parse(doc.auditedAt) > Date.now() ||
      !Array.isArray(doc.entries) || !doc.entries.length || doc.entries.length > 512 ||
      doc.entries.some((r) => obj(r) && r.auditedAt !== undefined && r.auditedAt !== doc.auditedAt)) return bad();
  const previousAudits = datesView ? await previousDates(target, datesView, doc.auditedAt).catch(() => [])
    : Array.isArray(doc.previousAudits) ? doc.previousAudits.filter((d): d is string => typeof d === "string" && d.length <= 40).slice(0, 8) : [];
  return { version: 1, source: "audit-agent", table: "evolution_scores", auditedAt: doc.auditedAt, previousAudits, entries: doc.entries.map(project) };
}

/** Structured breakdown written by the score script into the row's note field.
 * Strict: anything malformed is dropped whole, never partially trusted. */
export function parseBreakdown(note: unknown) {
  if (typeof note !== "string" || !note.startsWith("{") || note.length > 4000) return undefined;
  let doc: unknown;
  try { doc = JSON.parse(note); } catch { return undefined; }
  if (!obj(doc) || doc.v !== 1) return undefined;
  const scriptScore = numeric(doc.scriptScore), ceiling = numeric(doc.ceiling);
  const basis = field(doc.basis, 240);
  if (scriptScore === null || ceiling === null || !basis || !Array.isArray(doc.factors) ||
      !doc.factors.length || doc.factors.length > 8) return undefined;
  const factors = doc.factors.map((f) => obj(f) && field(f.label, 60) && numeric(f.score) !== null
    ? { label: field(f.label, 60)!, score: numeric(f.score)! } : null);
  if (factors.some((f) => f === null)) return undefined;
  return { scriptScore, ceiling, basis, factors: factors as { label: string; score: number }[] };
}

/** The real Register table, read through the collector gateway: date + section + score,
 * plus the script breakdown in note when present.
 * Only the newest date is one audit; older dates are previous audits, never merged in. */
const CORE: Record<string, string> = { system: "system", brain: "brain", jarvis: "jarvis", agents_avg: "agents" };
export async function readAuditGateway(archestra: Target, gatewaySlug: string, nodeBySection: Map<string, string>) {
  const gateway: Target = { url: `${archestra.url}/v1/mcp/${gatewaySlug}`, key: archestra.key };
  const [answer] = await callEach(gateway, [{
    name: "nocodb__queryrecords",
    args: { baseId: "prkteyt5h6vgs7w", tableId: "mgq240nx9xk8o56", fields: ["date", "section", "score", "note"] },
  }]);
  if (answer instanceof Error || !obj(answer) || !Array.isArray(answer.records)) return bad();
  const rows = answer.records.flatMap((r) => {
    const f = obj(r) && obj(r.fields) ? r.fields : null;
    const date = f && typeof f.date === "string" ? f.date.slice(0, 10) : "";
    const section = f && typeof f.section === "string" ? f.section : "";
    const score = f ? numeric(f.score) : null;
    return /^\d{4}-\d{2}-\d{2}$/.test(date) && section && score !== null
      ? [{ date, section, score, breakdown: parseBreakdown(f?.note) }] : [];
  });
  if (!rows.length) return bad();
  const dates = [...new Set(rows.map((r) => r.date))].sort().reverse();
  const latest = dates[0]!;
  const entries = rows.filter((r) => r.date === latest).map((r) => ({
    subject: CORE[r.section] ?? "agent",
    nodeId: CORE[r.section] ? undefined : nodeBySection.get(r.section) ?? `archestra/agent/${r.section}`,
    score: r.score, scriptScore: r.breakdown?.scriptScore, ceiling: r.breakdown?.ceiling,
    basis: r.breakdown?.basis, factors: r.breakdown?.factors,
  }));
  // The table has a day only. Its start is never in the future, so an audit of today is accepted at once.
  return {
    version: 1, source: "audit-agent", table: "evolution_scores",
    auditedAt: `${latest}T00:00:00.000Z`,
    previousAudits: dates.slice(1, 3).map((d) => `${d}T00:00:00.000Z`),
    entries,
  };
}
