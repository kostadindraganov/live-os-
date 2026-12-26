import type { AgentWeek, AgentWeeks } from "../src/lib/agent-week.ts";
import type { Target } from "./config.mts";
import { getJson, ReadError } from "./http.mts";

const WEEK = 7 * 86400_000;
const MAX_ROWS = 2000;
const STATES = ["running", "done", "failed", "blocked"] as const;
type State = typeof STATES[number];
type Dict = Record<string, unknown>;
const object = (x: unknown): x is Dict => !!x && typeof x === "object" && !Array.isArray(x);
const invalid = (): never => { throw new ReadError("unreadable", "agent reports unavailable"); };
const stamp = (v: unknown) => typeof v === "string" && /(?:Z|[+-]\d\d:\d\d)$/.test(v) ? Date.parse(v) : NaN;
const id = (v: unknown) => typeof v === "string" && /^[a-z0-9][a-z0-9_.:-]{0,79}$/i.test(v) ? v : undefined;
const number = (v: unknown) => typeof v === "number" ? v : typeof v === "string" && /^\d+(?:\.\d+)?$/.test(v) ? Number(v) : NaN;
const counter = (v: unknown) => { const n=number(v); return n>=0 && Number.isSafeInteger(n) ? n : null; };
const usd = (v: unknown) => {
  const value=number(v), units=Math.round(value*1e8);
  return Number.isSafeInteger(units) && value>=0 && units/1e8===value ? units : null;
};
const task = (v: unknown) => {
  const key = typeof v === "number" && Number.isSafeInteger(v) ? String(v) : v;
  return typeof key === "string" && /^#?[a-z0-9][a-z0-9._:-]{0,79}$/i.test(key) ? key.replace(/^#/,"") : null;
};
const required = ["run_key", "agent_id", "started_at", "status"];
const optional = ["updated_at", "task_id", "tokens", "cost_usd", "counters", "kind"];
export interface ReportsTarget extends Target { view?: string; fields?: Record<string,string> }
/** Map only selected columns. Column names, never operators or arbitrary query expressions. */
export function reportFields(v: unknown) {
  if (!object(v) || required.some((name) => !Object.hasOwn(v,name)) ||
      Object.keys(v).some((name) => ![...required,...optional].includes(name)) ||
      Object.values(v).some((value) => typeof value !== "string" || !/^[\p{L}\d_ -]{1,80}$/u.test(value)) ||
      new Set(Object.values(v)).size !== Object.keys(v).length) return invalid();
  return v as Record<string,string>;
}

/**
 * Only the period we count, so that a table that grows is not read whole. Eight days, by the day in UTC: one more than
 * needed, because NocoDB may count the days of a column in its own time zone. `weekFrom` cuts the exact 168 hours.
 * The "@" chooses the same filter syntax in v2 and v3. The column must be a date there, see `someRows`.
 */
const recentOnly = (fields: Record<string, string>, now: number) =>
  `@(${fields.started_at},gte,exactDate,${new Date(now - WEEK - 86400_000).toISOString().slice(0, 10)})`;
/**
 * On a text column NocoDB does not refuse this filter, it just finds nothing. So "nothing in eight days"
 * is not proof that nobody worked, and is said as unknown and not as zero.
 */
const someRows = (batch: Batch) => batch.rows.length ? batch : invalid();

/** NocoDB v3: /api/v3/data/{baseId}/{tableId}/records. */
const isV3 = (url: string) => /\/api\/v3\/data\/[^/]+\/[^/]+\/records$/.test(new URL(url).pathname);

const sameTable = (next: unknown, ours: URL) => {
  if (typeof next !== "string" || !URL.canParse(next)) return false;
  const { origin, pathname, username, password } = new URL(next);
  return origin === ours.origin && pathname === ours.pathname && !username && !password;
};

