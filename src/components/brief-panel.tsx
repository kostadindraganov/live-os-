"use client";

import { bgNumber } from "@/lib/numbers";
import { ChevronRight, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { isStale } from "@/lib/state";
import { useLive } from "./live-store";
import type { Briefing } from "@/lib/briefing";

const clock = new Intl.DateTimeFormat("bg-BG", { timeZone: "Europe/Sofia", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" });

export function BriefPanel({ report, offline, close, select }: {
  report: Briefing; offline: boolean; close: () => void; select: (id: string) => void;
}) {
  const now = useLive(s => s.now);
  const d = report.diagnosis;
  const title = useRef<HTMLHeadingElement>(null);
  const [limits, setLimits] = useState<Record<string, number>>({});
  useEffect(() => {
    title.current?.focus({ preventScroll: true });
    if (matchMedia("(max-width: 63.99rem)").matches) window.scrollTo(0, 0);
  }, []);
  return (
    <section aria-labelledby="brief-title" data-testid="briefing" className="reveal sheet p-4 sm:p-5">
      <div className="sticky top-0 z-10 flex items-start gap-2 bg-white py-2">
        <h2 id="brief-title" ref={title} tabIndex={-1} className="flex-1 text-2xl leading-tight font-bold outline-none">Докато ме нямаше</h2>
        <button type="button" onClick={close} aria-label="Затвори" className="-mt-2 -mr-2 grid size-12 shrink-0 place-items-center rounded-lg hover:bg-white"><X aria-hidden="true" className="size-6" /></button>
      </div>
      <p className="mt-2 text-soft tabular-nums">{report.since !== null && report.opened !== null
        ? `${clock.format(report.since)} – ${clock.format(report.opened)} · София` : "Още няма предишно влизане."}</p>
      <p className="mt-1 text-soft">Справка към {clock.format(report.at)}. Промените са за периода по-горе. Текущите проблеми и заявки може да са от по-рано.</p>
      {offline && <p role="status" className="mt-4 font-semibold">Няма потвърдено опресняване. Данните може да са стари.</p>}
      {report.missing.length > 0 && <p className="mt-4 rounded-lg bg-hollow p-3"><strong>Непълни данни.</strong> {report.missing.join(" ")}</p>}
      {d && <div className="mt-4 rounded-lg border border-edge p-3 tabular-nums" data-brief-diagnosis>
        <p className="font-semibold">{offline || isStale(d.at, now) ? "Последна справка" : "Диагностика"} · {clock.format(Date.parse(d.at))}</p>
        {d.limited && <p>Само за прочетените записи:</p>}
        <p>Проблеми: {d.critical} · Непотвърдени: {d.unconfirmed}</p>
        <p>Стари данни: {d.stale} · Спрени: {d.stopped}</p>
        <p>Изправни: {bgNumber.format(d.healthy)}</p>
        <Link className="inline-flex min-h-11 items-center font-semibold underline" href="/channels/diagnostics">Към диагностиката</Link>
      </div>}
      <details className="mt-2 text-soft"><summary className="cursor-pointer py-3 font-semibold">Последни данни по източник</summary>
        {Object.entries({ Промени: report.sources.changes, Одобрения: report.sources.approvals, Борд: report.sources.board }).map(([label, stamp]) =>
          <p key={label}>{label}: {stamp ? clock.format(Date.parse(stamp)) : "Няма данни"}</p>)}
      </details>
      {!report.groups.length && !offline && report.lead !== "Непълни данни" && <p className="mt-4 text-lg font-semibold">{report.lead}</p>}
      {report.groups.map((group) => (
        <section key={group.title} className="mt-6 border-t border-edge pt-4">
          <h3 className="text-lg font-bold">{group.title} <span className="num">{group.limited ? "≥" : ""}{bgNumber.format(group.rows.length)}</span></h3>
          <ul className="divide-y divide-edge">
            {group.rows.slice(0, limits[group.title] ?? 6).map((row, i) => {
              const body = <span className="block min-w-0 py-2 wrap-anywhere">{row.label}<time className="block text-soft tabular-nums" dateTime={row.time}>{clock.format(Date.parse(row.time))}</time></span>;
              const cls = "flex min-h-12 w-full items-center justify-between gap-2 text-left font-medium hover:underline";
              return <li key={`${row.time}-${i}`}>{row.nodeId
                ? <button className={cls} type="button" onClick={() => select(row.nodeId!)}>{body}<ChevronRight aria-hidden="true" className="size-5 shrink-0" /></button> : body}</li>;
            })}
          </ul>
          {group.rows.length > (limits[group.title] ?? 6) && <button type="button" className="block min-h-12 font-semibold underline underline-offset-4"
            onClick={() => setLimits((v) => ({ ...v, [group.title]: (v[group.title] ?? 6) + 12 }))}>Покажи още от „{group.title}“</button>}
          {group.path && <Link href={group.path} className="inline-flex min-h-12 items-center font-semibold underline underline-offset-4">{group.path === "/approvals" ? "Към одобренията" : "Към диагностиката"}</Link>}
        </section>
      ))}
      {!d && !report.groups.length && report.missing.length > 0 && <Link href="/channels/diagnostics" className="inline-flex min-h-12 items-center font-semibold underline underline-offset-4">Провери източниците</Link>}
    </section>
  );
}
