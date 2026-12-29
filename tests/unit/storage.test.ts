import { afterEach, expect, it, vi } from "vitest";
import { readConfig } from "../../collector/config.mts";
import { brainInventory, coolifyInventory, corpusInventory, graphInventory, proxmoxInventory,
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

it("ignores legacy Baalda note data and derives direct counts from validated folders, including zero", () => {
  const store = new SnapshotKeeper();
  const vault = "baalda/vault/notes", folder = "baalda/folder/" + "a".repeat(24), nested = "baalda/folder/" + "b".repeat(24);
  const row = (id: string, label: string, parentId: string | null, counts: Record<string, number>) => ({
    id, parentId, label, kind: "store", state: "ok", observedAt: checkedAt,
    stats: Object.entries(counts).map(([label, n]) => ({ label, value: String(n) })),
  });
  const legacy = { baalda: { checkedAt, groups: [{ name: "Old", nodeId: vault, count: 1, items: [{ name: hidden, category: "Factory" }] }] } };
  expect(readStorage(legacy, now).baalda).toBeUndefined();
  store.ingest({ version: 1, generatedAt: checkedAt, storage: legacy, nodes: [
    row("baalda", "Baalda", null, { Хранилища: 1 }), row(vault, "Team", "baalda", { Бележки: 2, Папки: 2 }),
    row(folder, "Factory", vault, { Бележки: 2 }), row(nested, "Archive", folder, { Бележки: 0 }),
  ] }, now);
  const response = storageView(store.storage, vault, "live", health, now);
  expect(response.summary).toMatchObject({ count: 2, unit: "бележки", status: "ok", updatedAt: null, sizeBytes: null });
  expect(response.groups[0]?.categories).toEqual([{ name: "Factory", count: 2 }, { name: "Factory/Archive", count: 0 }]);
  expect(storageView(store.storage, nested, "live", health, now).summary.count).toBe(0);
  expect(JSON.stringify(store.storage)).not.toContain(hidden);
});

it("a missing catalogue group is not a measured zero or proof of read access", () => {
  for (const id of ["brain", "corpus", "coolify"] as const) {
    expect(view(id, { groups: [] }).summary).toMatchObject({ status: "unreadable", count: null });
  }
  expect(view("register", registerInventory([], [], false)).summary).toMatchObject({ status: "ok", count: 0 });
  const legacy = view("vault", { groups: [{ name: "Сейф", count: 2, items: [{ name: hidden }, { name: "Mail", category: "smtp" }] }] });
  expect(legacy.summary).toMatchObject({ status: "partial", count: 2, reason: expect.stringContaining("1 от 2") });
  expect(legacy.groups[0]?.items).toEqual([{ name: "Mail", category: "smtp" }]);
  expect(JSON.stringify(legacy)).not.toContain(hidden);
});

it("an unavailable bank list is not a genuine zero", () => {
  expect(view("brain", brainInventory({ banks: [], total: 0 })).summary).toMatchObject({ status: "ok", count: 0 });
  expect(view("brain", brainInventory({ error: hidden, banks: [] })).summary).toMatchObject({ status: "unreadable", count: null });
});

it("distinguishes confirmed absence from a failed or partial primary read without making up a count", () => {
  const banks = { name: "Банки", count: null, items: [] };
  const collections = { name: "Колекции", count: null, items: [] };
  const tables = { name: "Таблици", count: 1, items: [{ name: "docs" }] };
  for (const marker of [undefined, "not-exposed"] as const) {
    expect(view("brain", { groups: [{ ...banks, gap: marker }] }).summary)
      .toMatchObject({ status: "ok", count: null, catalogueCoverage: "not-exposed" });
    const corpus = { ...collections, gap: marker };
    expect(view("corpus", { groups: [corpus, tables] }).summary)
      .toMatchObject({ status: "ok", count: null, catalogueCoverage: "not-exposed" });
    const partial = view("corpus", { groups: [corpus, { ...tables, gap: "limited" }] });
    expect(partial.summary).toMatchObject({ status: "partial", count: null, reason: expect.stringContaining("частичен") });
    expect(partial.summary.catalogueCoverage).toBeUndefined();
    expect(view("corpus", { groups: [corpus] }).summary).toMatchObject({ status: "unreadable", count: null });
  }
  expect(view("brain", { groups: [{ ...banks, count: 0 }] }).summary)
    .toMatchObject({ status: "ok", count: 0, catalogueCoverage: "readable" });
  expect(view("brain", { groups: [], gap: "banks" }).summary.catalogueCoverage).toBeUndefined();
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

it("counts one relation once, does not combine homonyms across schemas or invent a count on conflict", () => {
  const row = { name: "tasks", schema: "main", row_count: 19 };
  const group = (tables: unknown[]) => view("corpus", corpusInventory({ success: true, tables }, { collections: [] })).groups[1];
  expect(group([row, { ...row }, { ...row, schema: "archive" }])).toMatchObject({ count: 2, items: [
    { nodeId: "corpus/table/main.tasks", count: 19 }, { nodeId: "corpus/table/archive.tasks", count: 19 },
  ] });
  expect(group([row, { ...row, row_count: 20 }])?.items[0]?.count).toBeUndefined();
});

it("explains a count-only vault projection without filling in missing categories", () => {
  const countOnly = vaultInventory({ credentials: [{ id: "sample", name: hidden }, { id: "second" }] });
  const panel = view("vault", countOnly);
  expect(panel.summary).toMatchObject({ count: 2, status: "partial", reason: expect.stringContaining("0 от 2") });
  expect(panel.groups[0]?.items).toEqual([]);
  expect(JSON.stringify(panel)).not.toContain(hidden);
});