/**
 * v3 answers `{ records: [{ id, fields }], next }` and gives no total. Live NocoDB omits `next` on the last page
 * instead of sending null (verified 2026-12-26), so the end is an explicit null, or no `next` on a page that is
 * not full: a full page without `next` proves nothing and is refused. An address must be of this very table, and even then it only says that there is more:
 * the page is asked for by its number at our own address, so the key never goes to an address from an answer.
 * A thousand rows a page, the usual ceiling, so that a week is one consistent answer. A smaller ceiling just makes more pages.
 */
async function readV3(target: ReportsTarget, fields: Record<string, string>, now: number, signal: AbortSignal): Promise<Batch> {
  const url = new URL(target.url);
  if (target.view) url.searchParams.set("viewId", target.view);
  url.searchParams.set("fields", Object.values(fields).join(","));
  url.searchParams.set("where", recentOnly(fields, now));
  url.searchParams.set("pageSize", "1000");
  const ids = new Set<string>();
  const rows: unknown[] = [];
  for (let page = 1; page <= 20; page++) {
    url.searchParams.set("page", String(page));
    const doc = await getJson(url.href, { "xc-token": target.key }, signal);
    if (!object(doc) || !Array.isArray(doc.records) || (doc.next !== null && doc.next !== undefined && !sameTable(doc.next, url))) return invalid();
    if (rows.length + doc.records.length > MAX_ROWS) return invalid();
    for (const record of doc.records) {
      // The same row twice: the rows moved between two pages, so another one may be missing.
      if (!object(record) || (typeof record.id !== "string" && typeof record.id !== "number") || ids.has(String(record.id)) ||
          (record.fields !== undefined && !object(record.fields))) return invalid();
      ids.add(String(record.id));
      const values = record.fields ?? {};
      rows.push(Object.fromEntries(Object.entries(fields).map(([key, col]) => [key, (values as Dict)[col]])));
    }
    if (doc.next === null || (doc.next === undefined && doc.records.length < 1000)) return someRows({ asOf: now, complete: true, rows });
    if (doc.next === undefined) return invalid();
    if (!doc.records.length) return invalid();
  }
  return invalid();
}

interface Batch { asOf: number; complete: boolean; rows: unknown[] }
/** A NocoDB v2 view, cut to the period and sorted by its stable record ID. v3 has its own reader above. */
async function readRows(target: ReportsTarget, now: number): Promise<Batch> {
  const signal = AbortSignal.timeout(8000);
  const fields = target.fields ?? Object.fromEntries([...required,...optional].map((key)=>[key,key]));
  if (isV3(target.url)) return readV3(target, fields, now, signal);
  if (!target.view) {
    const doc = await getJson(target.url, { Authorization:`Bearer ${target.key}` }, signal);
    if (!object(doc) || doc.version !== 1 || doc.table !== "agent_reports" || !Array.isArray(doc.rows) || doc.rows.length > MAX_ROWS) return invalid();
    return { asOf: stamp(doc.generatedAt), complete:doc.complete === true && doc.partial !== true, rows:doc.rows };
  }
  const url = new URL(target.url);
  url.searchParams.set("viewId",target.view);
  url.searchParams.set("fields",["Id",...Object.values(fields)].join(","));
  url.searchParams.set("where",recentOnly(fields,now));
  url.searchParams.set("sort","Id");url.searchParams.set("limit","100");
  const ids = new Set<string>();const rows:unknown[]=[];
  let total:number|undefined;
  for(let page=0;page<20;page++) {
    url.searchParams.set("offset",String(rows.length));
    const doc = await getJson(url.href,{ "xc-token":target.key },signal);
    if (!object(doc)||!Array.isArray(doc.list)||!object(doc.pageInfo)||doc.list.length>100) return invalid();
    const n=doc.pageInfo.totalRows;
    if (typeof n!=="number" || !Number.isInteger(n) || n<0 || n>MAX_ROWS || (total!==undefined && n!==total)) return invalid();
    total=n;
    for(const row of doc.list) {
      if (!object(row)||row.Id==null||ids.has(String(row.Id))) return invalid();
      ids.add(String(row.Id)); rows.push(Object.fromEntries(Object.entries(fields).map(([key,col])=>[key,row[col]])));
    }
    if (rows.length===total && doc.pageInfo.isLastPage===true) return someRows({asOf:now,complete:true,rows});
    if (!doc.list.length||rows.length>=total||doc.pageInfo.isLastPage!==false) return invalid();
  }
  return invalid();
}

