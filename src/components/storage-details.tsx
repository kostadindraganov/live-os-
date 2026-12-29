"use client";

import { PagedList } from "./paged-list";
import { ChevronDown, ChevronRight, Clock, Database, FolderSearch, HardDrive, History, type LucideIcon, TriangleAlert } from "lucide-react";
import { type ReactNode, useState } from "react";
import { sizeText } from "@/lib/backups";
import { bgNumber as count } from "@/lib/numbers";
import { ageText, isStale } from "@/lib/state";
import { STORAGE_STATUS_LABEL, type StorageItem, type StorageView } from "@/lib/storage";
import { type Shelf, counted, shelves } from "@/lib/store-tree";
import { useLive, usePolling, useTree } from "./live-store";
import { Num } from "./num";
import { OmniGraphDetails } from "./omnigraph";

type Group = StorageView["groups"][number];
const UNITS = { rows: "редове", nodes: "възли", facts: "факти", documents: "документи", notes: "бележки" };
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const FIRST = 12;

/** Only what was measured. What is missing here is told once, above. */
const facts = (item: StorageItem, now: number) => [
  item.category, item.count !== undefined && `${item.countUnit ? UNITS[item.countUnit] : "брой"}: ${count.format(item.count)}`,
  item.sizeBytes !== undefined && (item.capacityBytes ? `${sizeText(item.sizeBytes)} от ${sizeText(item.capacityBytes)}` : sizeText(item.sizeBytes)),
  item.updatedAt && `променено ${ageText(item.updatedAt, now)}`, item.availability === "offline" && "недостъпно", item.availability === "unknown" && "неизвестно състояние",
].filter(Boolean).join(" · ");

function Item({ item, now, onSelect }: { item: StorageItem; now: number; onSelect: (id: string) => void }) {
  const known = useTree().byId.has(item.nodeId ?? "");
  const body = <>
    <span className="min-w-0 flex-1">
      <span className="block font-semibold wrap-anywhere">{item.name}</span>
      <span className="block text-soft empty:hidden">{facts(item, now)}</span>
    </span>
    {known && <ChevronRight aria-hidden="true" className="size-5 shrink-0 text-soft" />}
  </>;
  return <li>{known
    ? <button type="button" onClick={() => onSelect(item.nodeId!)} className="-mx-4 flex min-h-12 w-[calc(100%+2rem)] items-center gap-4 rounded-xl px-4 py-2 text-left hover:bg-hollow">{body}</button>
    : <div className="flex min-h-12 items-center py-2">{body}</div>}</li>;
}

/** Categories first. What is in one of them opens under it, and one with nothing below opens its own detail. */
function Shelves({ list, onSelect }: { list: Shelf[]; onSelect: (id: string) => void }) {
  const tree = useTree();
  const labels = Map.groupBy([...tree.byId.values()].filter((n) => n.kind === "store" && n.id.startsWith("baalda/")), (n) => n.label);
  return <ul className="divide-y divide-edge">{list.map(({ node, own, total, inside }) => {
    const empty = total === 0;
    const parent = node.parentId && (node.label === "В корена" || (labels.get(node.label)?.length ?? 0) > 1)
      ? tree.byId.get(node.parentId)?.label : undefined;
    const row = <>
      <span className={`min-w-0 flex-1 wrap-anywhere ${empty ? "text-soft" : "font-semibold"}`}>{node.label}
        {parent && <span className="block font-normal text-soft">в {parent}</span>}</span>
      <span className={`shrink-0 rounded-full px-3 py-0.5 ${empty ? "text-soft" : "bg-hollow font-semibold"}`}>
        {total === null ? "не се чете" : <><span className="num">{count.format(total)}</span><span className="sr-only"> {total === 1 ? "бележка" : "бележки"}</span></>}
      </span>
    </>;
    return <li key={node.id} data-shelf={node.label}>{inside.length > 0
      ? <details className="group/shelf">
        <summary className="flex min-h-12 list-none items-center gap-3 py-2 [&::-webkit-details-marker]:hidden">{row}
          <ChevronDown aria-hidden="true" className="size-5 shrink-0 text-soft transition-transform group-open/shelf:rotate-180" /></summary>
        <div className="mb-3 border-l-2 border-edge pl-4">
          {!!own && <p className="flex min-h-12 items-center gap-3 py-2 text-soft"><span className="flex-1">Пряко тук</span><span className="num px-3">{count.format(own)}</span><span className="size-5" /></p>}
          <Shelves list={inside} onSelect={onSelect} />
        </div>
      </details>
      : <button type="button" onClick={() => onSelect(node.id)} className="-mx-2 flex min-h-12 w-[calc(100%+1rem)] items-center gap-3 rounded-xl px-2 py-2 text-left hover:bg-hollow">{row}
        <ChevronRight aria-hidden="true" className="size-5 shrink-0 text-soft" /></button>}</li>;
  })}</ul>;
}

