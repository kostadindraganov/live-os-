"use client";

import { ChevronDown, CircleHelp, Database, OctagonX, ShieldCheck, TriangleAlert, type LucideIcon } from "lucide-react";
import { useState } from "react";
import { sizeText } from "@/lib/backups";
import { ageText } from "@/lib/state";
import { COUNT_UNIT_LABEL, STORAGE_STATUS_LABEL, type StorageItem, type StorageStatus, type StorageView } from "@/lib/storage";
import { REFRESH_EVENT, useLive, usePolling, useTree } from "./live-store";
import { Num } from "./num";
import { PROBLEM, Tile } from "./tile";

const SIGN: Record<StorageStatus, [LucideIcon, string]> = {
  ok: [ShieldCheck, "#1f8a5b"], partial: [TriangleAlert, "#b07d10"], unreadable: [OctagonX, PROBLEM], stale: [CircleHelp, "#6b7a94"],
};
const clock = new Intl.DateTimeFormat("bg-BG", { timeZone: "Europe/Sofia", day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" });
const number = new Intl.NumberFormat("bg-BG");
const PAGE = 20;

type Group = StorageView["groups"][number];

function ItemRow({ item, onSelect }: { item: StorageItem; onSelect: (id: string) => void }) {
  const now = useLive((s) => s.now);
  const tree = useTree();
  const openable = !!item.nodeId && tree.byId.has(item.nodeId);
  const facts = [
    item.category,
    item.count !== undefined ? `${number.format(item.count)}${item.countUnit ? ` ${COUNT_UNIT_LABEL[item.countUnit]}` : ""}` : undefined,
    item.sizeBytes !== undefined ? sizeText(item.sizeBytes) + (item.capacityBytes ? ` от ${sizeText(item.capacityBytes)}` : "") : undefined,
    item.updatedAt ? `обновено ${ageText(item.updatedAt, now)}` : undefined,
    item.availability === "offline" ? "не е на линия" : item.availability === "unknown" ? "състояние не се чете" : undefined,
  ].filter(Boolean).join(" · ");
  const body = (
    <>
      <span className="min-w-0 flex-1">
        <span className="block font-semibold break-words">{item.name}</span>
        {facts && <span className="block break-words text-soft"><Num>{facts}</Num></span>}
      </span>
      {openable && <ChevronDown aria-hidden="true" className="size-5 shrink-0 -rotate-90 text-soft" />}
    </>
  );
  return (
    <li>
      {openable
        ? <button type="button" onClick={() => onSelect(item.nodeId!)} className="flex min-h-12 w-full items-center gap-3 py-2 text-left">{body}</button>
        : <div className="flex min-h-12 items-center gap-3 py-2">{body}</div>}
    </li>
  );
}

function GroupBlock({ group, onSelect }: { group: Group; onSelect: (id: string) => void }) {
  const [shown, setShown] = useState(PAGE);
  const [Icon, color] = SIGN[group.status];
  const rest = group.items.length - shown;
  return (
    <details name="storage" data-storage-group={group.name} className="group">
      <summary className="flex min-h-16 list-none items-center gap-4 py-3 [&::-webkit-details-marker]:hidden">
        <Tile Icon={group.status === "ok" ? Database : Icon} color={color} className="size-10" />
        <span className="min-w-0 flex-1">
          <span className="block text-lg font-bold break-words">{group.name}</span>
          <span className="block text-soft">
            <Num>{group.count === null ? "Броят не се чете" : `${number.format(group.count)} вътре`}</Num>
            {group.status !== "ok" && ` · ${STORAGE_STATUS_LABEL[group.status].toLowerCase()}`}
          </span>
        </span>
        <ChevronDown aria-hidden="true" className="size-5 shrink-0 text-soft transition-transform group-open:rotate-180" />
      </summary>
      <div className="pb-4">
        {group.reason && <p className="mb-3 rounded-xl border-l-4 border-edge bg-hollow px-4 py-3">{group.reason}</p>}
        {group.categories.length > 0 && (
          <ul aria-label="Категории" className="mb-3 flex flex-wrap gap-2">
            {group.categories.map((c) => (
              <li key={c.name} className="rounded-full bg-hollow px-3 py-1.5 break-words shadow-[inset_0_0_0_1px_var(--color-edge)]">
                {c.name} <span className="num font-semibold">{number.format(c.count)}</span>
              </li>
            ))}
          </ul>
        )}
        {group.items.length > 0 ? (
          <>
            <ul className="divide-y divide-edge">
              {group.items.slice(0, shown).map((item, i) => <ItemRow key={`${item.name}-${i}`} item={item} onSelect={onSelect} />)}
            </ul>
            {rest > 0 && (
              <button type="button" onClick={() => setShown((n) => n + PAGE)} className="btn btn-plain mt-3 w-full">
                Покажи още {number.format(Math.min(rest, PAGE))} от {number.format(rest)}
              </button>
            )}
          </>
        ) : group.status === "ok" && <p className="text-soft">Празно. Няма нищо вътре.</p>}
      </div>
    </details>
  );
}

/**
 * One storage, summary first: how much there is and how it reads, then what is inside
 * behind a tap. Only names and counts arrive here; a missing number stays a reason,
 * never a zero.
 */
export function StoragePanel({ id, onSelect }: { id: string; onSelect: (id: string) => void }) {
  const now = useLive((s) => s.now);
  const [view, setView] = useState<StorageView | null | undefined>();
  usePolling<StorageView>(`/api/storage?nodeId=${encodeURIComponent(id)}`,
    (next) => { if (next?.nodeId === id) setView(next); else if (!next) setView((old) => old ?? null); }, true);

  if (view === undefined) {
    return (
      <section aria-labelledby="storage-title" data-storage="loading" className="mt-6 border-y border-edge py-4">
        <h3 id="storage-title" className="text-xl font-bold">Хранилище</h3>
        <p role="status" className="mt-1 text-lg text-soft">Проверявам какво има вътре…</p>
      </section>
    );
  }
  if (view === null) {
    return (
      <section aria-labelledby="storage-title" data-storage="failed" className="mt-6 border-y border-edge py-4">
        <h3 id="storage-title" className="text-xl font-bold">Хранилище</h3>
        <p role="status" className="mt-1 text-lg">Данните за хранилището не се заредиха. Нищо не е измислено на тяхно място.</p>
        <button type="button" onClick={() => window.dispatchEvent(new Event(REFRESH_EVENT))} className="btn btn-plain mt-3">
          Опитай пак
        </button>
      </section>
    );
  }

  const { summary, groups } = view;
  const [Icon, color] = SIGN[summary.status];
  const share = summary.sizeBytes !== null && summary.capacityBytes ? Math.min(1, summary.sizeBytes / summary.capacityBytes) : null;
  const facts: [string, string][] = [
    ["Брой", summary.count === null ? summary.missing.count ?? "Не се чете" : `${number.format(summary.count)} ${summary.unit}`],
    ["Размер", summary.sizeBytes === null ? summary.missing.sizeBytes ?? "Не се чете"
      : sizeText(summary.sizeBytes) + (summary.capacityBytes !== null ? ` от ${sizeText(summary.capacityBytes)} капацитет` : "")],
    ...(summary.capacityBytes !== null && summary.sizeBytes === null
      ? [["Капацитет", sizeText(summary.capacityBytes)] as [string, string]] : []),
    ["Последна активност", summary.updatedAt ? `${ageText(summary.updatedAt, now)} · ${clock.format(Date.parse(summary.updatedAt))}`
      : summary.missing.updatedAt ?? "Не се чете"],
    ["Източник", summary.source],
    ["Проверено", summary.checkedAt ? `${ageText(summary.checkedAt, now)} · ${clock.format(Date.parse(summary.checkedAt))}` : "Още не е проверено"],
  ];

  return (
    <section aria-labelledby="storage-title" data-storage={summary.status} className="mt-6 border-t border-edge pt-4">
      <div className="flex items-center gap-4">
        <Tile Icon={Icon} color={color} />
        <div className="min-w-0 flex-1">
          <h3 id="storage-title" className="text-xl font-bold">Хранилище</h3>
          <p className={summary.status === "unreadable" ? "font-semibold text-blocked-deep" : "text-soft"}>
            {STORAGE_STATUS_LABEL[summary.status]}
            {view.mode === "mock" && " · примерни данни, не живо измерване"}
          </p>
        </div>
      </div>
      <p className="mt-3 text-lg wrap-anywhere">{summary.about}</p>
      {summary.reason && (
        <p className={`mt-3 rounded-xl border-l-4 px-4 py-3 text-lg ${summary.status === "unreadable" ? "border-blocked bg-blocked-wash" : "border-edge bg-hollow"}`}>
          {summary.reason}
        </p>
      )}
      <dl className="mt-4 space-y-2 text-lg">
        {facts.map(([name, value]) => (
          <div key={name} className="flex items-baseline justify-between gap-4">
            <dt className="shrink-0 text-soft">{name}</dt>
            <dd className="min-w-0 text-right font-semibold wrap-anywhere"><Num>{value}</Num></dd>
          </div>
        ))}
      </dl>
      {share !== null && (
        <span aria-hidden="true" className="mt-3 block h-2 overflow-hidden rounded-full bg-hollow shadow-[inset_0_0_0_1px_var(--color-edge)]">
          <span className="block h-full rounded-full" style={{ width: `${share * 100}%`, background: color }} />
        </span>
      )}
      {groups.length > 0 ? (
        <>
          <h4 className="mt-6 text-lg font-bold">Какво има вътре</h4>
          <div className="divide-y divide-edge border-b border-edge">
            {groups.map((group) => <GroupBlock key={group.nodeId ?? group.name} group={group} onSelect={onSelect} />)}
          </div>
        </>
      ) : summary.status === "ok" && <p className="mt-4 text-lg text-soft">Празно. Няма нищо вътре.</p>}
    </section>
  );
}