interface Run { agent: string; start: number; update: number; state: State; taskId: string|null; tokens: number|null; amount: number|null }
function normalize(r: Dict, asOf: number): Run | null {
  const agent=id(r.agent_id), start=stamp(r.started_at), update=r.updated_at==null?start:stamp(r.updated_at);
  if (!agent || !(start <= update && update<=asOf) || !STATES.includes(r.status as State)) return null;
  let nested=r.counters;
  if (typeof nested==="string" && nested.length<=4096) { try { nested=JSON.parse(nested); } catch { nested=null; } }
  const metrics=object(nested)?nested:{};
  return {agent,start,update,state:r.status as State,taskId:task(r.task_id),tokens:counter(r.tokens??metrics.tokens),amount:usd(r.cost_usd??metrics.cost_usd)};
}

/** A run is counted once. Different tasks are counted only from explicit work IDs, never from summaries. */
export function weekFrom(batch: Batch, now: number): AgentWeeks {
  const {asOf}=batch;
  if (!(asOf<=now+2000 && now-asOf<=15*60_000)) return invalid();
  let complete=batch.complete;
  const groups = new Map<string, Dict[]>();
  for (const raw of batch.rows) {
    if (!object(raw) || typeof raw.run_key !== "string" || !raw.run_key.trim() || raw.run_key.length > 240) {
      complete = false; continue;
    }
    if (raw.kind === "probe" || raw.kind === "test") continue;
    const rows = groups.get(raw.run_key) ?? [];
    rows.push(raw); groups.set(raw.run_key, rows);
  }
  const recent: Run[] = [];
  let accepted = 0;
  for (const rows of groups.values()) {
    let latest: Run | undefined;
    const versions = new Map<number, string>();
    for (const raw of rows) {
      const run = normalize(raw, asOf);
      if (!run || (latest && (run.agent !== latest.agent || run.start !== latest.start))) {
        latest = undefined; break;
      }
      const prior = versions.get(run.update);
      const value = JSON.stringify(run);
      if (prior !== undefined && prior !== value) { latest = undefined; break; }
      versions.set(run.update, value);
      if (!latest || run.update > latest.update) latest = run;
    }
    if (!latest) { complete = false; continue; }
    accepted++;
    if (latest.start > asOf - WEEK) recent.push(latest);
  }
  if (groups.size && !accepted) return invalid();
  const agents:AgentWeek[]=[];
  for (const [agent,runs] of Map.groupBy(recent,(r)=>r.agent)) {
    const sum=(k:"tokens"|"amount")=>{
      if (runs.some(r=>r[k]===null)) return null;
      const value=runs.reduce((n,r)=>n+r[k]!,0);
      return Number.isSafeInteger(value)?value:null;
    };
    const amount=sum("amount"),count=(s:State)=>runs.filter((r)=>r.state===s).length;
    agents.push({nodeId:`archestra/agent/${agent}`,runs:runs.length,
      tasks:runs.some((r)=>!r.taskId)?null:new Set(runs.map((r)=>r.taskId)).size,
      done:count("done"),failed:count("failed"),running:count("running"),blocked:count("blocked"),
      tokens:sum("tokens"),costUsd:amount===null?null:amount/1e8});
  }
  return {table:"agent_reports",asOf:new Date(asOf).toISOString(),complete,agents};
}

export async function readReports(target: ReportsTarget, now: number) {
  const batch=await readRows(target,now);
  return {weekly:weekFrom(batch,now)};
}
