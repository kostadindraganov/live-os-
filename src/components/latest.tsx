"use client";

import Link from "next/link";
import { useState } from "react";
import type { LatestView } from "@/lib/contract";
import { ageText, sourceProblem } from "@/lib/state";
import { LEVEL } from "./channel-feed";
import { useLive, usePolling } from "./live-store";
import { Num } from "./num";

const NAMES = [["alerts", "Аларми"], ["reports", "Доклади"], ["learning", "Учене"]] as const;

/** The newest message of the three channels he reads. One line each, the rest is a tap away. */
export function Latest({ initial }: { initial: LatestView }) {
  const [view, setView] = useState(initial);
  const [failed, setFailed] = useState(false);
  const now = useLive((s) => s.now);
  usePolling<LatestView>("/api/latest", (next) => {
    if (next) setView(next);
    setFailed(next === null);
  });
  const { source } = view;
  const trouble = failed ? "Няма връзка с Live OS." : sourceProblem(source, now)
    ?? (source.rejected > 0 ? `Има съобщения, които не се четат: ${source.rejected}.` : null);
  const nothing = source.state === "not_configured" ? "Не е свързано" : trouble ? "Неизвестно" : "Няма съобщения";
  return (
    <section aria-labelledby="latest-title" className="mt-8">
      <h2 id="latest-title" className="text-2xl font-bold">Последни съобщения</h2>
      {trouble && <p role="status" className="mt-2 text-lg">{trouble}</p>}
      <ul className="mt-2 divide-y divide-edge">
        {NAMES.map(([channel, name]) => {
          const item = view.latest[channel];
          const { Icon, tone, label } = LEVEL[item?.level ?? "info"];
          return (
            <li key={channel}>
              <Link href={`/channels/${channel}`} data-latest={channel} className="-mx-4 flex min-h-16 items-start gap-4 rounded-lg px-4 py-2 hover:bg-white">
                <Icon aria-hidden="true" className={`mt-1 size-5 shrink-0 ${item ? tone : "text-soft"}`} strokeWidth={2.2} />
                <span className="min-w-0 flex-1">
                  <span className="flex justify-between gap-4">
                    <span className="font-semibold">{name}</span>
                    {item && <span className="text-soft"><Num>{ageText(item.occurredAt, now)}</Num></span>}
                  </span>
                  <span className="line-clamp-2 text-soft break-words">{item ? <><span className="sr-only">{label}: </span>{item.title}</> : nothing}</span>
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
