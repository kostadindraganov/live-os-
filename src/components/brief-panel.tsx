"use client";

import { ChevronRight, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef } from "react";
import type { Briefing } from "@/lib/briefing";

const clock = new Intl.DateTimeFormat("bg-BG", { timeZone: "Europe/Sofia", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

export function BriefPanel({ report, offline, close, select }: {
  report: Briefing; offline: boolean; close: () => void; select: (id: string) => void;
}) {
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    title.current?.focus({ preventScroll: true });
    if (matchMedia("(max-width: 63.99rem)").matches) window.scrollTo(0, 0);
  }, []);
  return (
    <section aria-labelledby="brief-title" data-testid="briefing" className="reveal">
      <div className="flex items-start gap-2">
        <h2 id="brief-title" ref={title} tabIndex={-1} className="flex-1 text-2xl leading-tight font-bold outline-none">Докато ме нямаше</h2>
        <button type="button" onClick={close} aria-label="Затвори" className="-mt-2 -mr-2 grid size-12 shrink-0 place-items-center rounded-lg hover:bg-white"><X aria-hidden="true" className="size-6" /></button>
      </div>
      <p className="mt-2 text-soft tabular-nums">{report.since !== null && report.opened !== null
        ? `${clock.format(report.since)} – ${clock.format(report.opened)} · София` : "Още няма предишно влизане."}</p>
      {offline && <p role="status" className="mt-4 font-semibold">Няма връзка. Данните може да са стари.</p>}
      {!report.groups.length && !offline && <p className="mt-4 text-lg font-semibold">{report.lead}</p>}
      {report.groups.map((group) => (
        <section key={group.title} className="mt-6 border-t border-edge pt-4">
          <h3 className="text-lg font-bold">{group.title} <span className="num">{group.limited ? "≥" : ""}{group.rows.length}</span></h3>
          <ul className="divide-y divide-edge">
            {group.rows.slice(0, 6).map((row, i) => {
              const body = <span className="block min-w-0 py-2 wrap-anywhere">{row.label}<time className="block text-soft tabular-nums" dateTime={row.time}>{clock.format(Date.parse(row.time))}</time></span>;
              const cls = "flex min-h-12 w-full items-center justify-between gap-2 text-left font-medium hover:underline";
              return <li key={`${row.time}-${i}`}>{row.nodeId
                ? <button className={cls} type="button" onClick={() => select(row.nodeId!)}>{body}<ChevronRight aria-hidden="true" className="size-5 shrink-0" /></button> : body}</li>;
            })}
          </ul>
          {group.rows.length > 6 && <p className="text-soft">Показани са първите 6.</p>}
          {group.path && <Link href={group.path} className="inline-flex min-h-12 items-center font-semibold underline underline-offset-4">{group.path === "/approvals" ? "Към одобренията" : "Към диагностиката"}</Link>}
        </section>
      ))}
      {report.missing.length > 0 && <p className="mt-4 text-soft">{report.missing.join(" ")}</p>}
    </section>
  );
}
