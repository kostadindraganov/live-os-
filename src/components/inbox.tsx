"use client";

import Link from "next/link";
import { useState } from "react";
import { isWaiting } from "@/lib/approvals";
import { Request, useDesk, useDoubt } from "./approvals";
import { useLive } from "./live-store";

/** Keep unreadable Notify notices visible. A known decision has exactly one actionable card. */
export function useApprovalNotices() {
  const { view } = useDesk();
  const now = useLive((s) => s.now);
  const active = view.items.filter((i) => isWaiting(i, now));
  const known = new Set(active.filter((i) => i.id.startsWith("notify-")).map((i) => `notify/${i.id.slice(7)}`));
  return { known, waiting: active.length > 0 };
}
export function Inbox({ id, inline = false }: { id?: string; inline?: boolean }) {
  const { view } = useDesk();
  const now = useLive((s) => s.now);
  const doubt = useDoubt();
  const [later, setLater] = useState<string[]>([]);
  const active = view.items.filter((i) => (!id || id === i.id) && isWaiting(i, now));
  if (inline && !active.length) return null;
  const visible = active.filter((i) => !later.includes(i.id));
  return <section data-inbox aria-label="Чакащи одобрения" className="my-4 divide-y divide-edge">
    {doubt && <p role="status" className="py-3 text-soft">{doubt}</p>}
    {visible.map((item) => <div key={item.id} className="py-4">
      <Request item={item} titleId={`inbox-${item.id}`} onLater={() => setLater((ids) => [...ids, item.id])} />
    </div>)}
    {!active.length && !doubt && <p role="status">{view.source.state === "not_configured" ? "Одобренията не са свързани." : "Няма чакаща заявка тук."}</p>}
    {active.length > visible.length && <button type="button" onClick={() => setLater([])} className="min-h-12 underline">Покажи отложените</button>}
    {!inline && <Link className="inline-flex min-h-12 items-center font-semibold underline" href="/approvals">Всички одобрения</Link>}
  </section>;
}
