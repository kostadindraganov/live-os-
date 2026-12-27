import { expect, it } from "vitest";
import type { NodeView } from "@/lib/contract";
import { buildTree, stateOf, summarize } from "@/lib/state";
import { groupFailures } from "@/server/causes";
import { plan3D } from "@/components/map3d/plan";
const now = Date.parse("2026-12-25T12:00:00Z");
const node = (id: string, more: Partial<NodeView> = {}): NodeView => ({ id, label: id, kind: "system", parentId: null,
  state: "blocked", issues: 0, active: false, observedAt: new Date(now).toISOString(), ...more });
const mcp = (n: number) => node(`tool-${n}`, { parentId: "archestra", kind: "mcp" });

it("planted: a red hub, ten dependent MCPs and no duplicate alarms in either projection", () => {
  const raw = [node("archestra"), ...Array.from({ length: 10 }, (_, i) => mcp(i))];
  const grouped = groupFailures(raw, now);
  expect(summarize(grouped, now).blocked.map((v) => v.id)).toEqual(["archestra"]);
  expect(grouped.filter((x) => stateOf(x, now) === "affected")).toHaveLength(10);
  const plan = plan3D(buildTree(grouped), [], now, true, 940, 0);
  expect(plan.sites.filter((s) => s.state === "affected")).toHaveLength(10);
  expect(plan.problems).toBe(0);
  expect(raw.some((x) => x.cause)).toBe(false);
});
it("follows a confirmed chain, but never hides a separate outage, a stopped node or an independent installation fault", () => {
  const list = groupFailures([node("archestra"), mcp(1), node("job", { blockedBy: "tool-1" }),
    { ...mcp(2), independentFault: true }, { ...mcp(3), state: "stopped" }, node("coolify")], now);
  expect(list[2]?.cause).toMatchObject({ root: "archestra", via: "tool-1" });
  expect(summarize(list, now).blocked.map((x) => x.id)).toEqual(["archestra", "tool-2", "coolify"]);
  expect(stateOf(list[4]!, now)).toBe("stopped");
});
it("never infers a cascade from a cycle, a stale or missing dependency, or an ordinary parent", () => {
  const list = groupFailures([node("a", { blockedBy: "b" }), node("b", { blockedBy: "a" }), node("c", { parentId: "b" }),
    node("archestra", { observedAt: new Date(now - 181000).toISOString() }), mcp(1), node("d", { blockedBy: "gone" })], now);
  expect(list.some((x) => x.cause)).toBe(false);
});
it("detaches effects when their root ages out or recovers", () => {
  const hub = node("archestra", { observedAt: new Date(now - 179999).toISOString() });
  const old = groupFailures([hub, mcp(1)], now);
  expect(stateOf(old[1]!, now + 2)).toBe("blocked");
  expect(stateOf(groupFailures([{ ...hub, state: "ok" }, mcp(1)], now)[1]!, now)).toBe("blocked");
});

it("garage keeps the first stop, resets on start, purges deleted items and never parks a missing one", async () => {
  const { SnapshotKeeper } = await import("@/server/keepers");
  const k = new SnapshotKeeper();
  const step = (m: number, state?: "ok" | "stopped", removed: string[] = []) => {
    const observedAt = new Date(now + m * 60000).toISOString();
    const children = state ? [{ ...mcp(1), state, observedAt }] : [];
    k.ingest({ version: 1, generatedAt: observedAt, nodes: [...children], removed }, now + m * 60000);
    return k.view().nodes.find((n) => n.id === "tool-1");
  };
  const stopped = step(0, "stopped");
  expect(step(1, "stopped")?.stoppedSince).toBe(stopped?.observedAt);
  expect(step(2, "ok")?.stoppedSince).toBeUndefined();
  expect(step(3, "stopped")?.stoppedSince).not.toBe(stopped?.observedAt);
  expect(step(4)).toBeUndefined();
  step(5, "ok");expect(step(6, undefined, ["tool-1", "brain"])).toBeUndefined();
  expect(k.view().nodes.find((n) => n.id === "brain")).toMatchObject({ state: "blocked", parentId: null });
});

it("vault health keeps the same incident and a public dependency, never private entry details", async () => {
  const { SnapshotKeeper } = await import("@/server/keepers");
  const k = new SnapshotKeeper();
  for (let n = 0; n < 2; n++) {
    const observedAt = new Date(now + n * 60000).toISOString();
    k.ingest({ version: 1, generatedAt: observedAt, nodes: [node("archestra", { observedAt }),
      node("vault", { observedAt, blockedBy: "archestra", blockedReason: "hidden" })] }, now + n * 60000);
    const vault = groupFailures(k.view().nodes, now + n * 60000).find((v) => v.id === "vault")!;
    expect(vault.cause?.root).toBe("archestra");expect(vault.blockedReason).toBeUndefined();
    expect(vault.problemSince).toBe(new Date(now).toISOString());
  }
});
