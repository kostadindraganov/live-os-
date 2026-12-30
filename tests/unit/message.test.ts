import { expect, test } from "vitest";
import type { FeedItem, NodeView } from "@/lib/contract";
import { alarmAside, lessonLink, lessonText, lookOf, opening, testNotice, unreportedAlerts } from "@/lib/message";
import { formatMetric } from "@/lib/numbers";

const now = Date.parse("2026-12-26T12:00:00Z");
const ago = (hours: number) => new Date(now - hours * 3_600_000).toISOString();
const item = (extra: Partial<FeedItem>): FeedItem => ({ id: "notify/1", channel: "alerts", level: "attention", title: "x", source: "Notify", occurredAt: ago(1), ...extra });
const node = (extra: Partial<NodeView>) => ({ id: "brain", kind: "system", state: "blocked", observedAt: ago(0), ...extra }) as NodeView;

test("red is only for a real alarm that is new or still stands", () => {
  expect(lookOf(item({}), undefined, now)).toBe("alarm");
  expect(lookOf(item({ channel: "diagnostics", id: "change/1", level: "blocked", transition: "problem" }), undefined, now)).toBe("alarm");
  expect(lookOf(item({ occurredAt: ago(25) }), undefined, now)).toBe("past");
  expect(lookOf(item({ occurredAt: ago(13) }), undefined, now)).toBe("past");
  expect(lookOf(item({ nodeId: "brain" }), node({ state: "ok" }), now)).toBe("past");
  expect(lookOf(item({ level: "blocked", occurredAt: ago(13) }), node({ problemSince: ago(14) }), now)).toBe("alarm");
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

test("a live Coolify incident stays in alarms until covered by a message for this incident", () => {
  const current = node({ id: "coolify", problemSince: ago(2) });
  const nodes = new Map([[current.id, current]]);
  const notice = item({ nodeId: current.id, level: "blocked" });
  expect(unreportedAlerts(nodes, [], now)).toEqual([current]);
  expect(unreportedAlerts(nodes, [{ ...notice, occurredAt: ago(3) }, { ...notice, transition: "recovered" }], now)).toEqual([current]);
  expect(unreportedAlerts(nodes, [notice], now)).toEqual([]);
  expect(unreportedAlerts(nodes, [], now + 181_000)).toEqual([]);
});

test("measurement formatting preserves exact cents, IDs and absent readings", () => {
  expect(formatMetric("$12345.60")).toBe("$12\u00a0345,60");
  expect(formatMetric("1234")).toBe("1\u00a0234");
  for (const value of ["0", "Не се чете", "VM-1024", "1.2.3", "0012"]) expect(formatMetric(value)).toBe(value);
});

test("only complete public HTTPS lesson references become links", () => {
  expect(lessonText("## Виж [примера](https://example.org/docs)")).toBe("Виж примера");
  expect(lessonText("URL: https://example.org/guide?ref=abc")).toBe("URL: [скрит адрес]");
  expect(lessonLink("Източник: https://example.org/docs/overview")).toBe("https://example.org/docs/overview");
  for (const text of ["javascript:void(0)", "http://example.org/doc", "https://example.org/a?ref=abc", "https://example.org/…",
    "https://localhost/", "https://127.0.0.1/", "https://service.internal/", "https://example.org/test%0A", "https://example.org/doc#one"])
    expect(lessonLink(text)).toBeUndefined();
});

test("filtering test labels cannot hide a critical issue, an approval, a real linked failure or an ordinary word", () => {
  const probe = item({ title: "[Test] Пробно съобщение" });
  expect(testNotice(probe, undefined, now)).toBe(true);
  expect(testNotice(probe, node({}), now)).toBe(false);
  for (const change of [{ level: "blocked" as const }, { approvalNotice: true as const }, { title: "Тестовете минаха" }, { title: "Test cycle failed" }])
    expect(testNotice({ ...probe, ...change }, undefined, now)).toBe(false);
});

test("#326: resolved alarms leave active list/count at once, unresolved expire after 12h, history keeps both", () => {
  expect(alarmAside(item({ occurredAt: ago(11.99) }), undefined, now)).toBe(false);
  expect(alarmAside(item({ occurredAt: ago(12) }), undefined, now)).toBe(false);
  expect(alarmAside(item({ occurredAt: ago(12.01) }), undefined, now)).toBe(true);
  expect(alarmAside(item({ transition: "recovered" }), undefined, now)).toBe(true);
  expect(alarmAside(item({ level: "blocked", nodeId: "brain" }), node({ state: "ok" }), now)).toBe(true);
  expect(alarmAside(item({ level: "blocked", nodeId: "brain" }), node({}), now)).toBe(false);
  expect(alarmAside(item({ id: "change/1", transition: "problem" }), undefined, now)).toBe(true);
  expect(alarmAside(item({ id: "change/1", occurredAt: ago(13) }), undefined, now)).toBe(false);
  expect(alarmAside(item({ approvalNotice: true, occurredAt: ago(13) }), undefined, now)).toBe(false);
});

test("#326: resolved alarms leave active list/count at once, unresolved expire after 12h, history keeps both", () => {
  expect(alarmAside(item({ occurredAt: ago(11.99) }), undefined, now)).toBe(false);
  expect(alarmAside(item({ occurredAt: ago(12) }), undefined, now)).toBe(false);
  expect(alarmAside(item({ occurredAt: ago(12.01) }), undefined, now)).toBe(true);
  expect(alarmAside(item({ transition: "recovered" }), undefined, now)).toBe(true);
  expect(alarmAside(item({ level: "blocked", nodeId: "brain" }), node({ state: "ok" }), now)).toBe(true);
  expect(alarmAside(item({ level: "blocked", nodeId: "brain" }), node({}), now)).toBe(false);
  expect(alarmAside(item({ id: "change/1", transition: "problem" }), undefined, now)).toBe(true);
  expect(alarmAside(item({ id: "change/1", occurredAt: ago(13) }), undefined, now)).toBe(false);
  expect(alarmAside(item({ approvalNotice: true, occurredAt: ago(13) }), undefined, now)).toBe(false);
});
