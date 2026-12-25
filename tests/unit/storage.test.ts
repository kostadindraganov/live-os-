import { afterEach, expect, it, vi } from "vitest";
import { readConfig } from "../../collector/config.mts";
import { baaldaInventory, brainInventory, coolifyInventory, corpusInventory, graphInventory, proxmoxInventory,
  registerInventory, vaultInventory } from "../../collector/storage.mts";
import type { StorageReading, StorageRoot } from "@/lib/storage";
import { STALE_AFTER_MS } from "@/lib/state";
import { SnapshotKeeper } from "@/server/keepers";
import { readStorage, storageRoot, storageView } from "@/server/storage";

const now = Date.parse("2026-12-25T21:00:00Z"), checkedAt = new Date(now).toISOString(), updatedAt = new Date(now - 2000).toISOString();
const health = { state: "ok" as const, generatedAt: checkedAt, rejected: 0 };
const hidden = "not-for-the-panel";
const view = (root: StorageRoot, data: StorageReading, nodeId: string = root) => storageView(
  readStorage({ [root]: { ...data, checkedAt } }, now), nodeId, "live", health, now);
afterEach(() => vi.unstubAllGlobals());

it("Baalda walks metadata pages, groups names by folder and never reads or publishes text, paths or IDs", async () => {
  const list = vi.fn(async (args: { cursor?: string }[]) => [{ results: [{ docId: `${hidden}-${args[0]?.cursor ?? "first"}`, title: hidden, body: hidden,
    relPath: args[0]?.cursor ? "Екип/Втора.md" : "Екип/Първа.md", updatedAt }], nextCursor: args[0]?.cursor ? null : "cursor2" }]);
  const data = await baaldaInventory([{ vaultId: "notes", name: "kokikillara" }], list);
  expect(list).toHaveBeenCalledTimes(2);
  const detail = view("baalda", data, "baalda/vault/notes");
  expect(detail.summary).toMatchObject({ count: 2, status: "ok", checkedAt, updatedAt, sizeBytes: null });
  expect(detail.groups[0]).toMatchObject({ name: "kokikillara", categories: [{ name: "Екип", count: 2 }],
    items: [{ name: "Първа" }, { name: "Втора" }] });
  expect(JSON.stringify(data)).not.toMatch(/not-for-the-panel|cursor2|\.md|relPath/);
  expect(view("baalda", data, "baalda/vault/another").groups).toEqual([]);
});

it("missing pages, refused reads, hidden names and genuine zero are distinct", async () => {
  const data = await baaldaInventory([{ vaultId: "v", name: "V" }], async () => [{ results: [{ relPath: "A.md" }], nextCursor: "repeated" }]);
  expect(view("baalda", data).summary).toMatchObject({ status: "partial", count: null, reason: expect.any(String) });
  const blocked = await baaldaInventory([{ vaultId: "v", name: "V" }], async () => [new Error(hidden)]);
  expect(view("baalda", blocked).summary).toMatchObject({ status: "unreadable", count: null });
  const unsafe = await baaldaInventory([{ vaultId: "v", name: "V" }], async () => [[{ relPath: `Personal/${hidden}.md` }, { relPath: `key=${hidden}.md` }]]);
  expect(JSON.stringify(unsafe)).not.toContain(hidden);
  expect(view("baalda", unsafe).summary.status).toBe("partial");
  expect(view("brain", brainInventory({ banks: [], total: 0 })).summary).toMatchObject({ status: "ok", count: 0 });
  expect(view("brain", brainInventory({ error: hidden, banks: [] })).summary).toMatchObject({ status: "unreadable", count: null });
});

it("keeps collections separate from tables and reads only metadata for banks, graphs and Register bases", () => {
  const tables = { success: true, tables: [{ name: "docs", schema: "main", row_count: 23, rows: [hidden] }] };
  const partial = view("corpus", corpusInventory(tables, undefined));
  expect(partial.summary).toMatchObject({ count: null, status: "partial", unit: "колекции" });
  expect(partial.groups[1]).toMatchObject({ name: "Таблици", count: 1 });
  const corpus = corpusInventory(tables, { collections: [{ name: "Books", document_count: 12 }] });
  expect(view("corpus", corpus).summary.count).toBe(1);
  expect(view("corpus", corpus, "corpus/table/main.docs").summary).toMatchObject({ count: 23, unit: "редове" });
  const banks = brainInventory({ banks: [{ name: "Team", fact_count: 7, last_write_at: updatedAt, mission: hidden }], total: 1 });
  expect(view("brain", banks).groups[0]?.items[0]).toMatchObject({ name: "Team", count: 7, updatedAt });
  const graphs = graphInventory({ graphs: [{ graph_id: "work", display_name: "Work", node_count: 13, nodes: [hidden] }] });
  expect(view("omnigraph", graphs, "omnigraph/graph/work").summary).toMatchObject({ count: 13, unit: "възли" });
  const register = registerInventory([{ id: "base1", title: "Tasks" }, { id: "base2", title: "Other" }],
    [{ list: [{ title: "Board", description: hidden }] }, new Error(hidden)], false);
  expect(view("register", register).summary).toMatchObject({ count: null, status: "partial" });
  expect(view("register", register, "register/base/base1").groups[0]?.items[0]?.name).toBe("Board");
  expect(JSON.stringify({ corpus, banks, graphs, register })).not.toContain(hidden);
});

