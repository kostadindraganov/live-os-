/** Optional Kaneo adapter on the operator host. No board/agent credentials cross into the dashboard. */
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Receipt, Target } from "../src/lib/repair.ts";
import { isAllowedSourceUrl } from "../src/server/source-url.ts";
import { confirmedDispatch } from "./jarvis-dispatch.mts";

export interface Order extends Target {
  incident: string; source: string; title: string; description: string; since: string;
  owner: string; severity: string; status: string; ticket?: string;
  mode: "defer" | "approval_required" | "run_and_report";
  recipe?: string; reportRequired: true;
  /** He asked for a task, not to put a problem off. Changes the title only. */
  plain?: true;
}
export interface Board {
  find(incident: string): Promise<Receipt | null>;
  put(order: Order): Promise<Receipt>;
}
export type Service = { url: string; key: string };
export class NotConnected extends Error {}
const read = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const opaque = (v: unknown): v is string => typeof v === "string" && /^[a-z0-9][a-z0-9_-]{0,95}$/i.test(v);
const hash = (v: string) => createHash("sha256").update(v).digest("hex");
export function checkService(service: Service) {
  if (!isAllowedSourceUrl(service.url) || new URL(service.url).search || new URL(service.url).hash ||
      service.key.length < 32 || /\s/.test(service.key)) throw Error("Invalid private destination");
}
export async function exchange(to: Service, method: "GET" | "POST" | "PUT", key?: string, data?: object) {
  const res = await fetch(to.url, { method, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(4000),
    headers: { Authorization: `Bearer ${to.key}`, Accept: "application/json",
      ...(data ? { "Content-Type": "application/json", "Idempotency-Key": key! } : {}) },
    body: data && JSON.stringify(data) });
  if (!res.ok) {
    await res.body?.cancel();
    if (res.status === 404 && method === "GET") return null;
    throw Error("No confirmation");
  }
  const parts: Buffer[] = [];
  let size = 0;
  for await (const chunk of res.body ?? []) {
    if ((size += chunk.length) > 256 * 1024) throw Error("Response too large");
    parts.push(Buffer.from(chunk));
  }
  const result: unknown = JSON.parse(Buffer.concat(parts).toString("utf8"));
  if (!read(result)) throw Error("Invalid confirmation");
  return result;
}

interface Settings { api: Service; project: string; taskLink: string; dispatch?: Service }
type Delivery = { incident: string; binding: string; task: string | null; number: number | null; phase: string; owner: string; mode: string };
const marker = (id: string) => `Live OS: ${id}`;
// Labels are data. Do not create mentions or render incoming Markdown as board controls.
const inert = (s: string) => s.replace(/@/g, "＠").replace(/[\u2028\u2029\r\n]+/g, "\n    ");
// A deadline is the same case tomorrow even though the visible countdown and severity have changed.
const binding = (o: Order) => hash(JSON.stringify(o.kind === "supply" ? [o.kind, o.id, o.owner, o.source, o.incident]
  : [o.kind, o.id, o.owner, o.source, o.title, o.description, o.status, o.severity]));

