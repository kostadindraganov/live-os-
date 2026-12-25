import { eventTime, time } from "./approvals.mts";
import type { Target } from "./config.mts";
import { getJson, ReadError } from "./http.mts";

/** A read-only projection, never the board's comments, descriptions, user records or credentials. */
export interface WorkItem {
  id: string;
  title: string;
  status: string;
  owner?: string;
  waitingFor?: string;
  lastActivityAt?: string;
  completedAt?: string;
}
export interface WorkSource {
  origin: "board" | "notify";
  generatedAt: string;
  tasks: WorkItem[];
  partial: boolean;
}
const object = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const line = (v: unknown, max: number) => typeof v === "string" ? v.replace(/\s+/gu, " ").trim().slice(0, max) || undefined : undefined;

function taskId(raw: unknown) {
  if (!object(raw)) return;
  const id = typeof raw.id === "number" && Number.isSafeInteger(raw.id) ? String(raw.id) : raw.id;
  return typeof id === "string" && /^#?[a-z0-9][a-z0-9._:-]{0,79}$/i.test(id) ? id : undefined;
}
function task(raw: unknown, eventAt?: string): WorkItem | null {
  if (!object(raw)) return null;
  const id = taskId(raw);
  const title = line(raw.title, 160);
  const status = line(raw.status, 32)?.toLowerCase().replace(/[ -]/g, "_");
  if (!id || !title || !status) return null;
  return {
    id, title, status, owner: line(raw.owner, 60), waitingFor: line(raw.waitingFor, 80),
    lastActivityAt: time(raw.lastActivityAt) ?? eventAt,
    // An edit to a done task is not a completion. Only a timestamped transition or an explicit completion counts.
    completedAt: time(raw.completedAt) ?? (status === "done" ? eventAt : undefined),
  };
}

/** Operator-supplied board adapter. The URL is the complete endpoint, not a guessed API path. */
export async function readBoard(target: Target): Promise<WorkSource> {
  const doc = await getJson(target.url, { Authorization: `Bearer ${target.key}` });
  const generatedAt = object(doc) && time(doc.generatedAt);
  if (!object(doc) || doc.version !== 1 || !generatedAt || !Array.isArray(doc.tasks) || doc.tasks.length > 1000) {
    throw new ReadError("unreadable", "board projection unavailable");
  }
  const grouped = Map.groupBy(doc.tasks, taskId);
  const tasks = doc.tasks.map((x) => task(x)).filter((x): x is WorkItem => x !== null && grouped.get(x.id)?.length === 1);
  return { origin: "board", generatedAt, tasks, partial: doc.partial === true || tasks.length !== doc.tasks.length };
}

/** An explicit task transition in Notify is evidence for that task only. Never parse prose as a state. */
export function notifyWork(events: unknown): WorkSource | undefined {
  const latest = new Map<string, { stamp: string; value: WorkItem | null }>();
  const undated = new Set<string>();
  if (!Array.isArray(events)) return;
  for (const e of events) {
    if (!object(e) || String(e.type ?? "").trim().toLowerCase() !== "task_update") continue;
    const id = taskId(e.task);
    if (!id) continue;
    const stamp = eventTime(e);
    if (!stamp) { undated.add(id); continue; }
    const before = latest.get(id);
    const value = task(e.task, stamp);
    if (!before || stamp > before.stamp) latest.set(id, { stamp, value });
    else if (stamp === before.stamp && JSON.stringify(value) !== JSON.stringify(before.value)) before.value = null;
  }
  if (latest.size === 0) return;
  const tasks = [...latest.values()].flatMap(({ value }) => value && !undated.has(value.id) ? [value] : []);
  return { origin: "notify", generatedAt: new Date().toISOString(), partial: true, tasks: tasks.slice(0, 1000) };
}
