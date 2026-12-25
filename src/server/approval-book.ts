import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { ApprovalRequest, ApprovalsEnvelope, RequestId } from "@/lib/approval-schema";
import {
  type ApprovalStatus, type ApprovalView, type Barrier, type Decision,
  REQUEST_LIFE_MS, barrierOf,
} from "@/lib/approvals";
import { MAX_CLOCK_SKEW_MS } from "@/lib/state";
import { Keeper } from "./keepers";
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

function barrier(row: Row, request: ApprovalRequest, permitted: ReadonlySet<string>): Barrier | null {
  if (row.changed) return "changed";
  if ([request.agent, request.reason, request.task.title, request.tool].some((t) => scrub(t) !== t)) return "hidden";
  return barrierOf(request, permitted);
}

export type Outcome = "written" | "not_found" | "expired" | "already_decided" | "changed" | "not_allowed";

/**
 * The requests and his answers. A request is frozen the first time it is seen, so what he signs is
 * what he read. An answer is one new row: it is written once, and nothing can change or remove it.
 */
export class ApprovalBook extends Keeper {
  private current = new Map<string, string>();

  contains(id: string, digest: string) { return this.current.get(id) === digest; }

  constructor(
    private readonly db: DatabaseSync,
    private readonly signer: Signer,
    private readonly issuer: string,
    private readonly permitted: ReadonlySet<string>,
  ) {
    super();
  }

  ingest(payload: unknown, now = Date.now()): boolean {
    const envelope = ApprovalsEnvelope.parse(payload);
    const received = this.receive(envelope.generatedAt, now);
    if (received === null) return false;
    let rejected = 0;
    // All versions of one id are compared before any of them is stored. Exact copies are one request.
    const incompatible = new Set<string>();
    const versions = new Map<string, { request?: ApprovalRequest; digests: Set<string> }>();
    for (const raw of envelope.requests) {
      const parsed = ApprovalRequest.safeParse(raw);
      const good = parsed.success && Date.parse(parsed.data.requestedAt) <= now + MAX_CLOCK_SKEW_MS ? parsed.data : undefined;
      if (!good) rejected++;
      const id = RequestId.safeParse((raw as { id?: unknown } | null)?.id);
      if (!id.success) continue;
      const seen = versions.get(id.data) ?? { digests: new Set() };
      seen.request ??= good;
      // The bridge fingerprints wire values before any display normalization.
      if (good && digestOf(raw as ApprovalRequest) !== digestOf(good)) incompatible.add(id.data);
      // A version that cannot be read is another version too.
      seen.digests.add(good ? digestOf(good) : "unreadable");
      versions.set(id.data, seen);
    }
    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const [id, { request, digests }] of versions) this.keep(id, request, digests, now);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    // A document of only unreadable requests is still an answer: the source is there and fresh,
    // and the page says how many it cannot read. Calling it unknown would hide that.
    // Unanswered and long over. An old request sent again is over from the start, so this forgets nothing that matters.
    this.db.prepare(`DELETE FROM approval_requests WHERE expires_at < ?
      AND NOT EXISTS (SELECT 1 FROM approval_decisions WHERE request_id = id)`).run(now - 30 * REQUEST_LIFE_MS);
    this.db.prepare("DELETE FROM approval_unreadable WHERE seen_at < ?").run(now - 30 * REQUEST_LIFE_MS);
    this.current = new Map();
    for (const [id, entry] of versions) {
      if (!incompatible.has(id) && entry.request && entry.digests.size === 1) this.current.set(id, digestOf(entry.request));
    }
    return this.accept(envelope.generatedAt, received, rejected);
  }

  /** The first version stays. Once two versions differ, that is remembered for good. */
  private keep(id: string, request: ApprovalRequest | undefined, digests: Set<string>, now: number): void {
    // Also when it is the first thing we hear of this id: the readable version may come later, even after a restart.
    if (digests.has("unreadable")) {
      this.db.prepare("INSERT INTO approval_unreadable (id, seen_at) VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET seen_at = excluded.seen_at").run(id, now);
    }
    if (request) {
      const requestedAt = Date.parse(request.requestedAt);
      const expiresAt = Math.min(requestedAt + REQUEST_LIFE_MS, request.expiresAt ? Date.parse(request.expiresAt) : Infinity);
      this.db.prepare("INSERT OR IGNORE INTO approval_requests (id, digest, request, requested_at, expires_at) VALUES (?, ?, ?, ?, ?)")
        .run(id, digestOf(request), JSON.stringify(request), requestedAt, expiresAt);
    }
    const known = this.db.prepare("SELECT digest FROM approval_requests WHERE id = ?").get(id) as { digest: string } | undefined;
    const unreadable = this.db.prepare("SELECT 1 FROM approval_unreadable WHERE id = ?").get(id) !== undefined;
    if (known && (unreadable || digests.size > 1 || !digests.has(known.digest))) {
      this.db.prepare("UPDATE approval_requests SET changed = 1 WHERE id = ?").run(id);
    }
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
    if (decision === "approve" && barrier(row, request, this.permitted)) return "not_allowed";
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

  /** Retire known decisions independently of the history limit and unrelated unreadable rows. */
  resolvedCards(now: number) {
    return this.db.prepare(`SELECT a.id FROM approval_requests a JOIN approval_decisions d ON d.request_id=a.id
      WHERE a.expires_at > ? AND a.id GLOB 'notify-*'`).all(now).map((row) => String(row.id));
  }

  /** No history limit when the bridge asks for the one exact, previously signed request. */
  approvedTask(id: string): Pick<ApprovalView, "task"> | null {
    const row = this.row(id);
    if (!row || row.decision !== "approve" || !this.contains(id, row.digest)) return null;
    const r = JSON.parse(row.request) as ApprovalRequest;
    return barrier(row, r, this.permitted) ? null : { task: r.task };
  }

  /** For the one that carries it out. A "yes" that has run out is no longer handed over. */
  answer(id: string, now = Date.now()): { status: ApprovalStatus; token: string | null } | null {
    const row = this.row(id);
    if (!row) return null;
    if (now >= row.expires_at && row.decision !== "deny") return { status: "expired", token: null };
    return { status: statusOf(row, now), token: row.token };
  }

  /** The presentation limit applies to history, never to a still-live request linked from a chat. */
  list(now = Date.now()): ApprovalView[] {
    const rows = this.db.prepare(`${SELECT}
      WHERE (d.decision IS NULL AND a.expires_at > ?)
         OR a.id IN (SELECT id FROM approval_requests ORDER BY requested_at DESC, id LIMIT 100)
      ORDER BY (d.decision IS NULL AND a.expires_at > ?) DESC, a.requested_at DESC, a.id`)
      .all(now, now) as unknown as Row[];
    return rows.map((row) => {
      const r = JSON.parse(row.request) as ApprovalRequest;
      return {
        id: row.id, digest: row.digest, access: r.access, requestedAt: r.requestedAt,
        agent: scrub(r.agent), tool: scrub(r.tool), reason: scrub(r.reason), task: { id: scrub(r.task.id), title: scrub(r.task.title) },
        expiresAt: new Date(row.expires_at).toISOString(),
        status: statusOf(row, now),
        decidedAt: row.decided_at ? new Date(row.decided_at).toISOString() : null,
        barrier: barrier(row, r, this.permitted),
      };
    });
  }
}
