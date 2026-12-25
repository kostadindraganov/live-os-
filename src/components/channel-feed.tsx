"use client";

import { LEVEL } from "./channel-level";
import Link from "next/link";
import { useState } from "react";
import type { ChannelId, ChannelView } from "@/lib/contract";
import { sourceProblem } from "@/lib/state";
import { Inbox, useApprovalNotices } from "./inbox";
import { Diagnosis } from "./diagnosis";
import { useLive, usePolling, useTree } from "./live-store";
import { Num } from "./num";
import { ProblemActions } from "./problem-actions";
import { SampleNotice } from "./sample-notice";
import { ScriptInventory } from "./script-inventory";

const COPY: Record<ChannelId, { title: string; about: string; empty: string }> = {
  alerts: { title: "Аларми", about: "Спрени неща и рискове, които искат теб.", empty: "Няма аларми." },
  reports: { title: "Доклади", about: "Какво е свършено и проверено.", empty: "Още няма доклади." },
  scripts: { title: "Скриптове", about: "Таймерите на машината ops-scripts и как мина всяко последно пускане.", empty: "Няма промени, откакто събирачът гледа." },
  diagnostics: { title: "Диагностика", about: "Какво не работи и виждаме ли всичко.", empty: "Няма промени, откакто събирачът гледа." },
  learning: { title: "Учене", about: "Какво научи фабриката от работата си.", empty: "Още няма записани уроци. Появяват се, когато Notify изпрати съобщение за канал „Учене“." },
};
const clock = new Intl.DateTimeFormat("bg-BG", {
  day: "numeric", month: "long", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Sofia",
});

export function ChannelFeed({ initial }: { initial: ChannelView }) {
  const [view, setView] = useState(initial);
  const [failed, setFailed] = useState(false);
  const now = useLive((s) => s.now);
  const { byId } = useTree();
  const { channel, source } = view;
  const { known, waiting } = useApprovalNotices();
  const items = channel === "alerts" ? view.items.filter((i) => !known.has(i.id)) : view.items;
  const copy = COPY[channel];
  /** Two channels show the state of things first, and the messages under it. */
  const board = channel === "scripts" || channel === "diagnostics";
  const Heading = board ? "h3" : "h2";

  usePolling<ChannelView>(`/api/channels/${channel}`, (next) => {
    if (next) setView(next);
    setFailed(next === null);
  });

  const problem = sourceProblem(source, now);
  const trouble = failed ? "Няма връзка с Live OS. Съобщенията може да са стари." : problem;
  // "No alarms" is a claim. Make it only when the whole list is fresh and readable.
  const complete = !trouble && source.rejected === 0;

  return (
    <div className="max-w-3xl">
      {view.mode === "mock" && <SampleNotice className="mb-6 rounded-lg" />}
      <h1 className="text-4xl font-extrabold tracking-tight sm:text-5xl">{copy.title}</h1>
      <p className="mt-2 text-lg text-soft">{copy.about}</p>
      {channel === "alerts" && <Inbox inline />}
      {channel === "scripts" && <ScriptInventory />}
      {channel === "diagnostics" && <Diagnosis feed={source} feedOnline={!failed} />}
      {board && <h2 className="mt-12 text-2xl font-bold">Какво се промени</h2>}
      {trouble && <p role="status" className="mt-6 rounded-lg bg-white px-4 py-4 text-lg font-semibold">{trouble}</p>}
      {source.rejected > 0 && (
        <p role="status" className="mt-6 rounded-lg bg-white px-4 py-4 text-lg font-semibold">
          Има съобщения, които не се четат: {source.rejected}. Списъкът може да не е пълен.
        </p>
      )}
      {source.state === "not_configured" ? (
        <p className="mt-8 text-xl">Каналът още не е свързан. Съобщенията ще се появят тук сами.</p>
      ) : items.length === 0 ? (
        complete && !(channel === "alerts" && waiting) && <p className="mt-8 text-xl">{copy.empty}</p>
      ) : (
        <ol className="mt-6 divide-y divide-edge border-y border-edge">
          {items.map((item) => {
            const { Icon, tone, label } = LEVEL[item.level];
            const node = item.nodeId ? byId.get(item.nodeId) : undefined;
            return (
              <li key={item.id} className="flex gap-4 py-6">
                <Icon aria-hidden="true" className={`mt-1 size-6 shrink-0 ${tone}`} strokeWidth={2.2} />
                <article className="min-w-0 flex-1">
                  <Heading className="text-xl leading-snug font-bold break-words"><span className="sr-only">{label}: </span>{item.title}</Heading>
                  {item.body && <p className="mt-2 text-lg break-words whitespace-pre-line">{item.body}</p>}
                  <p className="mt-4 flex flex-wrap items-center gap-x-4 text-soft">
                    <span>{item.source}</span>
                    {item.times > 1 && <span data-times={item.times}><Num>{`Дойде ${item.times} пъти, последно`}</Num></span>}
                    <time dateTime={item.occurredAt}><Num>{clock.format(new Date(item.occurredAt))}</Num></time>
                    {node && (
                      <Link href={`/?node=${encodeURIComponent(node.id)}`} className="inline-flex min-h-12 items-center font-semibold underline underline-offset-4">
                        Виж {node.label}
                      </Link>
                    )}
                  </p>
                  {item.level !== "info" && !item.approvalNotice && item.transition !== "recovered" && <ProblemActions kind="feed" id={item.id} label={item.title} row />}
                </article>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
