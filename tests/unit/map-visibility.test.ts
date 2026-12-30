import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { factoryView } from "@/lib/coding";
import { CORE_IDS } from "@/lib/pillars";
import { buildTree, dockOrder, summarize } from "@/lib/state";
import { openDb } from "@/server/db";
import { SnapshotKeeper } from "@/server/keepers";
import { changeMapVisibility, withMapVisibility } from "@/server/map-visibility";

it("saves display choices per account and mode; neither collector fields nor the browser can make a protected node selectable", () => {
  const path = join(mkdtempSync(join(tmpdir(), "live-map-")), "prefs.db");
  let db = openDb(path);
  const now = new Date().toISOString();
  const k = new SnapshotKeeper();
  const row = (id: string, more = {}) => ({ id, kind: "system", label: id, state: "ok", observedAt: now, ...more });
  k.ingest({ version: 1, generatedAt: now, nodes: [row("brain", { mapChoice: true, mapHidden: true }),
    row("nod", { state: "blocked" }), row("client/qm", { kind: "client" }), row("archestra/mcp/new", { parentId: "archestra", kind: "mcp" }),
    row("client/new", { kind: "bot" }), row("ai", { parentId: "archestra", kind: "agent" }),
    row("future", { parentId: "archestra", kind: "service" }), row("app", { parentId: "coolify", kind: "service" }), row("factory/codeden", { factory: "codeden" }),
    row("factory/unassigned", { factory: "unassigned" }), row("worker", { kind: "agent", factory: "codeden", parentId: "factory/codeden" })] });
  const nodes = k.view().nodes;
  const change = (id: string, visible = false) => changeMapVisibility(db, "one", "live", nodes, { nodeId: id, visible });
  const view = (user = "one", mode: "live" | "mock" = "live") => {
    const data = withMapVisibility(db, user, mode, nodes);
    return [...data.nodes, ...data.mapExtras!];
  };
  const hidden = (data = view()) => data.filter((n) => n.mapHidden).map((n) => n.id).sort();
  expect(hidden()).toEqual(["vault"]);
  const optional = ["nod", "openmausbot", "ninerouter", "baalda", "ops-scripts"];
  for (const id of [...CORE_IDS.filter((id) => !optional.includes(id)), "app", "missing"]) {
    expect(change(id), id).toBe(false);
  }
  const choices = [...optional, "trueforge", "client/qm", "archestra/mcp/new", "factory/codeden", "factory/marshal",
    "garage", "factory/unassigned", "client/new", "ai", "future", "worker"];
  expect(view().filter((n) => choices.includes(n.id))).toHaveLength(choices.length);
  for (const id of choices) expect(change(id)).toBe(true);
  expect(change("vault", true)).toBe(true);
  db.close(); db = openDb(path);
  expect(hidden()).toEqual(choices.sort());
  expect(hidden(view("two"))).toEqual(["vault"]);
  expect(hidden(view("one", "mock"))).toEqual(["vault"]);
  const data = withMapVisibility(db, "one", "live", nodes).nodes;
  expect(data.some((n) => n.id === "garage" || n.id === "factory/marshal")).toBe(false);
  const later = [...nodes, { ...nodes[0]!, id: "factory/marshal", label: "Kokimoto Factory" }];
  const arrival = withMapVisibility(db, "one", "live", later);
  expect(arrival.nodes.find((n) => n.id === "factory/marshal")?.mapHidden).toBe(true);
  expect(arrival.mapExtras?.some((n) => n.id === "factory/marshal")).toBe(false);
  expect(summarize(data, Date.now()).blocked.map((n) => n.id)).toEqual(["nod"]);
  expect(dockOrder(buildTree(data))).toEqual([]);
  expect(buildTree(data).children.get("factory/codeden")?.map((n) => n.id)).toEqual(["worker"]);
  expect(changeMapVisibility(db, "one", "live", nodes, { reset: true })).toBe(true);
  expect(hidden()).toEqual(["vault"]);
  // A power transition cannot mutate the operator's preference or send a core operator to the garage.
  for (const state of ["stopped", "ok"]) {
    const at = new Date(Date.parse(k.generatedAt!) + 1000).toISOString();
    k.ingest({ version: 1, generatedAt: at, nodes: [row("openmausbot", { state, observedAt: at, garageId: "openmausbot", mapHidden: true })] }, Date.parse(at));
    const op = withMapVisibility(db, "one", "live", k.view().nodes).nodes.find(n => n.id === "openmausbot");
    expect(op).toMatchObject({ state, mapChoice: true });
    expect(op?.mapHidden || op?.garageId).toBeFalsy();
  }
  db.close();
});

it("calls a factory whose agents are all hidden from the map hidden, not unknown", () => {
  const now = new Date().toISOString();
  const k = new SnapshotKeeper();
  const row = (id: string, more = {}) => ({ id, kind: "system", label: id, state: "ok", observedAt: now, ...more });
  const agent = (id: string) => row(id, { kind: "agent", factory: "codeden", parentId: "factory/codeden" });
  k.ingest({ version: 1, generatedAt: now, nodes: [row("factory/codeden", { factory: "codeden" }), agent("a"), agent("b")] });
  const view = (nodes: ReturnType<typeof k.view>["nodes"], mapOnly = true) => {
    const tree = buildTree(nodes);
    return factoryView(tree, tree.byId.get("factory/codeden")!, Date.now(), mapOnly)!;
  };
  const hidden = k.view().nodes.map((n) => (n.kind === "agent" ? { ...n, mapHidden: true as const } : n));
  expect(view(hidden)).toMatchObject({ state: "ok", label: "Скрити: 2", total: 0 });
  expect(view(hidden, false)).toMatchObject({ total: 2 });
  // No agents at all is still missing data.
  expect(view(k.view().nodes.filter((n) => n.kind !== "agent"))).toMatchObject({ state: "unknown", label: "Неизвестно" });
});
