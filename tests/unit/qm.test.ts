import { describe, expect, it } from "vitest";
import { QM_STALE_MS, qmVerdict } from "@/lib/qm";
import { readQm } from "@/server/qm";

const NOW = Date.parse("2026-12-29T17:10:00Z");
const doc = (over: Record<string, unknown> = {}) => ({
  generated_at: "2026-12-29T17:09:30Z",
  qm_service: "active", control_service: "active", healthz: { ok: true },
  counts: { personas: 1, crons_enabled: 4, webhooks_enabled: 1, approvals_pending: 0, skills: 0 },
  runs: { running: 2, done_24h: 32 }, errors_24h: 0, spend_today_usd: 0,
  last_run_at: "2026-12-29T17:05:00Z", errors: [], ...over,
});
const wrap = (row: unknown) => ({ file: "ok", rows: [row] });

describe("QM observability panel data (#305)", () => {
  it("reads a fresh document and verdict is ok", () => {
    const qm = readQm(wrap(doc()), NOW);
    expect(qm?.personas).toBe(1);
    expect(qm?.runsDone24h).toBe(32);
    expect(qmVerdict(qm, NOW)).toBe("ok");
  });

  it("labels stale data stale, never healthy", () => {
    const old = doc({ generated_at: new Date(NOW - QM_STALE_MS - 1000).toISOString() });
    const qm = readQm(wrap(old), NOW);
    expect(qm).not.toBeNull();
    expect(qmVerdict(qm, NOW)).toBe("stale");
  });

  it("missing or unreadable data is unknown, never healthy", () => {
    expect(readQm(undefined, NOW)).toBeUndefined();
    expect(readQm({ file: "missing", rows: [] }, NOW)).toBeNull();
    expect(readQm(wrap({ nope: true }), NOW)).toBeNull();
    expect(qmVerdict(null, NOW)).toBe("unknown");
    expect(qmVerdict(undefined, NOW)).toBe("unknown");
  });

  it("refuses a document from the future beyond clock skew", () => {
    const future = doc({ generated_at: new Date(NOW + 10 * 60_000).toISOString() });
    expect(readQm(wrap(future), NOW)).toBeNull();
  });

  it("null fields stay unknown, not zero, and unread fields are a problem", () => {
    const qm = readQm(wrap(doc({
      counts: { personas: null, crons_enabled: 4, webhooks_enabled: 1, approvals_pending: 0, skills: 0 },
      spend_today_usd: null, errors: [{ field: "counts.personas", error: "x" }],
    })), NOW);
    expect(qm?.personas).toBeNull();
    expect(qm?.spendTodayUsd).toBeNull();
    expect(qmVerdict(qm, NOW)).toBe("problem");
  });

  it("spend over the $1/day cap and a dead service are problems", () => {
    expect(qmVerdict(readQm(wrap(doc({ spend_today_usd: 1.5 })), NOW), NOW)).toBe("problem");
    expect(qmVerdict(readQm(wrap(doc({ qm_service: "inactive" })), NOW), NOW)).toBe("problem");
    expect(qmVerdict(readQm(wrap(doc({ errors_24h: 3 })), NOW), NOW)).toBe("problem");
  });
});
