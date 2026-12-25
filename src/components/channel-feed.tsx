"use client";

import { Info, OctagonX, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import type { ChannelId, ChannelView } from "@/lib/contract";
import { ageText } from "@/lib/state";
import { leaveToLogin, useLive, usePolling, useTree } from "./live-store";
import { Num } from "./num";

const COPY: Record<ChannelId, { title: string; about: string; empty: string }> = {
  alerts: { title: "Аларми", about: "Спрени неща и рискове, които искат теб.", empty: "Няма аларми." },
  reports: { title: "Доклади", about: "Какво е свършено и проверено.", empty: "Още няма доклади." },
  learning: { title: "Учене", about: "Какво научи фабриката от работата си.", empty: "Още няма записани уроци." },
};
const LEVEL = {
  blocked: { Icon: OctagonX, tone: "text-blocked", label: "Спряно" },
  attention: { Icon: TriangleAlert, tone: "text-ink", label: "Внимание" },
  info: { Icon: Info, tone: "text-soft", label: "Съобщение" },
};
const clock = new Intl.DateTimeFormat("bg-BG", {
  day: "numeric", month: "long", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Sofia",
});

export function ChannelFeed({ initial }: { initial: ChannelView }) {
  const [view, setView] = useState(initial);
  const [failed, setFailed] = useState(false);
  const now = useLive((s) => s.now);
  const { byId } = useTree();
  const { channel, items, source } = view;
  const copy = COPY[channel];

  const [refresh] = useState(() => async () => {
    try {
      const response = await fetch(`/api/channels/${channel}`, { cache: "no-store", signal: AbortSignal.timeout(15_000) });
      if (response.status === 401) return leaveToLogin();
      if (!response.ok) throw new Error();
      setView((await response.json()) as ChannelView);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  });
  usePolling(refresh);

  const age = source.lastSuccessAt ? ` Последно обновено ${ageText(source.lastSuccessAt, now)}.` : "";
  const trouble = failed ? `Няма връзка с Live OS.${age}` : source.state === "failing" ? `Източникът не отговаря.${age}` : null;

  return (
    <div className="max-w-3xl">
      <h1 className="text-4xl font-extrabold tracking-tight sm:text-5xl">{copy.title}</h1>
      <p className="mt-2 text-lg text-soft">{copy.about}</p>
      {trouble && <p role="status" className="mt-5 rounded-lg bg-white px-4 py-3 text-lg font-semibold">{trouble}</p>}
      {source.state === "not_configured" ? (
        <p className="mt-8 text-xl">Каналът още не е свързан. Съобщенията ще се появят тук сами.</p>
      ) : items.length === 0 && !trouble ? (
        <p className="mt-8 text-xl">{copy.empty}</p>
      ) : (
        <ol className="mt-6 divide-y divide-edge border-y border-edge">
          {items.map((item) => {
            const { Icon, tone, label } = LEVEL[item.level];
            const node = item.nodeId ? byId.get(item.nodeId) : undefined;
            return (
              <li key={item.id} className="flex gap-4 py-6">
                <Icon aria-hidden="true" className={`mt-1 size-6 shrink-0 ${tone}`} strokeWidth={2.2} />
                <article className="min-w-0 flex-1">
                  <h2 className="text-xl leading-snug font-bold break-words"><span className="sr-only">{label}: </span>{item.title}</h2>
                  {item.body && <p className="mt-2 text-lg break-words whitespace-pre-line">{item.body}</p>}
                  <p className="mt-3 flex flex-wrap items-center gap-x-4 text-soft">
                    <span>{item.source}</span>
                    <time dateTime={item.occurredAt}><Num>{clock.format(new Date(item.occurredAt))}</Num></time>
                    {node && (
                      <Link href={`/?node=${encodeURIComponent(node.id)}`} className="inline-flex min-h-11 items-center font-semibold text-cobalt underline underline-offset-4">
                        Виж {node.label}
                      </Link>
                    )}
                  </p>
                </article>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
