"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";

/** Filter the full source before paging. Changing the query remounts only this list, never its search input. */
export function PagedList<T>({ items, label, render, size = 25, className = "mt-2 divide-y divide-edge" }: {
  items: T[]; label: string; render: (item: T, index: number) => ReactNode; size?: number; className?: string;
}) {
  const [requested, setRequested] = useState(0);
  const ref = useRef<HTMLUListElement>(null);
  const last = Math.max(0, Math.ceil(items.length / size) - 1);
  const page = Math.min(requested, last);
  const start = page * size;
  const change = (next: number) => {
    setRequested(next);
    requestAnimationFrame(() => {
      ref.current?.focus({ preventScroll: true });
      ref.current?.scrollIntoView({ block: "start" });
    });
  };
  const button = "grid size-12 shrink-0 place-items-center rounded-xl border border-edge bg-white disabled:opacity-50";
  return <>
    <ul ref={ref} tabIndex={last ? -1 : undefined} aria-label={label} className={`scroll-mt-24 ${className}`}>
      {items.slice(start, start + size).map((item, i) => render(item, start + i))}
    </ul>
    {last > 0 && <div role="group" aria-label={`Страници: ${label}`} className="flex items-center justify-between gap-2 py-2">
      <button type="button" className={button} aria-label="Предишна страница" disabled={!page} onClick={() => change(page - 1)}><ChevronLeft aria-hidden="true" /></button>
      <span className="tabular-nums" aria-live="polite">{start + 1}–{Math.min(start + size, items.length)} от {items.length}</span>
      <button type="button" className={button} aria-label="Следваща страница" disabled={page === last} onClick={() => change(page + 1)}><ChevronRight aria-hidden="true" /></button>
    </div>}
  </>;
}