function Inside({ group, now, open, own, told, onSelect }: { group: Group; now: number; open: boolean; own: boolean; told: string | null; onSelect: (id: string) => void }) {
  const [query, setQuery] = useState("");
  const tree = useTree();
  const target = tree.byId.get(own ? "" : group.nodeId ?? "");
  // Machines and services already have their own navigation below the storage section.
  const known = target?.kind === "host" || target?.kind === "service" ? undefined : target;
  const q = query.trim().toLocaleLowerCase("bg");
  const filtered = q ? group.items.filter((i) => [i.name, i.category].join(" ").toLocaleLowerCase("bg").includes(q)) : group.items;
  const shelf = group.nodeId ? shelves(tree, group.nodeId, now) : [];
  const nested = counted(shelf);
  const total = group.count === null ? null : count.format(group.count);
  // For folders the categories are the items themselves.
  const categories = !group.nodeId?.startsWith("baalda/") && group.categories.length > 1 && group.categories.some((c) => !group.items.some((i) => i.name === c.name)) ? group.categories : [];
  const head = <>
    <h4 className="min-w-0 flex-1 text-lg font-bold wrap-anywhere">{group.name}</h4>
    <span className="shrink-0 text-soft">{total === null ? "Брой: не се чете" : <Num>{total}</Num>}</span>
  </>;
  const reason = group.reason && group.reason !== told && <p className="pb-3 text-soft">{group.reason}</p>;
  if (!group.items.length && !known) return <li data-store={group.name}><div className="flex min-h-14 items-center gap-4">{head}</div>{reason}</li>;
  return (
    <li>
      <details data-store={group.name} className="group" open={open}>
        <summary className="flex min-h-14 list-none items-center gap-4 [&::-webkit-details-marker]:hidden">
          {head}<ChevronDown aria-hidden="true" className="size-5 shrink-0 text-soft transition-transform group-open:rotate-180" />
        </summary>
        {reason}
        {!nested && categories.length > 0 && <ul aria-label="Категории" className="flex flex-wrap gap-2 pb-3">
          {categories.map((c) => <li key={c.name} className="rounded-full bg-hollow px-3 py-1 wrap-anywhere">{c.name} <span className="num font-semibold">{count.format(c.count)}</span></li>)}
        </ul>}
        {!nested && (group.items.length > FIRST || query) && <>
          <input type="search" aria-label={`Търси в ${group.name}`} placeholder="Име или категория" value={query}
            onChange={(e) => setQuery(e.target.value)} className="mb-2 min-h-12 w-full rounded-xl border border-edge px-3 text-base" />
          {q && <p className="text-soft" role="status">{filtered.length ? `Намерени: ${filtered.length}` : "Няма съвпадения."}</p>}
        </>}
        {nested ? <Shelves list={shelf} onSelect={onSelect} /> :
          <PagedList key={q} items={filtered} label={group.name} size={FIRST} className="divide-y divide-edge"
            render={(item, i) => <Item key={`${i} ${item.name}`} item={item} now={now} onSelect={onSelect} />} />}
        {known && <button type="button" onClick={() => onSelect(known.id)} className="btn btn-plain mt-2 mb-3 w-full !text-base">Отвори {known.label}</button>}
      </details>
    </li>
  );
}

/** The service label and its catalogue use the same read, including retries after a failed request. */
export function useStorageView(id: string | null) {
  const [view, setView] = useState<StorageView | null>();
  const graph = id === "omnigraph" || id?.startsWith("omnigraph/graph/");
  usePolling<StorageView>(id ? `/api/storage?nodeId=${encodeURIComponent(id)}` : null, setView, true, graph ? 30_000 : undefined);
  return view;
}

/**
 * A place that holds something: first how much and how it works, then what is inside, one press deeper. Never contents or secrets.
 * `rest` is the plain list from the map. It stays when the details do not name the same parts, so nothing disappears.
 */
