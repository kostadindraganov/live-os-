import { expect, it } from "vitest";
import type { NodeView } from "@/lib/contract";
import { morning, morningOf } from "@/lib/snooze";
import { headline, stateOf } from "@/lib/state";
import { openDb } from "@/server/db";
import { snooze, wake, withSnoozes } from "@/server/snoozes";

const T0 = Date.parse("2026-12-25T20:00:00Z");
const DAY = 86_400_000;
const iso = (t: number) => new Date(t).toISOString();
const broken = (now: number, extra: Partial<NodeView> = {}): NodeView => ({
  id: "coolify", label: "Coolify", kind: "system", parentId: null, state: "blocked", active: false, issues: 0, observedAt: iso(now), problemSince: iso(T0 - DAY), blockedReason: "Една машина не отговаря.", ...extra,
});

it("quiet until the time, then back by itself with a reminder, and forgotten once the problem is solved", () => {
  const db = openDb(":memory:");
  const see = (now: number, extra?: Partial<NodeView>) => withSnoozes(db, [broken(now, extra)], now)[0]!;
  expect(snooze(db, see(T0), iso(T0 - DAY), T0 + 3 * DAY, T0)).toBe(true);
  expect(stateOf(see(T0 + DAY), T0 + DAY)).toBe("snoozed");
  expect(headline([see(T0 + DAY)], T0 + DAY, null)).toMatchObject({ tone: "doubt", text: "заглушени" }); // quiet is not "fine"
  // Another reason is another problem.
  const other = see(T0 + DAY, { blockedReason: "Две машини не отговарят." });
  expect([stateOf(other, T0 + DAY), other.reminder]).toEqual(["blocked", "changed"]);
  // A silent source proves nothing: it stays quiet, and comes back at its time.
  see(T0 + DAY, { observedAt: iso(T0) });
  const due = see(T0 + 3 * DAY);
  expect([stateOf(due, T0 + 3 * DAY), due.reminder]).toEqual(["blocked", "due"]);
  see(T0 + 2 * DAY, { state: "ok", problemSince: undefined, blockedReason: undefined });
  expect(see(T0 + 2 * DAY)).not.toHaveProperty("snoozedUntil");
});

it("no end, too far, another problem or nothing broken: refused. The one answer brings it back at once", () => {
  const db = openDb(":memory:");
  const since = iso(T0 - DAY);
  for (const [node, when, until] of [
    [broken(T0), since, T0 + 31 * DAY], [broken(T0), since, T0], [broken(T0), iso(T0), T0 + DAY], [broken(T0, { state: "ok" }), since, T0 + DAY], [undefined, since, T0 + DAY],
  ] as const) expect(snooze(db, node, when, until, T0)).toBe(false);
  expect(snooze(db, broken(T0), since, T0 + DAY, T0)).toBe(true);
  wake(db, "coolify");
  expect(stateOf(withSnoozes(db, [broken(T0)], T0)[0]!, T0)).toBe("blocked");
});

it("9 in the morning in Sofia, winter and summer", () => {
  expect(iso(morning(T0, 1))).toBe("2026-12-26T07:00:00.000Z");
  expect(iso(morningOf("2027-07-01"))).toBe("2027-07-01T06:00:00.000Z");
});
