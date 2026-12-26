import { expect, test } from "vitest";
import type { FeedItem, NodeView } from "@/lib/contract";
import { lookOf, opening } from "@/lib/message";

const now = Date.parse("2026-12-26T12:00:00Z");
const ago = (hours: number) => new Date(now - hours * 3_600_000).toISOString();
const item = (extra: Partial<FeedItem>): FeedItem => ({ id: "notify/1", channel: "alerts", level: "attention", title: "x", source: "Notify", occurredAt: ago(1), ...extra });
const node = (extra: Partial<NodeView>) => ({ id: "brain", kind: "system", state: "blocked", observedAt: ago(0), ...extra }) as NodeView;

test("red is only for a real alarm that is new or still stands", () => {
  expect(lookOf(item({}), undefined, now)).toBe("alarm");
  expect(lookOf(item({ channel: "diagnostics", id: "change/1", level: "blocked", transition: "problem" }), undefined, now)).toBe("alarm");
  expect(lookOf(item({ occurredAt: ago(25) }), undefined, now)).toBe("past");
  const old = item({ level: "blocked", occurredAt: ago(48) });
  expect(lookOf(old, node({ problemSince: ago(49) }), now)).toBe("alarm");
  expect(lookOf(old, node({ problemSince: ago(2) }), now)).toBe("past"); // another problem, not this one
  expect(lookOf(old, node({ state: "ok" }), now)).toBe("past");
  expect(lookOf(old, node({ observedAt: ago(1) }), now)).toBe("past"); // no fresh proof
});

test("everything else is never red", () => {
  expect(lookOf(item({ id: "collector/board/1", occurredAt: ago(60) }), undefined, now)).toBe("warning");
  expect(lookOf(item({ id: "change/1", channel: "scripts" }), undefined, now)).toBe("warning");
  expect(lookOf(item({ id: "change/1", channel: "diagnostics", transition: "problem" }), undefined, now)).toBe("past");
  expect(lookOf(item({ channel: "scripts", level: "info", transition: "recovered" }), undefined, now)).toBe("fixed");
  expect(lookOf(item({ approvalNotice: true }), undefined, now)).toBe("request");
  expect((["reports", "learning", "alerts"] as const).map((channel) => lookOf(item({ channel, level: "info" }), undefined, now))).toEqual(["report", "lesson", "note"]);
});

test("a long text has a beginning, a short one is shown whole", () => {
  expect(opening("Едно.\nДве.\nТри.")).toBeNull();
  expect(opening("1\n2\n3\n4")).toBe("1\n2\n3…");
  expect(opening("дума ".repeat(100))!.length).toBeLessThanOrEqual(181);
});