export function StorageDetails({ id, view, rest, onSelect }: {
  id: string; view: StorageView | null | undefined; rest: ReactNode; onSelect: (id: string) => void;
}) {
  const now = useLive((s) => s.now);
  const graph = id === "omnigraph" || id.startsWith("omnigraph/graph/");
  const tree = useTree();
  const online = useLive((s) => s.online && s.status.source.state === "ok");
  const omni = tree.byId.get("omnigraph");
  // A missing independent VM/answer check is not a failed read. A stale, blocked or stopped source still wins.
  const offline = !online || !omni?.observedAt || isStale(omni.observedAt, now) || omni.state !== "ok" || omni.power === "stopped";
  if (graph && view !== undefined &&
      (offline || !view || view.graphStats !== undefined || view.summary.status === "stale" || view.summary.status === "unreadable")) {
    return <OmniGraphDetails view={view} now={now} offline={offline} />;
  }
  const shelf = shelves(tree, id, now);
  const plain = counted(shelf) ? <div data-shelves className="mt-6"><h3 className="text-xl font-bold">Какво има вътре</h3><div className="mt-2 border-y border-edge"><Shelves list={shelf} onSelect={onSelect} /></div></div> : rest;
  const inventory = id === "brain" ? "Списък с банки" : id === "register" || id.startsWith("register/base/") ? "Списък с таблици" : null;
  if (!view) return <><p role="status" className="mt-6 text-soft">{view === null
    ? <>{inventory && <strong>{inventory}: не се чете. </strong>}Подробностите за хранилището не се заредиха. Опитваме пак сами.</>
    : "Чета какво има вътре…"}</p>{plain}</>;

  const { summary: s, mode } = view;
  if (!graph && (!online || (s.checkedAt && isStale(s.checkedAt, now) && s.status !== "stale"))) {
    return <section data-storage="stale" className="mt-6" role="status"><h3 className="text-xl font-bold">Какво пази</h3>
      <p>Няма свежи данни за каталога. Проверката на услугата е отделна.</p></section>;
  }
  // A folder or a table without parts of its own is told by the summary alone.
  const groups = view.groups.filter((g, i, list) => !(g.items.length === 1 && g.items[0]!.nodeId === id)
    && (!g.nodeId || list.findIndex((other) => other.nodeId === g.nodeId) === i));
  const unread = s.status === "unreadable" || s.status === "stale";
  const notExposed = s.catalogueCoverage === "not-exposed";
  const main: [string, string | null | undefined, LucideIcon][] = [
    [capital(s.unit), s.count === null ? notExposed ? "Не е предоставен брой" : "Не се чете" : count.format(s.count), Database],
    ["Заето място", s.sizeBytes === null ? null : s.capacityBytes ? `${sizeText(s.sizeBytes)} от ${sizeText(s.capacityBytes)}` : sizeText(s.sizeBytes), HardDrive],
    ["Последна промяна", s.updatedAt && ageText(s.updatedAt, now), History],
    ["Източник", s.source, FolderSearch],
    ["Проверено", s.checkedAt ? ageText(s.checkedAt, now) : "Никога", Clock],
  ];
  const missing = unread ? [] : ([["Размер", s.missing.sizeBytes], ["Последна промяна", s.missing.updatedAt]] as const).filter(([, why]) => why);
  return (
    <section aria-labelledby="storage-title" data-storage={s.status} className="mt-6">
      <h3 id="storage-title" className="text-xl font-bold">Какво пази</h3>
      <p className={s.status === "unreadable" ? "mt-1 font-semibold text-blocked-deep" : "mt-1 text-soft"}>Каталог: {notExposed ? "не се предлага през тази връзка" : STORAGE_STATUS_LABEL[s.status]}</p>
      <p className="mt-1 text-lg">{s.about}</p>
      {mode === "mock" && <p className="mt-2 font-semibold">Примерни данни, не живо измерване.</p>}
      {id !== "brain" && (unread || s.status === "partial") && <p className="mt-1 text-soft">{inventory
        ? "Връзката с услугата не потвърждава достъп до целия списък." : "Услугата и достъпът до данните се проверяват отделно."}</p>}
      {!notExposed && s.reason && s.reason !== s.about && <p className="mt-3 flex gap-3 rounded-xl bg-hollow px-4 py-3"><TriangleAlert aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-soft" /><span>{s.reason}</span></p>}
      <dl className="mt-4 grid grid-cols-[minmax(0,1fr)_fit-content(60%)] gap-x-4 gap-y-3 text-lg">
        {main.map(([name, value, Icon]) => value && <div key={name} className="contents">
          <dt className="flex items-center gap-3 text-soft"><Icon aria-hidden="true" className="size-5 shrink-0 text-[color-mix(in_oklab,var(--glaze)_62%,#121a2c)]" />{name}</dt>
          <dd className="text-right font-semibold wrap-anywhere"><Num>{value}</Num></dd>
          {name === "Заето място" && !!s.capacityBytes && <dd aria-hidden="true" className="col-span-2 h-2 overflow-hidden rounded-full bg-hollow shadow-[inset_0_0_0_1px_var(--color-edge)]">
            <span className="block h-full rounded-full bg-[var(--glaze)]" style={{ width: `${Math.min(1, s.sizeBytes! / s.capacityBytes) * 100}%` }} />
          </dd>}
        </div>)}
      </dl>
      {missing.length > 0 && <details className="group mt-2">
        <summary className="flex min-h-12 list-none items-center gap-2 text-soft [&::-webkit-details-marker]:hidden">Непрочетени полета: <span className="num">{missing.length}</span>
          <ChevronDown aria-hidden="true" className="size-5 transition-transform group-open:rotate-180" /></summary>
        <ul className="space-y-1 pb-2">{missing.map(([name, why]) => <li key={name}><strong>{name}:</strong> {why}</li>)}</ul>
      </details>}
      {groups.length > 0 ? <>
        <h3 className="mt-6 text-xl font-bold">Какво има вътре</h3>
        <ul className="mt-2 divide-y divide-edge border-y border-edge">
          {groups.map((g, i) => <Inside key={g.nodeId ?? `${g.name} ${i}`} group={g} now={now} open={g.nodeId === id || (id === "baalda" && groups.length === 1)} own={g.nodeId === id} told={s.reason} onSelect={onSelect} />)}
        </ul>
      </> : plain}
    </section>
  );
}
