import "server-only";
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { forbiddenIn } from "@/lib/approvals";
import type { NodeView } from "@/lib/contract";
import type { StalledTask } from "@/lib/briefing";
import { REPAIR_LABEL, type Target, type Result } from "@/lib/repair";
import { STALE_AFTER_MS, stateOf } from "@/lib/state";
import { getBriefing } from "./briefing";
import { getStatus, refreshNow } from "./data";
import { db } from "./db";
import { env } from "./env";
import { scrub } from "./scrub";
import { isAllowedSourceUrl } from "./source-url";

const receipt = z.object({ id: z.string().regex(/^[a-z0-9._:#-]{1,80}$/i), url: z.url(), status: z.enum(["created", "working", "done", "blocked", "awaiting_approval"]), incident: z.string().regex(/^[a-f0-9]{64}$/) });
export interface Incident extends Omit<Target, "kind"> { kind: "node" | "task"; title: string; description: string; since: string; owner: string; approval: boolean }
const sensitive = (text: string) => !!forbiddenIn(text) || /security|сигурност|уязвим|изтичане|breach|unauthori[sz]ed|достъп|сертификат|\bcve-/iu.test(text);

/** The caller identifies a target. Neither routing, error text nor authority comes from the client. */
export function nodeIncident(n: NodeView, now: number): Incident | null {
  if (stateOf(n, now) !== "blocked") return null;
  const description = n.blockedReason ?? "Системата не е посочила причина.";
  const approval = n.id === "vault" || sensitive(`${n.label} ${description}`);
  const group = n.parentId ?? n.id;
  const owner = approval ? "Kostadin" : n.kind === "agent" || n.kind === "bot" ? "Jarvis"
    : n.kind === "script" || group === "proxmox" ? "DevOps" : group === "coolify" ? "Ops Watcher" : "Jarvis";
  return { kind: "node", id: n.id, title: n.label, description, since: n.problemSince ?? n.observedAt ?? "", owner, approval };
}
export function taskIncident(t: StalledTask): Incident {
  const description = `Без движение от ${t.since}. ${t.owner ?? "Няма отговорник"}${t.waitingFor ? ` чака ${t.waitingFor}` : ""}.`;
  const approval = sensitive(`${t.title} ${description}`);
  return { kind: "task", id: t.id, since: t.since, title: t.title, description, owner: approval ? "Kostadin" : t.owner ?? "Jarvis", approval };
}
export const fingerprint = (r: Incident) => createHash("sha256").update(JSON.stringify([r.kind, r.id, r.since, r.description])).digest("hex");

type Relay = { url: string; key: string; origin: string };
function connection(): Relay | null {
  const { LIVEOS_REPAIR_URL: url, LIVEOS_REPAIR_KEY: key, LIVEOS_BOARD_ORIGIN: board } = process.env;
  if (!url || !key || key.length < 32 || !board || !isAllowedSourceUrl(url) || !isAllowedSourceUrl(board)) return null;
  if (new URL(url).search || new URL(url).hash || new URL(board).origin !== board) return null;
  const e = env();
  if ([e.LIVEOS_PASSWORD, e.LIVEOS_DECISIONS_KEY, e.LIVEOS_SIGNING_KEY, e.APPROVALS_READ_KEY, e.NOTIFY_READ_KEY, e.ARCHESTRA_READ_KEY].includes(key)) return null;
  return { url, key, origin: board };
}

/** The relay must also enforce Idempotency-Key, including after a lost response or a cold restore. */
export async function requestRepair(database: DatabaseSync, relay: Relay, target: Target, issue: Incident | null, create: boolean): Promise<Result> {
  if (create && !issue) return { state: "changed" };
  const previous = database.prepare("SELECT incident FROM repair_orders WHERE kind=? AND target=? ORDER BY started DESC, rowid DESC LIMIT 1").get(target.kind, target.id);
  const incident = issue ? fingerprint(issue) : previous?.incident as string | undefined;
  if (!incident) return { state: "changed" };
  const existing = database.prepare("SELECT 1 FROM repair_orders WHERE incident=?").get(incident);
  if (!create && !existing) return { state: "available" };
  const send = create && issue && database.prepare(`INSERT INTO repair_orders (incident, kind, target, started) VALUES (?, ?, ?, ?)
    ON CONFLICT(incident) DO NOTHING`).run(incident, target.kind, target.id, Date.now()).changes === 1;
  try {
    const url = new URL(relay.url);
    if (!send) url.searchParams.set("incident", incident);
    const res = await fetch(url, { method: send ? "POST" : "GET", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(7000),
      headers: { Authorization: `Bearer ${relay.key}`, ...(send ? { "Content-Type": "application/json", "Idempotency-Key": incident } : {}) },
      body: send ? JSON.stringify({ ...issue, incident, mode: issue.approval ? "owner_approval" : "triage", reportRequired: true }) : undefined });
    // Only the responsible adapter can confirm absence. Never repeat a POST on a timeout.
    if (!send && res.status === 404 && existing) {
      database.prepare("DELETE FROM repair_orders WHERE incident=? AND confirmed=0 AND started < ?").run(incident, Date.now() - 60000);
    }
    if (!res.ok) return { state: "unconfirmed" };
    const result = receipt.parse(await res.json());
    const link = new URL(result.url);
    if (result.incident !== incident || !Object.hasOwn(REPAIR_LABEL, result.status) || link.origin !== relay.origin || link.username || link.password || link.search || link.hash || scrub(result.id) !== result.id || scrub(result.url) !== result.url) return { state: "unconfirmed" };
    database.prepare("UPDATE repair_orders SET confirmed=1 WHERE incident=?").run(incident);
    return { state: "recorded", receipt: result };
  } catch { return { state: "unconfirmed" }; }
}

export async function repair(target: Target, create: boolean): Promise<Result> {
  const relay = connection();
  if (!relay || env().LIVEOS_DATA_MODE !== "live") return { state: "not_connected" };
  if (create) await refreshNow();
  let issue: Incident | null = null;
  if (target.kind === "node") {
    const status = await getStatus();
    const node = status.nodes.find((v) => v.id === target.id);
    const now = Date.now();
    if (node && status.source.state === "ok" && status.source.generatedAt && !status.source.rejected &&
      now - Date.parse(status.source.generatedAt) <= STALE_AFTER_MS) issue = nodeIncident(node, now);
  } else {
    const item = (await getBriefing())?.work?.rows.find((v) => v.id === target.id);
    if (item) issue = taskIncident(item);
  }
  return requestRepair(db(), relay, target, issue, create);
}
