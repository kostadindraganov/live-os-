/** Mount in Jarvis's existing private worker. No listener, queue simulator, board write or executor here. */
import { createHash, timingSafeEqual } from "node:crypto";
import type { RequestListener } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import { FACTORY_OPS_PROJECT } from "../collector/work.mts";

interface Reference {
  incident: string; projectId: string; taskId: string; number: number; owner: string; mode: string;
}
type Claim = Pick<Reference, "incident" | "taskId" | "number"> & { owner: "Ops Watcher" | "DevOps" | "Jarvis" | "Kostadin" };
export type Review = Readonly<Claim & { projectId: string; mode: "approval_required"; reportRequired: true }>;
export interface JarvisIntake {
  /** Verify the board marker, scope and unassigned backlog task in Jarvis before accepting any work. */
  review(job: Review): Promise<void>;
  holdForOwner(job: Review): Promise<void>;
  /** Read the durable result, not the HTTP request or this adapter's local claim. */
  receipt(incident: string): Promise<unknown>;
}

/** Both ends check the same evidence. Do not forward any other fields of the operator's record. */
export function confirmedDispatch(ref: Reference, value: unknown) {
  const proof = value as Partial<Reference> & { accepted?: unknown; approvalPending?: unknown } | null;
  if (!proof || proof.incident !== ref.incident || proof.projectId !== ref.projectId || proof.taskId !== ref.taskId ||
      proof.number !== ref.number || proof.owner !== ref.owner || proof.mode !== ref.mode || proof.accepted !== true ||
      (proof.approvalPending !== undefined && typeof proof.approvalPending !== "boolean") ||
      (ref.owner === "Kostadin" && proof.approvalPending !== true)) throw Error("Unconfirmed Jarvis handoff");
  return { ...ref, accepted: proof.accepted, approvalPending: proof.approvalPending === true };
}

const digest = (text: string) => createHash("sha256").update(text).digest();
export function isReview(job: unknown): job is Review {
  const r = job as Review | null;
  return !!r && Object.keys(r).length === 7 && typeof r.incident === "string" && /^[a-f0-9]{64}$/.test(r.incident) &&
    r.projectId === FACTORY_OPS_PROJECT &&
    typeof r.taskId === "string" && /^[a-z0-9][a-z0-9_-]{0,95}$/i.test(r.taskId) && Number.isSafeInteger(r.number) && r.number > 0 &&
    ["Ops Watcher", "DevOps", "Jarvis", "Kostadin"].includes(r.owner) && r.mode === "approval_required" && r.reportRequired === true;
}

/** One local persistent DB for the worker. A lost answer is reconciled only by reading Jarvis. */
export function jarvisDispatch(db: DatabaseSync, key: string, intake: JarvisIntake, { allowLegacy = false } = {}): RequestListener {
  if (key.length < 32 || /\s/.test(key)) throw Error("Missing dedicated dispatcher credential");
  const expected = digest(`Bearer ${key}`);
  db.exec(`PRAGMA busy_timeout=3000; PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS repair_claims (
      incident TEXT PRIMARY KEY, taskId TEXT NOT NULL UNIQUE, number INTEGER NOT NULL UNIQUE, owner TEXT NOT NULL
    ) STRICT;`);
  const claim = db.prepare("INSERT OR IGNORE INTO repair_claims (incident,taskId,number,owner) VALUES (?,?,?,?)");
  const lookup = db.prepare("SELECT incident,taskId,number,owner FROM repair_claims WHERE incident=?");
  return async (req, res) => {
    const reply = (code: number, body: object = {}) => res.writeHead(code, { "Cache-Control": "no-store", "Content-Type": "application/json" }).end(JSON.stringify(body));
    if (!timingSafeEqual(expected, digest(req.headers.authorization ?? ""))) return reply(401);
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      const post = req.method === "POST";
      if (url.pathname !== "/repair-dispatch" || (!post && req.method !== "GET")) return reply(404);
      const id = post ? req.headers["idempotency-key"] : url.searchParams.get("incident");
      if (typeof id !== "string" || !/^[a-f0-9]{64}$/.test(id) || url.searchParams.size !== (post ? 0 : 1)) return reply(400);
      if (post) {
        if (req.headers["content-type"]?.split(";")[0] !== "application/json") return reply(415);
        if (!(Number(req.headers["content-length"]) <= 2048)) return reply(413);
        const parts: Buffer[] = [];
        for await (const chunk of req) parts.push(chunk);
        let job: unknown;
        try { job = JSON.parse(Buffer.concat(parts).toString("utf8")); } catch { return reply(400); }
        // Older relays omitted projectId. Only the service that re-reads the pinned Kaneo task opts in.
        if (allowLegacy && job && typeof job === "object" && !("projectId" in job)) job = { ...job, projectId: FACTORY_OPS_PROJECT };
        if (!isReview(job) || job.incident !== id) return reply(400);
        // Reserve BEFORE the first call. A crash never authorizes a second assignment.
        const first = claim.run(id, job.taskId, job.number, job.owner).changes === 1;
        const original = lookup.get(id);
        if (!original || original.taskId !== job.taskId || original.number !== job.number || original.owner !== job.owner) return reply(409);
        if (first) {
          if (job.owner === "Kostadin") await intake.holdForOwner(job);
          else await intake.review(job);
        }
      }
      const saved = lookup.get(id) as Claim | undefined;
      if (!saved) return reply(404);
      return reply(200, confirmedDispatch({ ...saved, projectId: FACTORY_OPS_PROJECT, mode: "approval_required" }, await intake.receipt(id)));
    } catch { return reply(502); }
  };
}
