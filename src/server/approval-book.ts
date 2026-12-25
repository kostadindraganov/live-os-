import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { ApprovalRequest, ApprovalsEnvelope } from "@/lib/approval-schema";
import {
  type ApprovalStatus, type ApprovalView, type Barrier, type Decision,
  REQUEST_LIFE_MS, barrierOf,
} from "@/lib/approvals";
import { MAX_CLOCK_SKEW_MS } from "@/lib/state";
import { Keeper, UnusablePayload } from "./keepers";
import { scrub } from "./scrub";
import type { Signer } from "./signer";

/** Fingerprint of everything he sees and signs. The order of the fields is part of the contract. */
export function digestOf(r: ApprovalRequest): string {
  const fields = [r.id, r.agent, r.tool, r.access, r.reason, r.task.id, r.task.title, r.requestedAt, r.expiresAt ?? null, r.actionHash ?? null];
  return createHash("sha256").update(JSON.stringify(fields)).digest("hex");
}

interface Row {
  id: string; digest: string; request: string; requested_at: number; expires_at: number; changed: number;
  decision: Decision | null; decided_at: number | null; token: string | null;
}
const SELECT = `SELECT a.*, d.decision, d.decided_at, d.token FROM approval_requests a
  LEFT JOIN approval_decisions d ON d.request_id = a.id`;

const statusOf = (row: Row, now: number): ApprovalStatus =>
  row.decision ? (row.decision === "approve" ? "approved" : "denied") : now >= row.expires_at ? "expired" : "pending";

function barrier(row: Row, request: ApprovalRequest): Barrier | null {
  if (row.changed) return "changed";
  if ([request.agent, request.reason, request.task.title, request.tool].some((t) => scrub(t) !== t)) return "hidden";
  return barrierOf(request);
}

export type Outcome = "written" | "not_found" | "expired" | "already_decided" | "changed" | "not_allowed";

/**
 * The requests and his answers. A request is frozen the first time it is seen, so what he signs is
 * what he read. An answer is one new row: it is written once, and nothing can change or remove it.
 */
export class ApprovalBook extends Keeper {
  constructor(
    private readonly db: DatabaseSync,
    private readonly signer: Signer,
    private readonly issuer: string,
  ) {
    super();
  }

  ingest(payload: unknown, now = Date.now()): boolean {
    const envelope = ApprovalsEnvelope.parse(payload);
    const received = this.receive(envelope.generatedAt, now);
    if (received === null) return false;
    let rejected = 0;
    const seen = new Set<string>();
    for (const raw of envelope.requests) {
      const parsed = ApprovalRequest.safeParse(raw);
      if (!parsed.success || seen.has(parsed.data.id) || !this.keep(parsed.data, now)) rejected++;
      else seen.add(parsed.data.id);
    }
    if (envelope.requests.length > 0 && rejected === envelope.requests.length) throw new UnusablePayload("no readable requests");
    // Unanswered and long over. An old request sent again is over from the start, so this forgets nothing that matters.
    this.db.prepare(`DELETE FROM approval_requests WHERE expires_at < ?
      AND NOT EXISTS (SELECT 1 FROM approval_decisions WHERE request_id = id)`).run(now - 30 * REQUEST_LIFE_MS);
    return this.accept(envelope.generatedAt, received, rejected);
  }

  private keep(request: ApprovalRequest, now: number): boolean {
    const requestedAt = Date.parse(request.requestedAt);
    if (requestedAt > now + MAX_CLOCK_SKEW_MS) return false;
    const expiresAt = Math.min(requestedAt + REQUEST_LIFE_MS, request.expiresAt ? Date.parse(request.expiresAt) : Infinity);
    const digest = digestOf(request);
    const known = this.db.prepare("SELECT digest FROM approval_requests WHERE id = ?").get(request.id) as { digest: string } | undefined;
    if (!known) {
      if (expiresAt > now) {
        this.db.prepare("INSERT OR IGNORE INTO approval_requests (id, digest, request, requested_at, expires_at) VALUES (?, ?, ?, ?, ?)")
          .run(request.id, digest, JSON.stringify(request), requestedAt, expiresAt);
      }
    } else if (known.digest !== digest) {
      this.db.prepare("UPDATE approval_requests SET changed = 1 WHERE id = ?").run(request.id);
    }
    return true;
  }

  private row(id: string): Row | undefined {
    return this.db.prepare(`${SELECT} WHERE a.id = ?`).get(id) as unknown as Row | undefined;
  }

  decide(id: string, decision: Decision, digest: string, now = Date.now()): Outcome {
    const row = this.row(id);
    if (!row) return "not_found";
    if (row.decision) return "already_decided";
    if (now >= row.expires_at) return "expired";
    if (row.digest !== digest) return "changed";
    const request = JSON.parse(row.request) as ApprovalRequest;
    if (decision === "approve" && barrier(row, request)) return "not_allowed";
    const token = this.signer.sign({
      iss: this.issuer, jti: id, digest, decision,
      agent: request.agent, tool: request.tool, access: request.access, task: request.task.id,
      ...(request.actionHash ? { actionHash: request.actionHash } : {}),
      iat: Math.floor(now / 1000), exp: Math.floor(row.expires_at / 1000),
    });
    // The primary key decides who was first, also between two processes on the same file.
    const { changes } = this.db.prepare(`INSERT INTO approval_decisions (request_id, decision, decided_at, token)
      VALUES (?, ?, ?, ?) ON CONFLICT (request_id) DO NOTHING`).run(id, decision, now, token);
    return changes === 1 ? "written" : "already_decided";
  }

  /** For the one that carries it out. A "yes" that has run out is no longer handed over. */
  answer(id: string, now = Date.now()): { status: ApprovalStatus; token: string | null } | null {
    const row = this.row(id);
    if (!row) return null;
    if (now >= row.expires_at && row.decision !== "deny") return { status: "expired", token: null };
    return { status: statusOf(row, now), token: row.token };
  }

  /** What waits comes first, then the newest. */
  list(now = Date.now()): ApprovalView[] {
    const rows = this.db.prepare(`${SELECT} ORDER BY (d.decision IS NULL AND a.expires_at > ?) DESC, a.requested_at DESC, a.id LIMIT 100`)
      .all(now) as unknown as Row[];
    return rows.map((row) => {
      const r = JSON.parse(row.request) as ApprovalRequest;
      return {
        id: row.id, digest: row.digest, access: r.access, requestedAt: r.requestedAt,
        agent: scrub(r.agent), tool: scrub(r.tool), reason: scrub(r.reason), task: { id: scrub(r.task.id), title: scrub(r.task.title) },
        expiresAt: new Date(row.expires_at).toISOString(),
        status: statusOf(row, now),
        decidedAt: row.decided_at ? new Date(row.decided_at).toISOString() : null,
        barrier: barrier(row, r),
      };
    });
  }
}
