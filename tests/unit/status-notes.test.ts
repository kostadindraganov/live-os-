import { expect, it } from "vitest";
import { GarageRouting } from "../../collector/garage.mts";
import type { Row } from "../../collector/readers.mts";
import { wayBack, type Backups } from "@/lib/backups";
import type { FeedItem, NodeView } from "@/lib/contract";
import { stopTimeline } from "@/lib/incident-note";
import { headline, summarize, verdict } from "@/lib/state";
import { withStatusNotes } from "@/server/status-notes";
import { readStorage } from "@/server/storage";
import { describe as brief } from "@/server/chat/briefing";

const now = Date.parse("2026-12-27T20:00:00Z");
const ago = (hours: number) => new Date(now - hours * 3600_000).toISOString();
const source = { state: "ok" as const, generatedAt: ago(0), rejected: 0 };
const node = (id: string, more: Partial<NodeView> = {}): NodeView => ({
  id, label: id, kind: "system", parentId: null, state: "ok", active: false, observedAt: ago(0), issues: 0, ...more,
});

it("counts only fresh, clean nodes; a partial catalogue and a healthy MCP are independent of a critical service", () => {
  const mcp = node("archestra/mcp/coolify", { kind: "mcp", parentId: "archestra" });
  const rows = [mcp, node("coolify", { state: "blocked" }), node("brain"), node("off", { state: "stopped" }),
    node("unclear", { power: "unknown" }), node("stale", { observedAt: ago(1) }), node("absent", { observedAt: null }), node("issues", { issues: 1 })];
  const nodes = withStatusNotes(rows, { brain: { checkedAt: ago(0), groups: [], gap: "denied" } }, null, "mock", source, now);
  const counts = summarize(nodes, now);
  expect(counts.healthy).toEqual([mcp]);
  expect([counts.blocked, counts.unconfirmed, counts.stale, counts.stopped, counts.withIssues].map(a => a.length)).toEqual([1, 1, 1, 1, 2]);
  expect(nodes[2]?.advisory).toContain("Отговаря частично: каталогът не се чете");
  const facts = brief({ status: { mode: "mock", serverNow: ago(0), source, nodes, links: [] },
    messages: { source, items: [] }, activity: { events: [] } }, "brain");
  expect(facts?.factory).toMatchObject({ състояния: { изправни: counts.healthy.length, с_проблем: 1, спрени: 1 } });
  expect(facts?.node).toMatchObject({ уточнение: nodes[2]?.advisory });
  expect(summarize(nodes, now + 181_000).healthy).toHaveLength(0);
  const full = withStatusNotes([node("brain")], { brain: { checkedAt: ago(0), groups: [{ name: "Банки", count: 0, items: [] }] } }, null, "mock", source, now);
  expect(summarize(full, now).healthy).toHaveLength(1);
});

it("passes measured catalogue coverage to the map without inventing a permissions scope or changing the number of problems", () => {
  const nodes = [node("brain"), node("corpus"), node("coolify", { state: "blocked" })];
  const storage = readStorage({
    brain: { checkedAt: ago(0), groups: [{ name: "Банки", count: null, items: [] }] },
    corpus: { checkedAt: ago(0), groups: [{ name: "Колекции", count: 0, items: [] }] },
  }, now);
  const notes = withStatusNotes(nodes, storage, null, "live", source, now);
  expect(notes.map(n => n.catalogueCoverage)).toEqual(["not-exposed", "readable", undefined]);
  expect(notes.slice(0, 2).every(n => n.scope === undefined && n.advisory === undefined)).toBe(true);
  expect(headline(notes, now, null)).toMatchObject({ tone: "problem", count: 1 });
  const stale = { ...storage, brain: { ...storage.brain!, checkedAt: ago(1) } };
  expect(withStatusNotes(nodes, stale, null, "live", source, now)[0]).toMatchObject({ advisory: expect.stringContaining("няма свежи данни") });
  expect(withStatusNotes(nodes, stale, null, "live", source, now)[0]?.catalogueCoverage).toBeUndefined();
});

it("does not warn for stale or empty graphs but still warns for partial measurements", () => {
  const writes = { today: 0, week: 0 };
  const [graph] = withStatusNotes([node("omnigraph")], { omnigraph: { checkedAt: ago(0), groups: [], graphStats: {
    checkedAt: ago(0), responseMs: 6, graphs: [
      { id: "agent-work", counts: { nodes: 107, edges: 0 }, writes },
      { id: "engineering", counts: { nodes: 10, edges: 3 }, writes },
      { id: "brain", counts: { nodes: 20, edges: 6 } },
      { id: "archive", counts: { nodes: 0, edges: 0 }, writes: { ...writes, last: { at: ago(14 * 24), by: "not-for-the-map" } } },
    ],
  } } }, null, "mock", source, now);
  expect(graph?.advisory).toBeUndefined();
  expect(JSON.stringify(graph)).not.toMatch(/not-for-the-map|archive|agent-work|graphStats/);
  const [partial] = withStatusNotes([node("omnigraph")], { omnigraph: { checkedAt: ago(0), groups: [], graphStats: {
    checkedAt: ago(0), responseMs: 6, graphs: [
      { id: "agent-work", counts: { nodes: 107, edges: 0 }, writes: { ...writes, partialWeek: true } },
    ],
  } } }, null, "mock", source, now);
  expect(partial?.advisory).toContain("Част от измерванията липсват.");
});

