import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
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
    row("app", { parentId: "coolify", kind: "service" }), row("factory/codeden", { factory: "codeden" }),
    row("factory/unassigned", { factory: "unassigned" }), row("worker", { kind: "agent", factory: "codeden", parentId: "factory/codeden" })] });
  const nodes = k.view().nodes;
  const change = (id: string, visible = false) => changeMapVisibility(db, "one", "live", nodes, { nodeId: id, visible });
  const view = () => withMapVisibility(db, "one", "live", nodes);
  const hidden = (data = view()) => data.filter((n) => n.mapHidden).map((n) => n.id).sort();
  expect(hidden()).toEqual(["vault"]);
  for (const id of [...CORE_IDS.filter((id) => !["nod", "openmausbot"].includes(id)), "worker", "factory/unassigned", "app", "missing"]) {
    expect(change(id), id).toBe(false);
  }
  const choices = ["nod", "openmausbot", "trueforge", "client/qm", "archestra/mcp/new", "factory/codeden"];
  for (const id of choices) expect(change(id)).toBe(true);
  expect(change("vault", true)).toBe(true);
  db.close(); db = openDb(path);
  expect(hidden()).toEqual(choices.sort());
  expect(hidden(withMapVisibility(db, "two", "live", nodes))).toEqual(["vault"]);
  expect(hidden(withMapVisibility(db, "one", "mock", nodes))).toEqual(["vault"]);
  expect(summarize(view(), Date.now()).blocked.map((n) => n.id)).toEqual(["nod"]);
  expect(dockOrder(buildTree(view()), Date.now())).toEqual([]);
  expect(buildTree(view()).children.get("factory/codeden")?.map((n) => n.id)).toEqual(["worker"]);
  expect(changeMapVisibility(db, "one", "live", nodes, { reset: true })).toBe(true);
  expect(hidden()).toEqual(["vault"]);
  db.close();
});