it("vault projection strips all but labelled definitions and counts, even on a hostile snapshot", () => {
  const vault = vaultInventory({ credentials: [{ name: "GitHub", kind: "github_app", value: hidden, key: hidden, id: hidden, description: hidden },
    { name: `Bearer ${hidden}`, kind: "api_key" }, { id: hidden, name: hidden }] });
  expect(JSON.stringify(vault)).not.toContain(hidden);
  const first = vault.groups[0]!.items[0]!;
  Object.assign(first, { password: hidden, raw: hidden, sizeBytes: 250, updatedAt });
  const k = new SnapshotKeeper();
  k.ingest({ version: 1, generatedAt: checkedAt, nodes: [{ id: "vault", state: "ok", observedAt: checkedAt,
    stats: [{ label: "Ключове в сейфа", value: "3" }, { label: "Unexpected", value: hidden }] }], storage: { vault: { ...vault, checkedAt } } }, now);
  const response = storageView(k.storage, "vault", "live", health, now);
  expect(response.summary).toMatchObject({ count: 3, status: "partial", sizeBytes: null, updatedAt: null });
  expect(response.groups[0]?.items).toEqual([{ name: "GitHub", category: "github_app" }]);
  expect(JSON.stringify(k.view())).not.toMatch(/GitHub|not-for-the-panel/);
  expect(JSON.stringify(response)).not.toContain(hidden);
  expect(storageRoot("vault/entry/1")).toBeUndefined();
  expect(storageRoot("baalda/vault/../../vault")).toBeUndefined();
});

it("counts shared Proxmox storage once, sums measured bytes only and marks incomplete sizes unknown", () => {
  const shared = { type: "storage", storage: "nas", shared: 1, disk: 20, maxdisk: 80, status: "available" };
  const resources = [{ ...shared, node: "a" }, { ...shared, node: "b" }, { ...shared, shared: 0, node: "a", storage: "local", disk: 0 }];
  const full = proxmoxInventory(resources);
  expect(view("proxmox", full).summary).toMatchObject({ count: 2, sizeBytes: 20, capacityBytes: 160, updatedAt: null });
  expect(view("proxmox", full, "proxmox/host/a").summary).toMatchObject({ count: 1, sizeBytes: 0 });
  expect(view("proxmox", proxmoxInventory([...resources, { ...shared, node: "c", disk: 7 }])).summary.sizeBytes).toBeNull();
});

it("Coolify requests only volume metadata with a separate key; files, mount paths and guessed sizes stay out", async () => {
  const app = { type: "application", uuid: "app1", name: "Test" };
  const get = vi.fn(async () => Response.json({ persistent_storages: [{ name: "data", size: 123, mount_path: hidden, updated_at: updatedAt }],
    file_storages: [{ content: hidden }] }));
  vi.stubGlobal("fetch", get);
  expect(view("coolify", await coolifyInventory([app])).summary).toMatchObject({ status: "unreadable", count: null });
  expect(get).not.toHaveBeenCalled();
  const config = { COLLECTOR_READ_KEY: "r".repeat(40), COOLIFY_URL: "https://example.invalid", COOLIFY_KEY: "ordinary" };
  expect(() => readConfig({ ...config, COOLIFY_STORAGE_KEY: "ordinary" })).toThrow(/own metadata/);
  const data = await coolifyInventory([app], readConfig({ ...config, COOLIFY_STORAGE_KEY: "volume-only" }).volumeReader);
  expect(get).toHaveBeenCalledWith("https://example.invalid/api/v1/applications/app1/storages", expect.objectContaining({ method: "GET", redirect: "manual" }));
  expect(view("coolify", data, "coolify/app/app1").summary).toMatchObject({ status: "ok", count: 1, sizeBytes: null, updatedAt });
  expect(JSON.stringify(data)).not.toContain(hidden);
});

it("never refreshes a stale snapshot by reading it again, or shows data after a source failure", () => {
  const snap = readStorage({ brain: { ...brainInventory({ banks: [{ name: "One" }] }), checkedAt } }, now);
  for (const [time, state] of [[now + STALE_AFTER_MS + 1, "ok"], [now, "failing"]] as const) {
    expect(storageView(snap, "brain", "live", { ...health, state }, time)).toMatchObject({ summary: { status: "stale", count: null, checkedAt }, groups: [] });
  }
  expect(readStorage({ brain: { ...snap.brain, checkedAt: new Date(now + 600_000).toISOString() } }, now)).toEqual({});
  expect(storageView({}, "brain", "mock", health, now).summary).toMatchObject({ status: "unreadable", count: null, checkedAt: null });
});
