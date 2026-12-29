import { z } from "zod";
import type { DataMode, SourceHealth, SourceNode } from "@/lib/contract";
import { MAX_CLOCK_SKEW_MS, STALE_AFTER_MS } from "@/lib/state";
import { STORAGE_GAPS, STORAGE_ROOTS, type StorageGap, type StorageList, type StorageRoot,
  type StorageSnapshot, type StorageStatus, type StorageView } from "@/lib/storage";
import { GRAPH_ISSUES, GRAPH_STALE, type GraphIssue } from "@/lib/omnigraph";
import { readGraphStats } from "./omnigraph";
import { storageName } from "./storage-name";
import { scrub } from "./scrub";

// Only known map IDs. These values are never interpolated into an upstream request.
const prefixes = ["baalda/vault", "baalda/folder", "baalda/root", "register/base", "corpus/table", "omnigraph/graph", "proxmox/host", "coolify/app"];
export function storageRoot(id: string): StorageRoot | undefined {
  const [root, kind, key, ...extra] = id.split("/");
  if (kind !== undefined && (extra.length || !prefixes.includes(`${root}/${kind}`) || !key ||
      !/^[a-z0-9][a-z0-9._:-]{0,79}$/i.test(key) || scrub(key) !== key)) return;
  return STORAGE_ROOTS.find(r => r === root);
}

const label = z.string().refine(s => storageName(s) === s);
const number = z.int().nonnegative();
const timestamp = z.iso.datetime({ offset: true });
const item = z.object({ name: label, category: label.optional(), nodeId: z.string().optional(), count: number.optional(),
  countUnit: z.enum(["rows", "nodes", "facts", "documents"]).optional(), sizeBytes: number.optional(), capacityBytes: number.optional(),
  updatedAt: timestamp.optional(), availability: z.enum(["online", "offline", "unknown"]).optional() });
const list = z.object({ name: label, nodeId: z.string().optional(), count: number.nullable(), gap: z.enum(STORAGE_GAPS).optional(),
  items: z.array(item).max(240) });
const inventory = z.object({ checkedAt: timestamp, groups: z.array(list).max(32), gap: z.enum(STORAGE_GAPS).optional() });

/** The deployed collector (#100) omits the gap for a confirmed-absent catalogue after a successful primary read. */
function catalogueAbsent(root: StorageRoot, group: StorageList | undefined) {
  const name = root === "brain" ? "Банки" : root === "corpus" ? "Колекции" : undefined;
  return group && group.name === name && !group.nodeId && group.count === null && !group.items.length && (!group.gap || group.gap === "not-exposed");
}

/** Never trust a legacy note-level inventory. Reconstruct Baalda from the current, validated folder rows only. */
function baaldaFolders(nodes: ReadonlyMap<string, SourceNode>): StorageSnapshot["baalda"] {
  const pillar = nodes.get("baalda");
  if (!pillar || pillar.state !== "ok") return;
  const checkedAt = pillar.observedAt;
  const metric = (n: SourceNode, label: string) => {
    const v = n.stats?.find(s => s.label === label)?.value;
    return v && /^\d{1,10}$/.test(v) ? Number(v) : null;
  };
  const children = Map.groupBy([...nodes.values()].filter(n => n.kind === "store" && n.observedAt === checkedAt &&
    storageRoot(n.id) === "baalda" && storageName(n.label)), n => n.parentId);
  const vaults = (children.get("baalda") ?? []).filter(n => n.id.startsWith("baalda/vault/"));
  const groups: StorageList[] = vaults.slice(0, 5).map(vault => {
    const count = metric(vault, "Бележки"), folders = metric(vault, "Папки");
    const items: StorageList["items"] = [];
    const pending = [{ id: vault.id, path: "" }];
    let seen = 0;
    for (const parent of pending) {
      for (const f of children.get(parent.id) ?? []) {
        const root = !parent.path && f.id === vault.id.replace("/vault/", "/root/") && f.label === "В корена";
        if (!root && !/^baalda\/folder\/[0-9a-f]{24}$/.test(f.id)) continue;
        if (!root) seen++;
        const name = parent.path + f.label, direct = metric(f, "Бележки");
        if (direct !== null) items.push({ name, nodeId: f.id, count: direct, countUnit: "notes" });
        if (!root && f.label.toLowerCase() !== "personal") pending.push({ id: f.id, path: `${name}/` });
      }
    }
    const complete = count !== null && folders === seen && items.reduce((n, i) => n + i.count!, 0) === count;
    return { name: vault.label, nodeId: vault.id, count, items, gap: complete ? undefined : "unreadable" };
  });
  const expected = metric(pillar, "Хранилища");
  return { checkedAt, groups, gap: expected === null ? "unavailable" : expected !== groups.length ? "limited" : undefined };
}

