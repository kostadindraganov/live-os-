import { expect, it } from "vitest";
import { GarageRouting } from "../../collector/garage.mts";
import type { Row } from "../../collector/readers.mts";
import type { FeedItem, NodeView } from "@/lib/contract";
import { stopTimeline } from "@/lib/incident-note";
import { summarize } from "@/lib/state";
import { withStatusNotes } from "@/server/status-notes";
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

it("keeps a fully read OmniGraph out of partial data, and still names lost measurements", () => {
  const writes = { today: 0, week: 0 };
  const [graph] = withStatusNotes([node("omnigraph")], { omnigraph: { checkedAt: ago(0), groups: [], graphStats: {
    checkedAt: ago(0), responseMs: 6, graphs: [
      { id: "agent-work", counts: { nodes: 107, edges: 0 }, writes },
      { id: "engineering", counts: { nodes: 10, edges: 3 }, writes },
      { id: "brain", counts: { nodes: 20, edges: 6 } },
      { id: "archive", counts: { nodes: 0, edges: 0 }, writes: { ...writes, last: { at: ago(14 * 24), by: "not-for-the-map" } } },
    ],
  } } }, null, "mock", source, now);
  // QA #254: sparse links and an old write are shown in the OmniGraph panel, not as partial data on a live service.
  expect(graph?.advisory).toBeUndefined();
  expect(JSON.stringify(graph)).not.toMatch(/not-for-the-map|archive|agent-work|graphStats/);
  const [lost] = withStatusNotes([node("omnigraph")], { omnigraph: { checkedAt: ago(0), groups: [], graphStats: {
    checkedAt: ago(0), responseMs: 6, graphs: [{ id: "engineering", counts: { nodes: 10, edges: 3 }, writes: { today: 1, week: 1, partialWeek: true } }],
  } } }, null, "mock", source, now);
  expect(lost?.advisory).toContain("Част от измерванията липсват");
});

it("qualifies the actual backup, stopped children and router warnings without inferring counts from model listings", () => {
  const rows = [node("archestra"), node("child", { parentId: "archestra", state: "stopped" }),
    node("ninerouter", { stats: [{ label: "Грешки за последния час", value: "2" }, { label: "Недостъпни доставчици", value: "1" },
      { label: "Изключени доставчици", value: "1" }] })];
  const b = { nodeId: "archestra", kind: "file" as const, at: ago(35), checkedAt: ago(0), where: "not-for-the-map", source: "test" };
  const notes = withStatusNotes(rows, {}, { machine: "ok", file: "ok", covered: [], restores: [], rows: [b] }, "mock", source, now);
  expect(notes[0]?.advisory).toMatch(/Спрени части: 1.*35 часа.*не е изпробвано/);
  expect(notes[0]?.advisory).not.toContain(b.where);
  expect(notes[2]?.advisory).toMatch(/час: 2.*Недостъпни доставчици: 1.*Изключени доставчици: 1/);
  expect(withStatusNotes([node("ninerouter")], {}, null, "mock", source, now)[0]?.advisory).toBeUndefined();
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
