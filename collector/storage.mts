/** Project read-only catalogues at the boundary. No document, row, credential, file or error text is copied. */
import type { StorageGap, StorageItem, StorageList, StorageReading } from "../src/lib/storage.ts";
import { storageName } from "../src/server/storage-name.ts";
import { time } from "./approvals.mts";
import { getJson, ReadError } from "./http.mts";
import type { Target } from "./config.mts";

type Json = Record<string, unknown>;
const record = (v: unknown): v is Json => !!v && typeof v === "object" && !(v instanceof Error) && !Array.isArray(v);
const natural = (v: unknown) => typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : undefined;
const id = (v: unknown) => typeof v === "string" && /^[a-z0-9][a-z0-9._:-]{0,79}$/i.test(v) ? v : undefined;
const errorOf = (x: unknown): StorageGap => x instanceof ReadError ? x.trouble : "unreadable";
const metadata = (v: Json) => ({ sizeBytes: natural(v.sizeBytes ?? v.size_bytes), updatedAt: time(v.updatedAt ?? v.updated_at) });
const empty = (name: string, gap: StorageGap): StorageList => ({ name, gap, count: null, items: [] });
/** Optional catalogue confirmed absent after a complete tools/list scan: neutral, not a read failure. */
const absentCatalogue = (x: unknown) => x instanceof Error && (x as { complete?: unknown }).complete === true;
const entry = (name: unknown, extra: Omit<StorageItem, "name"> = {}) => {
  const label = storageName(name);
  return label ? { name: label, ...extra } : undefined;
};

/** A page can supply a trustworthy total even if we display only a bounded set of names. */
export function catalogue(input: unknown, field: string) {
  const body = record(input) ? input : undefined;
  const rows = Array.isArray(input) ? input : body?.[field];
  if (body?.error || body?.success === false || !Array.isArray(rows) || !rows.every(record)) return;
  const page = record(body?.pageInfo) ? body.pageInfo : body;
  const total = natural(page?.totalRows ?? page?.total);
  if (total !== undefined && total < rows.length) return;
  const more = !!body?.nextCursor || page?.isLastPage === false || page?.hasNext === true || page?.hasMore === true || (total ?? 0) > rows.length;
  return { rows: rows as Json[], count: more ? total ?? null : rows.length, more };
}

function project(name: string, raw: unknown, field: string, make: (v: Json) => StorageItem | undefined): StorageList {
  const page = catalogue(raw, field);
  if (!page) return empty(name, errorOf(raw));
  const items = page.rows.slice(0, 160).flatMap(v => make(v) ?? []);
  const gap = page.more || page.rows.length > 160 ? "limited" : items.length !== page.rows.length ? "hidden" : undefined;
  return { name, count: page.count, gap, items };
}

export function registerInventory(bases: Json[], tables: unknown[], more: boolean): StorageReading {
  const groups = bases.slice(0, 5).flatMap((b, i) => {
    const name = storageName(b.title), baseId = id(b.id);
    if (!name || !baseId) return [];
    const group = project(name, tables[i], "list", t => entry(t.title ?? t.table_name, {
      ...metadata(t), count: natural(t.row_count), countUnit: "rows",
    }));
    return [{ ...group, nodeId: `register/base/${baseId}` }];
  });
  return { groups, gap: more || bases.length > 5 ? "limited" : groups.length !== bases.length ? "hidden" : undefined };
}

export function total(read: StorageReading) {
  return read.gap || read.groups.some(g => g.count === null) ? undefined : read.groups.reduce((n, g) => n + g.count!, 0);
}

export function corpusInventory(tables: unknown, collections: unknown): StorageReading {
  const groups = [project("Колекции", collections, "collections", x => entry(x.name, {
    ...metadata(x), count: natural(x.document_count ?? x.documentCount), countUnit: "documents",
  }))];
  if (groups[0]!.count === null && !groups[0]!.items.length) groups[0]!.gap = "collections";
  const tableList = catalogue(tables, "tables");
  if (tableList && record(tables) && tables.success === true) {
    // The same schema + table is one relation. Equal labels in other schemas are not duplicates.
    const unique = Map.groupBy(tableList.rows, (t) => JSON.stringify([t.schema ?? "main", t.name]));
    const distinct = [...unique.values()].map(([t, ...copies]) => {
      if (!t || copies.some((other) => other.row_count !== t.row_count)) return { ...t, row_count: undefined };
      return t;
    });
    const tableGroup = project("Таблици", distinct, "tables", t => {
      const key = id(`${String(t.schema ?? "main")}.${String(t.name ?? "")}`);
      return entry(t.name, { ...metadata(t), category: storageName(t.schema ?? "main"), count: natural(t.row_count), countUnit: "rows",
        nodeId: key ? `corpus/table/${key}` : undefined });
    });
    if (tableList.more) { tableGroup.gap = "limited"; tableGroup.count = distinct.length === tableList.rows.length ? tableList.count : null; }
    groups.push(tableGroup);
    if (absentCatalogue(collections)) groups[0]!.gap = "not-exposed";
  }
  return { groups };
}