/** An invalid inventory cannot break the map or affect a different storage service. */
export function readStorage(raw: unknown, latest: number, nodes: ReadonlyMap<string, SourceNode> = new Map()): StorageSnapshot {
  const out: StorageSnapshot = {};
  const baalda = baaldaFolders(nodes);
  if (baalda) out.baalda = baalda;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const root of STORAGE_ROOTS) {
    if (root === "baalda") {
      const failure = z.object({ checkedAt: timestamp, groups: z.tuple([]), gap: z.enum(["denied", "unreachable", "unreadable"]) })
        .safeParse((raw as Record<string, unknown>).baalda);
      if (failure.success && Date.parse(failure.data.checkedAt) <= latest) out.baalda = failure.data;
      continue;
    }
    const parsed = inventory.safeParse((raw as Record<string, unknown>)[root]);
    if (!parsed.success || Date.parse(parsed.data.checkedAt) > latest + MAX_CLOCK_SKEW_MS) continue;
    const { groups, gap } = parsed.data;
    const checked = Math.min(latest, Date.parse(parsed.data.checkedAt));
    const optionalCatalogue = root === "brain" ? "Банки" : root === "corpus" ? "Колекции" : undefined;
    if (groups.flatMap(g => g.items).length > 240 || groups.some((g, index) => {
      // After a successful primary read, an unadvertised catalogue can have no names or total without a gap.
      const noCount = index === 0 && g.name === optionalCatalogue && !g.nodeId && g.count === null && !g.items.length;
      return (g.nodeId && storageRoot(g.nodeId) !== root) || (g.count !== null && g.count < g.items.length) ||
        (!g.gap && g.count !== g.items.length && !noCount) ||
        g.items.some(i => (i.nodeId && storageRoot(i.nodeId) !== root) || (i.updatedAt && Date.parse(i.updatedAt) > checked + MAX_CLOCK_SKEW_MS));
    })) continue;
    // An empty group list is not an explicit empty bank/collection/volume list.
    if (!gap && !groups.length && (root === "brain" || root === "corpus" || root === "coolify")) continue;
    if (root === "vault") {
      // Deliberately narrower than other catalogues, even for an over-generous or older collector.
      if (groups.length > 1 || (!groups.length && !gap) || groups.some(g => g.name !== "Сейф" || g.nodeId)) continue;
      for (const g of groups) {
        const visible = g.items.flatMap(({ name, category }) => category && /^[a-z][a-z0-9_-]{0,31}$/.test(category) ? [{ name, category }] : []);
        if (visible.length !== g.items.length) g.gap ??= "hidden";
        g.items = visible;
      }
    }
    const absent = catalogueAbsent(root, groups[0]);
    if ((absent && root === "corpus" && groups[1]?.name !== "Таблици") || gap === "not-exposed" ||
        groups.some((g, index) => g.gap === "not-exposed" && !(index === 0 && absent))) continue;
    out[root] = { checkedAt: new Date(checked).toISOString(), groups, gap };
    if (root === "omnigraph") {
      const pillar = nodes.get(root);
      const payload = (raw as { omnigraph?: { graphStats?: unknown; graphIssue?: unknown } }).omnigraph;
      const values = payload?.graphStats;
      const issue = z.enum(GRAPH_ISSUES).safeParse(payload?.graphIssue).data;
      const stopped = nodes.size && (!pillar || pillar.state !== "ok" || pillar.power === "stopped" || latest - Date.parse(pillar.observedAt) > STALE_AFTER_MS);
      const stats = values !== undefined && !stopped && !gap ? readGraphStats(values, latest) : null;
      if (stopped || (values !== undefined && !stats)) {
        out[root] = { checkedAt: new Date(checked).toISOString(), groups: [], gap: gap ?? "unreadable", graphStats: null,
          graphIssue: stopped ? undefined : issue, listedGraphs: stopped || gap ? undefined : groups[0]?.count ?? undefined };
        continue;
      }
      if (stats) { out[root].graphStats = stats; out[root].graphIssue = issue; }
      for (const g of groups) g.items = g.items.map((item) => {
        const row = stats?.graphs.find((r) => item.nodeId === `omnigraph/graph/${r.id}`);
        if (item.nodeId === "omnigraph/graph/brain") return { name: "brain", nodeId: item.nodeId,
          count: row ? row.counts?.nodes : item.count, countUnit: "nodes" };
        return row ? { ...item, count: row.counts?.nodes, countUnit: "nodes", updatedAt: row.writes?.last?.at } : item;
      });
    }
  }
  return out;
}

