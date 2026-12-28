"use client";

import type { LinkState } from "@/lib/approval-buttons";
import { ApprovalLinks } from "./approval-links";
import { type ApprovalView, STATUS_TEXT, isWaiting } from "@/lib/approvals";
import { Request, useDesk, useDoubt } from "./approvals";
import { useLive } from "./live-store";
import { Num } from "./num";

const clock = new Intl.DateTimeFormat("bg-BG", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Sofia" });

// Presentation only. Never treat an expiry as a decision timestamp or mutate the shared request order.
function pastRow(item: ApprovalView) {
  const status = item.status === "pending" ? "expired" : item.status;
  const at = status === "expired" ? item.expiresAt : item.decidedAt;
  return { item, status, at, time: at ? Date.parse(at) : -Infinity };
}

export function ApprovalsList({ links }: { links: LinkState[] }) {
  const { view } = useDesk();
  const doubt = useDoubt();
  const now = useLive((s) => s.now);
  const { source, items } = view;
  const waiting = items.filter((i) => isWaiting(i, now)).sort((a, b) =>
    Date.parse(a.expiresAt) - Date.parse(b.expiresAt) || Date.parse(a.requestedAt) - Date.parse(b.requestedAt) || a.id.localeCompare(b.id));
  const past = items.filter((i) => !isWaiting(i, now)).map(pastRow).sort((a, b) =>
    b.time - a.time || Date.parse(b.item.requestedAt) - Date.parse(a.item.requestedAt) || a.item.id.localeCompare(b.item.id));
  const expired = past.filter(row => row.status === "expired").length;
  return (
    <div className="max-w-3xl">
      <h1 className="text-4xl font-extrabold tracking-tight sm:text-5xl">Одобрения</h1>
      <p className="mt-2 text-lg text-soft">Агент иска инструмент, който няма. Разрешението е за една задача. Без отговор до 24 часа заявката изтича без разрешение.</p>
      <ApprovalLinks initial={links} />
      {doubt && (
        <p role="status" className="mt-6 text-lg"><strong>{source.state === "ok" && source.rejected > 0
          ? "Има заявки, които не се четат."
          : `Неизвестно дали има ${waiting.length > 0 ? "и други" : "нови"} заявки.`}</strong> <Num>{doubt}</Num></p>
      )}
      {source.state === "not_configured" ? <p className="mt-8 text-xl">Одобренията още не са свързани.</p>
        : waiting.length === 0 ? !doubt && <p className="mt-8 text-xl">Няма заявки, които чакат.</p>
        : (
          <section className="mt-8" aria-labelledby="deadline-title">
            <h2 id="deadline-title" className="text-xl font-bold">Чакащи · първо по най-близък срок</h2>
            <ul className="mt-2 divide-y divide-edge border-y border-edge">
              {waiting.map((item) => <li key={item.id} className="py-8">
                <p className="mb-2 text-soft">Краен срок: <time dateTime={item.expiresAt}>{clock.format(Date.parse(item.expiresAt))}</time> · София</p>
                <Request item={item} titleId={`request-${item.id}`} />
              </li>)}
            </ul>
          </section>
        )}
      {past.length > 0 && (
        <details className="mt-8" data-past>
          <summary className="min-h-12 cursor-pointer py-2 text-xl font-bold tabular-nums">Решени: {past.length - expired} · Изтекли: {expired}</summary>
          <p className="text-soft">По време на решението или изтичането, от най-новото. Часовете са за София.</p>
          <ul className="divide-y divide-edge">
            {past.map(({ item, status, at }) => (
              <li key={item.id} className="py-4 text-lg" data-request={item.id} data-status={status}>
                <p className="font-semibold break-words">{item.agent}: <span className="num break-all">{item.tool}</span></p>
                <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="rounded-lg bg-hollow px-2 py-1 font-semibold">{STATUS_TEXT[status]}</span>
                  {at ? <time dateTime={at}>{clock.format(Date.parse(at))}</time> : "Липсва час на решението"}
                </p>
                <p className="mt-1 text-soft break-words">Задача: {item.task.title}</p>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