export function brainInventory(banks: unknown): StorageReading {
  if (absentCatalogue(banks)) return { groups: [empty("Банки", "not-exposed")] };
  if (!catalogue(banks, "banks")) return { groups: [], gap: "banks" };
  return { groups: [project("Банки", banks, "banks", b => entry(b.name || b.bank_id, {
    ...metadata(b), updatedAt: time(b.last_write_at ?? b.updated_at), count: natural(b.fact_count), countUnit: "facts",
  }))] };
}

export function graphInventory(graphs: unknown): StorageReading {
  return { groups: [project("Графове", graphs, "graphs", g => entry(g.graph_id === "brain" ? "brain" : g.display_name ?? g.graph_id, {
    ...(g.graph_id === "brain" ? {} : metadata(g)), count: natural(g.node_count), countUnit: "nodes", nodeId: id(g.graph_id) ? `omnigraph/graph/${g.graph_id}` : undefined,
  }))] };
}

export function vaultInventory(raw: unknown): StorageReading {
  // Only definition labels and kinds. An older response containing only IDs/names provides the count alone.
  return { groups: [project("Сейф", raw, "credentials", x => {
    const kind = storageName(x.kind);
    return kind && /^[a-z][a-z0-9_-]{0,31}$/.test(kind) ? entry(x.name, { category: kind }) : undefined;
  })] };
}

export function proxmoxInventory(resources: Json[]): StorageReading {
  const groups = new Map<string, StorageList>();
  const seen = new Map<string, StorageItem>();
  let gap: StorageGap | undefined;
  for (const r of resources) {
    if (r.type !== "storage") continue;
    const shared = r.shared === 1 || r.shared === true || r.shared === "1";
    const node = shared ? "" : storageName(id(r.node)), name = storageName(r.storage);
    if (!name || node === undefined) { gap = "hidden"; continue; }
    const key = `${node}/${name}`;
    const prior = seen.get(key);
    const item: StorageItem = { name, category: storageName(r.plugintype), sizeBytes: natural(r.disk), capacityBytes: natural(r.maxdisk),
      availability: r.status === "available" ? "online" : r.status === "unavailable" ? "offline" : "unknown" };
    if (prior) {
      if (prior.sizeBytes !== item.sizeBytes) delete prior.sizeBytes;
      if (prior.capacityBytes !== item.capacityBytes) delete prior.capacityBytes;
      if (prior.availability !== item.availability) prior.availability = "unknown";
      continue;
    }
    seen.set(key, item);
    const group: StorageList = groups.get(node) ?? { name: node || "Споделени", nodeId: node ? `proxmox/host/${node}` : undefined, count: 0, items: [] };
    group.items.push(item);
    group.count = group.items.length; groups.set(node, group);
  }
  return { groups: [...groups.values()], gap: gap ?? (groups.size ? undefined : "unavailable") };
}

/** Storage endpoints can include file contents with powerful tokens. Never reuse the normal Coolify token. */
export async function coolifyInventory(resources: Json[], readOnly?: Target): Promise<StorageReading> {
  const apps = resources.filter(r => r.type === "application" || Array.isArray(r.persistent_storages));
  const groups = await Promise.all(apps.slice(0, 8).map(async r => {
    const app = id(r.uuid), name = storageName(r.name);
    if (!name || !app) return;
    let data: unknown = r;
    if (!Array.isArray(r.persistent_storages)) {
      if (!readOnly) return { ...empty(name, "volumes"), nodeId: `coolify/app/${app}` };
      data = await getJson(`${readOnly.url}/api/v1/applications/${app}/storages`, { Authorization: `Bearer ${readOnly.key}` }, AbortSignal.timeout(3000)).catch(e => e);
    }
    const list = project(name, data, "persistent_storages", v => entry(v.name, metadata(v)));
    return { ...list, nodeId: `coolify/app/${app}` };
  }));
  const visible = groups.filter(g => g !== undefined);
  return { groups: visible, gap: apps.length > 8 ? "limited" : !apps.length ? "volumes" : visible.length < apps.length ? "hidden" : undefined };
}