const INFO: Record<StorageRoot, [string, string, string]> = {
  baalda: ["Baalda · Archestra", "бележки", "Виждаш само папки и броя на бележките пряко в тях. Личната папка показва само общ брой."],
  register: ["Register · NocoDB", "таблици", "Всяка база съдържа таблици. Виждаш структурата им, без записи от редовете."],
  corpus: ["DuckDB / Corpus", "колекции", "Колекциите обединяват документи. Таблиците са структурата на DuckDB и се броят отделно."],
  brain: ["Brain · Hindsight", "банки", "Всяка банка пази отделна памет. Списъкът не включва спомени или инструкции."],
  omnigraph: ["OmniGraph", "графове", "Всеки граф описва връзките между обекти. Не се извлича съдържанието на възлите."],
  vault: ["Сейф · Archestra", "записи", "Виждаш само разрешени имена с потвърдена категория. При липсваща категория остава само броят. Стойности не се четат."],
  proxmox: ["Proxmox · ресурси", "хранилища", "Локалните дискове са по машини. Споделеното хранилище се брои веднъж за целия клъстер."],
  coolify: ["Coolify · постоянни томове", "томове по приложения", "Томовете пазят данните на приложенията при обновяване. Не се показват файлове или пътища."],
};
const WHY: Record<StorageGap, string> = {
  denied: "Не се чете: източникът отказа достъп.", unreachable: "Не се чете: източникът не отговори.",
  unreadable: "Не се чете: липсва разпознаваем списък.", limited: "Списъкът е частичен. Не всички имена са заредени.",
  hidden: "Някои имена липсват или не са безопасни за показване.", unavailable: "Не се чете: липсват данни за това хранилище.",
  collections: "Колекциите не се четат през този достъп до Corpus.", banks: "Списъкът с банки не е достъпен през този вход на Hindsight.",
  volumes: "Не се четат томове. Нужен е достъп само до метаданните в Coolify.",
  "not-exposed": "Каталогът не се предлага през тази връзка. Основните данни се четат.",
};
const status = (gap: StorageGap | undefined, readable: boolean): StorageStatus => !gap || gap === "not-exposed" ? "ok" : readable ? "partial" : "unreadable";
const usable = (g: StorageList) => g.count !== null || !!g.items.length;
const sum = (values: (number | null | undefined)[]) => {
  if (!values.length || values.some(n => n == null)) return null;
  const total = values.reduce<number>((n, v) => n + v!, 0);
  return Number.isSafeInteger(total) ? total : null;
};

const GRAPH_REASON: Record<GraphIssue, string> = {
  discovery: "Няма разпознати графове от omnigraph__graphs.",
  catalogue: "Списъкът с инструменти (tools/list) не се прочете докрай.",
  snapshot: "В шлюза на колектора липсва omnigraph__snapshot. Броят възли и връзки е неизвестен.",
  journal: "В шлюза на колектора липсва omnigraph__commits_list. Записванията са неизвестни.",
  denied: "Archestra отказа достъп при измерването.",
  timeout: "Времето за измерване изтече. Показваме само получените данни.",
  offline: "Няма връзка с източника на статистиката.",
  invalid: "Отговорът за статистиката не съдържа разпознаваеми данни.",
  pending: "Изчакваме следващото измерване. Статистиката се проверява през пет минути.",
};

