"use client";

import { ChevronRight, History, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import type { Briefing } from "@/lib/briefing";
import { useLiveStore, usePolling } from "./live-store";

const clock = new Intl.DateTimeFormat("bg-BG", { timeZone: "Europe/Sofia", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

export function useBriefing(initial: Briefing | null) {
  const [report, setReport] = useState(initial);
  const [offline, setOffline] = useState(false);
  const store = useLiveStore();
  const receive = (next: Briefing | null) => {
    setOffline(!next);
    if (next) setReport((old) => old && old.at > next.at ? old : next);
  };
  usePolling<Briefing>(initial ? "/api/briefing" : null, receive);
  useEffect(() => {
    if (!initial) return;
    const controller = new AbortController();
    const enter = () => {
      if (document.hidden) return;
      const { csrfToken, now } = store.getState();
      if (initial.opened && now - initial.opened < 30 * 60_000) return;
      // A foreground visit, unlike a Next link prefetch or a background poll, may advance the server's window.
      void fetch("/api/briefing", { method: "POST", headers: { "x-liveos-csrf": csrfToken }, signal: controller.signal })
        .then(async (r) => r.ok ? await r.json() as Briefing : null)
        .then((value) => { if (!controller.signal.aborted) receive(value); })
        .catch(() => { if (!controller.signal.aborted) setOffline(true); });
    };
    enter();
    document.addEventListener("visibilitychange", enter);
    return () => { controller.abort(); document.removeEventListener("visibilitychange", enter); };
  }, [initial, store]);
  return { report, offline };
}

export function BriefButton({ report, offline, open, onOpen }: {
  report: Briefing; offline: boolean; open: boolean; onOpen: () => void;
}) {
  const lead = offline ? "Не се чете" : report.lead;
  return (
    <button type="button" id="brief-open" aria-expanded={open} onClick={onOpen}
      className={`relative z-10 mt-2 flex min-h-12 w-full min-w-0 items-center gap-2 rounded-xl border border-edge bg-white px-3 text-left hover:border-ink sm:gap-3 sm:px-4 ${open ? "max-lg:hidden" : ""}`}>
      <History aria-hidden="true" className="hidden size-5 shrink-0 text-soft sm:block" />
      <span className="shrink-0 font-bold">Докато ме нямаше</span>
      <span className="min-w-0 flex-1 truncate text-right font-medium text-soft tabular-nums">{lead}</span>
      <ChevronRight aria-hidden="true" className="size-5 shrink-0 text-soft" />
    </button>
  );
}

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
