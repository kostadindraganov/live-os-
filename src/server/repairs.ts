import "server-only";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { REPAIR_LABEL, type ProblemRef, type RepairAction, type Result } from "@/lib/repair";
import { readJson } from "./chat/wire.mts";
import { db } from "./db";
import { env } from "./env";
import { fingerprint, problemFacts, resolveProblem, type Incident } from "./problems";
import { scrub } from "./scrub";
import { isAllowedSourceUrl } from "./source-url";

export { nodeIncident, taskIncident, fingerprint, type Incident } from "./problems";
const receipt = z.object({
  id: z.string().regex(/^[a-z0-9._:#-]{1,80}$/i), url: z.url(),
  status: z.enum(["created", "working", "done", "blocked", "awaiting_approval", "deferred"]),
  incident: z.string().regex(/^[a-f0-9]{64}$/),
});

type Relay = { url: string; key: string; origin: string };
function connection(): Relay | null {
  const { LIVEOS_REPAIR_URL: url, LIVEOS_REPAIR_KEY: key, LIVEOS_BOARD_ORIGIN: board } = process.env;
  if (!url || !key || key.length < 32 || /\s/.test(key) || !board || !isAllowedSourceUrl(url) || !isAllowedSourceUrl(board)) return null;
  if (new URL(url).search || new URL(url).hash || new URL(board).origin !== board) return null;
  const e = env();
  if ([e.LIVEOS_PASSWORD, e.LIVEOS_DECISIONS_KEY, e.LIVEOS_SIGNING_KEY, e.APPROVALS_READ_KEY, e.NOTIFY_READ_KEY,
    e.ARCHESTRA_READ_KEY, process.env.ARCHESTRA_WORKERS_KEY, process.env.LIVEOS_GUARD_KEY].includes(key)) return null;
  return { url, key, origin: board };
}

/** Pin both the incident and the first confirmed task number. No POST retry on timeout, including across restarts. */
export async function requestRepair(database: DatabaseSync, relay: Relay, target: ProblemRef, issue: Incident | null,
  create: boolean, wanted: RepairAction = "fix"): Promise<Result> {
  // For the relay a plain task is a deferral with another title: the same PUT, which never starts an agent.
  const action = wanted === "fix" ? "fix" : "later";
  if (create && !issue) return { state: "changed" };
  const previous = !issue && database.prepare(`SELECT r.incident FROM repair_orders r
    WHERE ((r.kind=? AND r.target=?) OR EXISTS (SELECT 1 FROM repair_aliases a WHERE a.incident=r.incident AND a.kind=? AND a.target=?))
      AND (? IS NULL OR r.incident=?) ORDER BY r.started DESC,r.rowid DESC LIMIT 1`)
    .get(target.kind, target.id, target.kind, target.id, target.incident ?? null, target.incident ?? null);
  const incident = issue ? fingerprint(issue) : previous && previous.incident;
  if (typeof incident !== "string" || (target.incident && target.incident !== incident)) return { state: "changed" };
  const readAt = Date.now();
  const existing = database.prepare("SELECT intent, ticket FROM repair_orders WHERE incident=?").get(incident);
  if (!create && !existing) return { state: "available" };

  // Both buttons and every surface compete for one incident. PUT is intentionally unsupported by a v1 relay:
  // an old deployment must never interpret a request to defer as a command to start.
  let send = false;
  if (create && issue) {
    send = database.prepare(`INSERT INTO repair_orders (incident, kind, target, started, intent) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(incident) DO NOTHING`).run(incident, issue.kind, issue.id, Date.now(), action).changes === 1;
    if (issue.kind !== target.kind || issue.id !== target.id) {
      database.prepare("INSERT OR IGNORE INTO repair_aliases(kind,target,incident) VALUES (?,?,?)").run(target.kind, target.id, incident);
    }
    if (!send && action === "fix" && existing?.intent === "later") {
      send = database.prepare(`UPDATE repair_orders SET intent='fix', started=? WHERE incident=? AND intent='later'
        AND confirmed=1 AND last_status='deferred' AND ticket IS NOT NULL`).run(Date.now(), incident).changes === 1;
    }
  }
  try {
    const url = new URL(relay.url);
    if (!send) url.searchParams.set("incident", incident);
    const res = await fetch(url, {
      method: !send ? "GET" : action === "later" ? "PUT" : "POST", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(9000),
      headers: { Authorization: `Bearer ${relay.key}`, ...(send ? { "Content-Type": "application/json", "Idempotency-Key": incident } : {}) },
      body: send && issue ? JSON.stringify({ ...issue, anchor: undefined, incident, action, plain: wanted === "task" || undefined, ticket: existing?.ticket ?? undefined,
        mode: action === "later" ? "defer" : issue.approval ? "owner_approval" : "triage", reportRequired: true }) : undefined,
    });
    if (!send && res.status === 404 && existing) {
      database.prepare("DELETE FROM repair_orders WHERE incident=? AND confirmed=0 AND started < ?").run(incident, Date.now() - 60_000);
    }
    if (!res.ok) {
      if (send && res.status === 503 && (await readJson(res.body, 512) as { error?: string })?.error === "not_connected") {
        // Explicit refusal before any write, as distinct from ambiguous delivery.
        if (!existing) database.prepare("DELETE FROM repair_orders WHERE incident=? AND confirmed=0").run(incident);
        else database.prepare("UPDATE repair_orders SET intent='later' WHERE incident=? AND last_status='deferred'").run(incident);
        return { state: "not_connected" };
      }
      return { state: "unconfirmed" };
    }
    const result = receipt.parse(await readJson(res.body, 4096));
    const link = new URL(result.url);
    if (result.incident !== incident || !Object.hasOwn(REPAIR_LABEL, result.status) || link.origin !== relay.origin ||
      link.username || link.password || link.search || link.hash || link.pathname === "/" || scrub(result.id) !== result.id ||
      scrub(result.url) !== result.url || (send && action === "later" && result.status !== "deferred")) return { state: "unconfirmed" };
    // A promotion may never have reached the relay. Only an authoritative, later GET for the exact
    // still-unclaimed ticket can re-enable the button. This never retries a dispatch on its own.
    if (!create && result.status === "deferred") {
      database.prepare(`UPDATE repair_orders SET intent='later' WHERE incident=? AND ticket=? AND confirmed=1
        AND intent='fix' AND last_status='deferred' AND started < ?`).run(incident, result.id, readAt - 60_000);
    }
    const accepted = database.prepare(`UPDATE repair_orders SET confirmed=1, ticket=?, last_status=? WHERE incident=?
      AND (ticket IS NULL OR ticket=?) AND NOT (intent='fix' AND ?='deferred')`)
      .run(result.id, result.status, incident, result.id, result.status);
    return accepted.changes === 1 ? { state: "recorded", receipt: result } : { state: "unconfirmed" };
  } catch { return { state: "unconfirmed" }; }
}

export async function repair(target: ProblemRef, create: boolean, action: RepairAction = "fix"): Promise<Result> {
  const facts = await problemFacts(create);
  const resolved = resolveProblem(target, facts);
  const problem = resolved?.problem;
  if (create && !resolved?.issue) return { state: "changed", problem };
  const relay = connection();
  if (!relay || facts.status.mode !== "live") return { state: "not_connected", problem };
  const result = await requestRepair(db(), relay, target, resolved?.issue ?? null, create, action);
  return { ...result, problem };
}
