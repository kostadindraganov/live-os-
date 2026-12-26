"use client";

import { ChevronDown, ChevronRight, Clock, Database, FolderSearch, HardDrive, History, type LucideIcon, TriangleAlert } from "lucide-react";
import { type ReactNode, useState } from "react";
import { sizeText } from "@/lib/backups";
import { ageText } from "@/lib/state";
import { STORAGE_ROOTS, type StorageItem, type StorageView } from "@/lib/storage";
import { useLive, usePolling, useTree } from "./live-store";
import { Num } from "./num";

const PARTS = /^(?:baalda\/(?:vault|folder|root)|register\/base|corpus\/table|omnigraph\/graph|proxmox\/host|coolify\/app)\/[^/]+$/;
/** The parts that hold something and have a detail of their own. The server decides again. */
export const isStorage = (id: string) => STORAGE_ROOTS.some((root) => root === id) || PARTS.test(id);

type Group = StorageView["groups"][number];
const UNITS = { rows: "редове", nodes: "възли", facts: "факти", documents: "документи", notes: "бележки" };
const count = new Intl.NumberFormat("bg-BG");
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

function Inside({ group, now, open, told, onSelect }: { group: Group; now: number; open: boolean; told: string | null; onSelect: (id: string) => void }) {
  const [all, setAll] = useState(false);
  const known = useTree().byId.get(open ? "" : group.nodeId ?? "");
  const total = group.count === null ? null : count.format(group.count);
  // For folders the categories are the items themselves.
  const categories = group.categories.length > 1 && group.categories.some((c) => !group.items.some((i) => i.name === c.name)) ? group.categories : [];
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
        {categories.length > 0 && <ul aria-label="Категории" className="flex flex-wrap gap-2 pb-3">
          {categories.map((c) => <li key={c.name} className="rounded-full bg-hollow px-3 py-1 wrap-anywhere">{c.name} <span className="num font-semibold">{count.format(c.count)}</span></li>)}
        </ul>}
        <ul className="divide-y divide-edge">{(all ? group.items : group.items.slice(0, FIRST)).map((item, i) => <Item key={`${i} ${item.name}`} item={item} now={now} onSelect={onSelect} />)}</ul>
        {!all && group.items.length > FIRST && <button type="button" onClick={() => setAll(true)} className="btn btn-plain mt-2 mb-3 w-full !text-base">Покажи още {group.items.length - FIRST}</button>}
        {known && <button type="button" onClick={() => onSelect(known.id)} className="btn btn-plain mt-2 mb-3 w-full !text-base">Отвори {known.label}</button>}
      </details>
    </li>
  );
}

/**
 * A place that holds something: first how much and how it works, then what is inside, one press deeper. Never contents or secrets.
 * `rest` is the plain list from the map. It stays when the details do not name the same parts, so nothing disappears.
 */
export function StorageDetails({ id, rest, onSelect }: { id: string; rest: ReactNode; onSelect: (id: string) => void }) {
  const now = useLive((s) => s.now);
  const [view, setView] = useState<StorageView | null>();
  usePolling<StorageView>(`/api/storage?nodeId=${encodeURIComponent(id)}`, setView, true);
  if (!view) return <><p role="status" className="mt-6 text-soft">{view === null ? "Подробностите за хранилището не се заредиха. Опитваме пак сами." : "Чета какво има вътре…"}</p>{rest}</>;

  const { summary: s, mode } = view;
  // A folder or a table without parts of its own is told by the summary alone.
  const groups = view.groups.filter((g) => !(g.items.length === 1 && g.items[0]!.nodeId === id));
  const unread = s.status === "unreadable" || s.status === "stale";
  const main: [string, string | null | undefined, LucideIcon][] = [
    [capital(s.unit), s.count === null ? "Не се чете" : count.format(s.count), Database],
    ["Заето място", s.sizeBytes === null ? null : s.capacityBytes ? `${sizeText(s.sizeBytes)} от ${sizeText(s.capacityBytes)}` : sizeText(s.sizeBytes), HardDrive],
    ["Последна промяна", s.updatedAt && ageText(s.updatedAt, now), History],
    ["Източник", s.source, FolderSearch],
    ["Проверено", s.checkedAt ? ageText(s.checkedAt, now) : "Никога", Clock],
  ];
  const missing = unread ? [] : ([["Размер", s.missing.sizeBytes], ["Последна промяна", s.missing.updatedAt]] as const).filter(([, why]) => why);
  return (
    <section aria-labelledby="storage-title" data-storage={s.status} className="mt-6">
      <h3 id="storage-title" className="text-xl font-bold">Какво пази</h3>
      <p className="mt-1 text-lg">{s.about}</p>
      {mode === "mock" && <p className="mt-2 font-semibold">Примерни данни, не живо измерване.</p>}
      {s.reason && <p className="mt-3 flex gap-3 rounded-xl bg-hollow px-4 py-3"><TriangleAlert aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-soft" /><span>{s.reason}</span></p>}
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
        <summary className="flex min-h-12 list-none items-center gap-2 text-soft [&::-webkit-details-marker]:hidden">Какво не се чете <span className="num">{missing.length}</span>
          <ChevronDown aria-hidden="true" className="size-5 transition-transform group-open:rotate-180" /></summary>
        <ul className="space-y-1 pb-2">{missing.map(([name, why]) => <li key={name}><strong>{name}:</strong> {why}</li>)}</ul>
      </details>}
      {groups.length > 0 ? <>
        <h3 className="mt-6 text-xl font-bold">Какво има вътре</h3>
        <ul className="mt-2 divide-y divide-edge border-y border-edge">
          {groups.map((g) => <Inside key={`${g.nodeId} ${g.name}`} group={g} now={now} open={g.nodeId === id} told={s.reason} onSelect={onSelect} />)}
        </ul>
      </> : rest}
    </section>
  );
}