it("qualifies the actual backup, stopped children and router warnings without inferring counts from model listings", () => {
  const rows = [node("archestra"), node("child", { parentId: "archestra", state: "stopped" }),
    node("ninerouter", { stats: [{ label: "Грешки за последния час", value: "2" }, { label: "Недостъпни доставчици", value: "1" },
      { label: "Изключени доставчици", value: "1" }] })];
  const b = { nodeId: "archestra", kind: "file" as const, at: ago(35), checkedAt: ago(0), where: "not-for-the-map", source: "test" };
  const notes = withStatusNotes(rows, {}, { machine: "ok", file: "ok", covered: [], restores: [], rows: [b] }, "mock", source, now);
  expect(notes[0]?.advisory).toBe("Спрени части: 1. Последен архив: преди 35 часа.");
  expect(notes[0]?.advisory).not.toContain(b.where);
  expect(notes[2]?.advisory).toMatch(/час: 2.*Недостъпни доставчици: 1.*Изключени доставчици: 1/);
  expect(withStatusNotes([node("ninerouter")], {}, null, "mock", source, now)[0]?.advisory).toBeUndefined();
});

it("keeps archived agents stopped without counting them as warnings or hiding other faults", () => {
  const hub = node("archestra");
  const archived = node("archestra/agent/old", { kind: "agent", parentId: hub.id, state: "stopped", archived: true });
  const notes = (rows: NodeView[]) => withStatusNotes(rows, {}, null, "mock", source, now);
  const clean = notes([hub, archived]);
  expect(clean[0]?.advisory).toBeUndefined();
  expect(summarize(clean, now).stopped).toEqual([archived]);
  expect(headline(clean, now, null).tone).toBe("fine");
  expect(verdict(clean, now, null)).toBe("Всичко работи");

  const stopped = node("archestra/mcp/off", { kind: "mcp", parentId: hub.id, state: "stopped" });
  expect(notes([hub, archived, stopped])[0]?.advisory).toBe("Спрени части: 1.");
  const withoutAdvisory = [hub, archived, stopped];
  expect(headline(withoutAdvisory, now, null)).toMatchObject({ tone: "doubt", count: 1 });
  expect(verdict(withoutAdvisory, now, null)).toBe("С предупреждения: 0. Спрени: 1.");
  expect(headline(notes([hub, { ...archived, state: "blocked" }]), now, null).tone).toBe("problem");
});

it("leaves a fresh untested backup informational but still warns when it ages or a restore fails", () => {
  const fresh = { nodeId: "archestra", kind: "file" as const, at: ago(23), checkedAt: ago(0), where: "NAS", source: "test" };
  const backups: Backups = { machine: "ok", file: "ok", covered: [], restores: [], rows: [fresh] };
  const status = (b: Backups) => withStatusNotes([node("archestra")], {}, b, "mock", source, now);
  expect(headline(status(backups), now, null).tone).toBe("fine");
  expect(wayBack("archestra", backups)).toMatchObject({ answer: "untested", text: "Има архив. Връщането не е изпробвано" });
  const previousTest = { nodeId: "archestra", testedAt: ago(25), ok: true, source: "test" };
  expect(status({ ...backups, restores: [previousTest] })[0]?.advisory).toBeUndefined();
  expect(status({ ...backups, rows: [{ ...fresh, at: ago(24), checkedAt: ago(24) }] })[0]?.advisory)
    .toBe("Последен архив: преди 24 часа. Няма проверка на архива през последните 24 часа.");
  expect(status({ ...backups, restores: [{ ...previousTest, testedAt: ago(1), ok: false }] })[0]?.advisory)
    .toBe("Последният опит за връщане не успя.");
});

it("keeps the same OpenMausBot stop across fresh polls, never promotes a cached stop, and resets after a restart", () => {
  const garage = new GarageRouting();
  const id = "openmausbot";
  const sample = (min: number, state: "stopped" | "running" | undefined) => {
    const at = ago(-min / 60);
    const rows = new Map<string, Row & { observedAt: string }>([[id, { id, kind: "system", observedAt: state ? at : ago(2), state: state ? "ok" : "stopped" }]]);
    garage.project(rows, [], state ? [{ id: 7, name: id, state }] : undefined, new Map(), at);
    return rows.get(id)!;
  };
  expect(sample(0, "stopped").stoppedSince).toBe(ago(0));
  expect(sample(1, "stopped").stoppedSince).toBe(ago(0));
  expect(sample(2, "running").stoppedSince).toBeUndefined();
  expect(sample(3, "stopped").stoppedSince).toBe(ago(-3 / 60));
  expect(sample(4, undefined).observedAt).toBe(ago(2));
});

it("distinguishes a later stop from older or conflicting recovery history for the same ID", () => {
  const stopped = node("openmausbot", { state: "stopped", stoppedSince: ago(2) });
  const fixed: FeedItem = { channel: "diagnostics", id: "ok", nodeId: stopped.id, occurredAt: ago(7), title: "Отново", source: "test", transition: "recovered", level: "info" };
  expect(stopTimeline(stopped, [fixed, { ...fixed, nodeId: "nod", occurredAt: ago(1) }], now)).toContain("ново спиране");
  expect(stopTimeline(stopped, [{ ...fixed, occurredAt: ago(1) }, fixed], now)).toContain("не потвърждават");
  expect(stopTimeline({ ...stopped, observedAt: ago(8) }, [fixed], now)).toContain("след проверката");
  expect(stopTimeline(stopped, [{ ...fixed, transition: undefined }], now)).not.toContain("възстановяване");
});
