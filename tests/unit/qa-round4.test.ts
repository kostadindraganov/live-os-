import { expect, it } from "vitest";
import { isTestApproval } from "@/lib/approvals";
import type { FeedItem, NodeView } from "@/lib/contract";
import { dedupe } from "@/lib/dedupe";
import { nextRunText } from "@/lib/scripts";
import { codingStatus, factoryView } from "@/lib/coding";
import { buildTree, dockOrder, nodeStatusText, stateOf } from "@/lib/state";
import { readSupplies } from "@/server/supplies";

const now = Date.parse("2026-12-28T10:00:00Z");
const at = (mins: number) => new Date(now + mins * 60_000).toISOString();
const row = (overrides: Partial<NodeView>): NodeView => ({
  id: "archestra/agent/sf-claude", parentId: "factory/codeden", label: "Claude", kind: "agent", state: "ok", observedAt: at(0), issues: 0, active: false, ...overrides,
});

it("shows a fresh idle SF gateway without claiming health or relabelling stale data", () => {
  const idle = row({ factory: "codeden", catalogOnly: true });
  expect(nodeStatusText(idle, now)).toBe("В покой");
  expect(stateOf(idle, now)).toBe("unknown");
  expect(nodeStatusText({ ...idle, observedAt: at(-4) }, now)).toBe("Неизвестно");
  expect(nodeStatusText({ ...idle, state: "blocked" }, now)).toBe("Има проблем");
});

it("labels an unconfirmed coding member as the factory header counts it", () => {
  const house = row({ id: "factory/codeden", parentId: null, label: "kokimoto-SF", kind: "system", factory: "codeden" });
  const workers = ["a", "b"].map((id) => row({ id, factory: "codeden", catalogOnly: true }));
  expect(workers.map((w) => codingStatus(w, now).label)).toEqual(["Непотвърден", "Непотвърден"]);
  expect(codingStatus(row({ factory: "codeden", catalogOnly: true, observedAt: at(-4) }), now).label).toBe("Неизвестно");
  expect(codingStatus(row({ factory: "codeden" }), now).label).toBe("В покой");
  const nodes = [house, ...workers];
  expect(factoryView(buildTree(nodes), house, now)).toMatchObject({ unconfirmed: 2 });
});

it("never changes MCP slot order for a health or activity update", () => {
  const a = row({ id: "a", kind: "mcp", parentId: "archestra", label: "Z" });
  const b = row({ id: "b", kind: "mcp", parentId: "archestra", label: "A", state: "blocked" });
  const ids = (nodes: NodeView[]) => dockOrder(buildTree(nodes)).map(n => n.id);
  expect(ids([a, b])).toEqual(["a", "b"]);
  expect(ids([{ ...b, state: "ok" }, { ...a, state: "blocked" }])).toEqual(["a", "b"]);
});

it("retires only the requested deadlines; intentional removals are not rejected rows", () => {
  const rows = [
    { id: "bonus/hyperagent", kind: "bonus", label: "Hyperagent бонус", source: "fixture" },
    { id: "subscription/some-old-id", kind: "subscription", label: "YouTube Premium", source: "fixture" },
    { id: "credits/hyperagent", kind: "credits", label: "Hyperagent кредити", source: "fixture" },
  ];
  expect(readSupplies({ file: "ok", rows }, now)).toEqual({ file: "ok", rows: [rows[2]], rejected: 0 });
});

it("dedupes a reformatted report without hiding different runs or results", () => {
  const msg: FeedItem = { id: "new", channel: "reports", level: "info", source: "Notify", occurredAt: at(0), title: "Проверка", body: "## Проверка\n\nРезултат: 2 задачи" };
  expect(dedupe([msg, { ...msg, id: "same", occurredAt: at(-1), body: "Резултат:  2 задачи" },
    { ...msg, id: "older", occurredAt: at(-2), body: "Резултат: 1 задача" }])).toMatchObject([
    { id: "new", body: "Резултат: 2 задачи", times: 2 }, { id: "older", times: 1 },
  ]);
});

it("does not show a stale script schedule or confuse a past time with a future one", () => {
  const script = row({ kind: "script", nextRunAt: at(-2) });
  expect(nextRunText(script, now)).toContain("няма нов час");
  expect(nextRunText({ ...script, observedAt: at(-4), nextRunAt: at(4) }, now)).toBe("Няма актуален график");
});

it("classifies only explicitly marked approvals as tests", () => {
  const check = (title: string) => isTestApproval({ task: { id: "1", title } });
  expect(check("[ТЕСТ] достъп")).toBe(true);
  expect(check("Test: request")).toBe(true);
  expect(check("Провери тестовете на production")).toBe(false);
});