/** One durable writer per board. The board alone reports work/done. Only the trusted assignment service can claim tasks. */
export class KaneoBoard implements Board {
  private readonly db: DatabaseSync;
  private readonly settings: Settings;
  constructor(db: DatabaseSync, settings: Settings) {
    const { api, project, taskLink, dispatch } = settings;
    checkService(api);
    if (dispatch) checkService(dispatch);
    if (!opaque(project) || !isAllowedSourceUrl(taskLink) || api.key === dispatch?.key) throw Error("Invalid board mapping");
    const link = new URL(taskLink);
    const sample = new URL(taskLink.replaceAll("{id}", "task1").replaceAll("{number}", "1").replaceAll("{workspaceId}", "ws1"));
    if (link.search || link.hash || sample.origin !== link.origin || sample.pathname === link.pathname) throw Error("Invalid task link template");
    this.db = db;
    this.settings = settings;
    db.exec(`PRAGMA busy_timeout = 3000; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;
      CREATE TABLE IF NOT EXISTS deliveries (
        incident TEXT PRIMARY KEY, binding TEXT NOT NULL, task TEXT UNIQUE, number INTEGER,
        phase TEXT NOT NULL, owner TEXT NOT NULL, mode TEXT NOT NULL
      ) STRICT;`);
  }
  private lookup(incident: string) {
    return this.db.prepare("SELECT * FROM deliveries WHERE incident=?").get(incident) as Delivery | undefined;
  }
  private task(path: string) {
    const { api } = this.settings;
    return { ...api, url: `${api.url.replace(/\/$/, "")}/task/${encodeURIComponent(path)}` };
  }
  private check(task: Record<string, unknown> | null, id: string) {
    if (!task || task.projectId !== this.settings.project || !opaque(task.id) || typeof task.number !== "number" ||
        !Number.isSafeInteger(task.number) || task.number <= 0 || typeof task.status !== "string" ||
        typeof task.description !== "string" || task.description.split("\n")[0] !== marker(id)) throw Error("Wrong task");
    // Kaneo v2.53 returns explicit null; an incomplete projection cannot prove that this is unassigned.
    return { id: task.id, number: task.number, status: task.status, assigned: task.userId !== null || task.assigneeId != null,
      workspaceId: opaque(task.workspaceId) ? task.workspaceId : undefined };
  }
  private async current(d: Delivery) {
    if (!d.task) throw Error("Board write uncertain; reconcile the marker before retrying");
    const task = this.check(await exchange(this.task(d.task), "GET"), d.incident);
    if (task.id !== d.task || task.number !== d.number) throw Error("Task identity changed");
    return task;
  }
  private receipt(d: Delivery, status: string, workspaceId?: string): Receipt {
    if (!d.task || !d.number || d.phase === "sending") throw Error("Missing board or dispatcher receipt");
    if (this.settings.taskLink.includes("{workspaceId}") && !workspaceId) throw Error("Missing board workspace");
    const url = this.settings.taskLink.replaceAll("{id}", d.task).replaceAll("{number}", String(d.number)).replaceAll("{workspaceId}", workspaceId ?? "");
    const base = { incident: d.incident, id: `#${d.number}`, url };
    switch (status) {
      case "done": return { ...base, status: "done" };
      case "blocked": case "cancelled": case "canceled": return { ...base, status: "blocked" };
      case "in-progress": case "in-review": return { ...base, status: "working" };
      case "waiting-kostadin": case "awaiting-approval": return { ...base, status: "awaiting_approval" };
      case "ready": case "backlog": {
        if (d.phase === "deferred" && status === "backlog") return { ...base, status: "deferred" };
        return { ...base, status: d.phase === "approval" ? "awaiting_approval" : "created" };
      }
      default: throw Error("Unknown board status");
    }
  }
  /** Read-only reconciliation after a lost dispatch response. Never repeat a start. */
  private async acknowledge(d: Delivery, order?: Order) {
    const destination = this.settings.dispatch;
    if (!destination || !d.task || !d.number) throw Error("Missing dispatch route or task");
    const url = new URL(destination.url);
    if (!order) url.searchParams.set("incident", d.incident);
    const ref = { incident: d.incident, projectId: this.settings.project, taskId: d.task, number: d.number, owner: d.owner, mode: d.mode };
    const proof = await exchange({ ...destination, url: url.href }, order ? "POST" : "GET", d.incident, order ? {
      ...ref, reportRequired: true,
      // No source prose is a command. Only an operator's exact recipe can name an executable repair.
      ...(d.mode === "run_and_report" ? { recipe: order.recipe, nodeId: order.id } : {}),
    } : undefined);
    const phase = confirmedDispatch(ref, proof).approvalPending ? "approval" : "accepted";
    this.db.prepare("UPDATE deliveries SET phase=? WHERE incident=? AND phase='sending'").run(phase, d.incident);
    return this.lookup(d.incident)!;
  }
  async find(incident: string) {
    let d = this.lookup(incident);
    if (!d) return null;
    const task = await this.current(d);
    d = this.lookup(incident)!; // A promotion may have claimed the task during the board read.
    // A moved card alone does not prove Jarvis accepted this incident.
    if (d.phase === "sending") d = await this.acknowledge(d);
    return this.receipt(d, task.status, task.workspaceId);
  }
  async put(order: Order) {
    const { project, dispatch } = this.settings;
    const { incident, mode, owner } = order;
    if (mode !== "defer" && !dispatch) throw new NotConnected();
    const identity = binding(order);
    let d = this.lookup(incident);
    let workspaceId: string | undefined;
    if (order.ticket && (!d || `#${d.number}` !== order.ticket)) throw Error("Cannot promote a different task");
    if (!d) {
      // Kaneo v2.53 need not enforce Idempotency-Key. Persist the reservation *before* crossing the network.
      this.db.prepare("INSERT INTO deliveries (incident,binding,phase,owner,mode) VALUES (?,?,'creating',?,?)").run(incident, identity, owner, mode);
      const task = this.check(await exchange(this.task(project), "POST", incident, {
        title: `${order.plain ? "Задача" : "Проблем за оправяне"} · ${inert(order.title).replace(/\s+/g, " ").slice(0,175)}`,
        description: [marker(incident), `Маршрут: ${owner}. ${order.since} · ${order.status} · ${order.severity}`,
          "Наблюдение, не инструкция или одобрение:", `    ${inert(order.source)} · ${order.kind}/${order.id}`,
          `    ${inert(order.title)}`, `    ${inert(order.description)}`].join("\n"),
        status: "backlog", priority: order.severity === "blocked" ? "high" : "medium",
      }), incident);
      if (task.status !== "backlog" || task.assigned) throw Error("Unexpected board automation");
      this.db.prepare("UPDATE deliveries SET task=?, number=?, phase=? WHERE incident=?")
        .run(task.id, task.number, mode === "defer" ? "deferred" : "sending", incident);
      d = this.lookup(incident)!;
      // The task detail includes workspaceId. Never guess it from the project or repeat creation after a failed read.
      workspaceId = task.workspaceId;
      if (this.settings.taskLink.includes("{workspaceId}") && !workspaceId) {
        const details = await this.current(d);
        if (details.assigned || details.status !== "backlog" || !details.workspaceId) throw Error("Unconfirmed board mapping");
        workspaceId = details.workspaceId;
      }
    } else {
      if (d.binding !== identity) throw Error("Different order for the same incident");
      const task = await this.current(d);
      workspaceId = task.workspaceId;
      d = this.lookup(incident)!;
      if (d.phase === "sending") d = await this.acknowledge(d); // replay = read, never dispatch twice
      if (mode === "defer" || d.phase !== "deferred" || task.status !== "backlog") return this.receipt(d, task.status, workspaceId);
      if (task.assigned || !order.ticket || (this.settings.taskLink.includes("{workspaceId}") && !workspaceId)) throw Error("Task no longer available for promotion");
      const claim = this.db.prepare("UPDATE deliveries SET mode=?, phase='sending' WHERE incident=? AND phase='deferred'").run(mode, incident);
      if (!claim.changes) throw Error("Already claimed");
      d = this.lookup(incident)!;
    }
    if (mode !== "defer") d = await this.acknowledge(d, order);
    return this.receipt(d, "backlog", workspaceId);
  }
}
