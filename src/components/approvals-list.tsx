"use client";

import type { LinkState } from "@/lib/approval-buttons";
import { ApprovalLinks } from "./approval-links";
import { STATUS_TEXT, isWaiting } from "@/lib/approvals";
import { Request, useDesk, useDoubt } from "./approvals";
import { useLive } from "./live-store";
import { Num } from "./num";

const clock = new Intl.DateTimeFormat("bg-BG", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Sofia" });

export function ApprovalsList({ links }: { links: LinkState[] }) {
  const { view } = useDesk();
  const doubt = useDoubt();
  const now = useLive((s) => s.now);
  const { source, items } = view;
  const waiting = items.filter((i) => isWaiting(i, now));
  const past = items.filter((i) => !isWaiting(i, now));
  return (
    <div className="max-w-3xl">
      <h1 className="text-4xl font-extrabold tracking-tight sm:text-5xl">Одобрения</h1>
      <p className="mt-2 text-lg text-soft">Агент иска инструмент, който няма. Разрешението е за една задача. Без отговор до <span className="num">24</span> часа е отказ.</p>
      <ApprovalLinks initial={links} />
      {doubt && (
        <p role="status" className="mt-6 text-lg"><strong>{source.state === "ok" && source.rejected > 0
          ? "Има заявки, които не се четат."
          : `Неизвестно дали има ${waiting.length > 0 ? "и други" : "нови"} заявки.`}</strong> <Num>{doubt}</Num></p>
      )}
      {source.state === "not_configured" ? <p className="mt-8 text-xl">Одобренията още не са свързани.</p>
        : waiting.length === 0 ? !doubt && <p className="mt-8 text-xl">Няма заявки, които чакат.</p>
        : (
          <ul className="mt-8 divide-y divide-edge border-y border-edge">
            {waiting.map((item) => <li key={item.id} className="py-8"><Request item={item} titleId={`request-${item.id}`} /></li>)}
          </ul>
        )}
      {past.length > 0 && (
        <details className="mt-8" data-past>
          <summary className="flex min-h-12 cursor-pointer items-center text-xl font-bold">Решени и изтекли&nbsp;<span className="num font-medium text-soft">{past.length}</span></summary>
          <ul className="divide-y divide-edge">
            {past.map((item) => (
              <li key={item.id} className="py-4 text-lg" data-request={item.id}>
                <p className="font-semibold break-words">{item.agent}: <span className="num break-all">{item.tool}</span></p>
                <p className="text-soft break-words"><Num>{`${STATUS_TEXT[item.status === "pending" ? "expired" : item.status]}, ${clock.format(new Date(item.decidedAt ?? item.expiresAt))}. Задача: ${item.task.title}`}</Num></p>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