export function storageView(all: StorageSnapshot, nodeId: string, mode: DataMode, health: SourceHealth, now: number): StorageView {
  const root = storageRoot(nodeId)!;
  const [source, unit, about] = INFO[root];
  const read = all[root];
  const checkedAt = read?.checkedAt ?? null;
  const summary: StorageView["summary"] = { source, unit, about, status: "unreadable", reason: WHY.unavailable, checkedAt,
    count: null, sizeBytes: null, capacityBytes: null, updatedAt: null, missing: {} };
  const result: StorageView = { nodeId, mode, serverNow: new Date(now).toISOString(), summary, groups: [] };
  if (!read || !checkedAt || !health.generatedAt) return result;
  if (health.state !== "ok" || now - Date.parse(checkedAt) > STALE_AFTER_MS || now - Date.parse(health.generatedAt) > STALE_AFTER_MS) {
    summary.status = "stale"; summary.reason = "Няма свежи данни за хранилището."; return result;
  }
  if (root === "omnigraph" && read.graphStats !== undefined) {
    const stats = read.graphStats;
    if (!stats || now - Date.parse(stats.checkedAt) > GRAPH_STALE) {
      result.graphStats = null;
      const listed = nodeId === root && read.listedGraphs !== undefined ? `Открити графове: ${read.listedGraphs}. ` : "";
      summary.reason = listed + (read.graphIssue ? GRAPH_REASON[read.graphIssue] : "Няма актуална статистика от OmniGraph през Archestra.");
      return result;
    }
    const graphs = nodeId === root ? stats.graphs : stats.graphs.filter((g) => `omnigraph/graph/${g.id}` === nodeId);
    if (graphs.length) {
      result.graphStats = { ...stats, graphs };
      summary.checkedAt = stats.checkedAt;
      summary.source = "OmniGraph · Archestra";
      const good = graphs.filter((g) => g.counts);
      summary.status = !good.length ? "unreadable" : good.length !== graphs.length || good.some((g) => g.id !== "brain" && !g.writes) ? "partial" : "ok";
      summary.count = nodeId === root ? good.length || null : graphs[0]?.counts?.nodes ?? null;
      if (nodeId !== root) summary.unit = "възли";
      summary.reason = summary.status === "ok" ? null : read.graphIssue && nodeId === root
        ? GRAPH_REASON[read.graphIssue] : "Не всички графове и дневници се четат през Archestra.";
      return result;
    }
  }
  let groups = read.groups;
  let selectedItem = false;
  if (nodeId !== root) {
    const own = groups.find(g => g.nodeId === nodeId);
    const item = groups.flatMap(g => g.items).find(i => i.nodeId === nodeId);
    if (own) groups = [own];
    else if (item) {
      selectedItem = true;
      groups = [{ name: item.name, count: 1, items: [item] }];
      summary.unit = root === "baalda" ? "бележки" : root === "corpus" ? "редове" : "възли";
      summary.count = item.count ?? null;
    } else { summary.reason = WHY[read.gap ?? "unavailable"]; return result; }
  }
  result.groups = groups.map(({ gap, ...group }) => ({ ...group, status: status(gap, usable(group)), reason: gap ? WHY[gap] : null,
    categories: root === "baalda" ? group.items.map(i => ({ name: i.name, count: i.count! }))
      : [...Map.groupBy(group.items.filter(i => i.category), i => i.category!)].map(([name, members]) => ({ name, count: members.length })),
  }));
  // A table list is useful but is not evidence of how many logical collections exist.
  const primary = root === "corpus" && nodeId === root ? groups.slice(0, 1) : groups;
  // An unadvertised optional list must not mask a real gap in the required read (e.g. a partial table list).
  const groupGap = groups.find(g => g.gap && g.gap !== "not-exposed")?.gap;
  const gap = nodeId !== root ? groupGap : groups.some(usable) ? read.gap ?? groupGap : groupGap ?? read.gap;
  const absent = nodeId === root && catalogueAbsent(root, primary[0]);
  if (!selectedItem && !(nodeId === root && read.gap)) summary.count = primary.length ? sum(primary.map(g => g.count)) : 0;
  summary.status = status(gap, groups.some(usable));
  if (nodeId === root && (root === "brain" || root === "corpus") && summary.status === "ok") {
    summary.catalogueCoverage = absent ? "not-exposed" : "readable";
  }
  summary.reason = gap ? WHY[gap] : primary[0]?.gap === "not-exposed" ? WHY["not-exposed"] : summary.count === null ? "Източникът не подава брой." : null;
  const items = primary.flatMap(g => g.items);
  if (!gap && items.length) {
    summary.sizeBytes = sum(items.map(i => i.sizeBytes));
    summary.capacityBytes = sum(items.map(i => i.capacityBytes));
    if (items.every(i => i.updatedAt)) summary.updatedAt = new Date(Math.max(...items.map(i => Date.parse(i.updatedAt!)))).toISOString();
  }
  if (root === "vault" && summary.count !== null && summary.count > items.length) {
    summary.status = "partial";
    summary.reason = `Записи с разрешени име и категория: ${items.length} от ${summary.count}. Останалите не са достъпни за показване.`;
  }
  if (summary.count === null) summary.missing.count = summary.reason ?? "Източникът не подава брой.";
  if (summary.sizeBytes === null) summary.missing.sizeBytes = "Няма измерен размер за целия списък.";
  if (summary.capacityBytes === null) summary.missing.capacityBytes = "Източникът не дава пълен капацитет.";
  if (summary.updatedAt === null) summary.missing.updatedAt = "Няма потвърдена последна промяна.";
  return result;
}
