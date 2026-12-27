"use client";

import { ChevronDown } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import type { ChannelId, ChannelView, MessageView } from "@/lib/contract";
import { isOld, lookOf, opening } from "@/lib/message";
import { ageText, sourceProblem } from "@/lib/state";
import { CHANNEL, LOOK, PILL, SIGN, wordFor } from "./channel-level";
import { Inbox, useApprovalNotices } from "./inbox";
import { Diagnosis } from "./diagnosis";
import { useLive, usePolling, useTree } from "./live-store";
import { HiddenProblems } from "./map-settings";
import { Num } from "./num";
import { ProblemActions } from "./problem-actions";
import { SampleNotice } from "./sample-notice";
import { ScriptInventory } from "./script-inventory";
import { Tile } from "./tile";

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

function Body({ text }: { text: string }) {
  const [all, setAll] = useState(false);
  const start = opening(text);
  return (
    <>
      <p className="mt-1 text-lg break-words whitespace-pre-line">{all || !start ? text : start}</p>
      {start && <button type="button" aria-expanded={all} onClick={() => setAll(!all)} className="min-h-11 font-semibold underline underline-offset-4">{all ? "Покажи по-малко" : "Прочети всичко"}</button>}
    </>
  );
}

/** The sign and the word first, then what happened, then what he can do. On a phone the text takes the whole width under the sign. */
function Message({ item, Heading }: { item: MessageView; Heading: "h2" | "h3" }) {
  const now = useLive((s) => s.now);
  const { byId } = useTree();
  const node = item.nodeId ? byId.get(item.nodeId) : undefined;
  const look = lookOf(item, node, now);
  const { Icon, color, pill } = LOOK[look];
  return (
    <li data-look={look}>
      <article className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-2 py-5">
        <Tile Icon={Icon} color={color} />
        <p className="flex flex-wrap items-center justify-between gap-x-3">
          <span className={`rounded-full px-3 py-0.5 text-lg font-bold ${pill}`}>{wordFor(look, item.channel)}</span>
          <span className="text-soft"><Num>{ageText(item.occurredAt, now)}</Num></span>
        </p>
        <div className="col-span-2 min-w-0 sm:col-span-1 sm:col-start-2">
          <Heading className="text-xl leading-snug font-bold break-words">{item.title}</Heading>
          {item.body && <Body text={item.body} />}
          <p className="mt-1 flex flex-wrap items-center gap-x-4 text-soft">
            <span className="min-w-0 break-words">{item.source}</span>
            {item.times > 1 && <span data-times={item.times}><Num>{`Дойде ${item.times} пъти, последно`}</Num></span>}
            <time dateTime={item.occurredAt}><Num>{clock.format(new Date(item.occurredAt))}</Num></time>
            {node && (
              <Link href={`/?node=${encodeURIComponent(node.id)}`} className="inline-flex min-h-12 min-w-0 items-center font-semibold wrap-anywhere underline underline-offset-4">
                Виж {node.label}
              </Link>
            )}
          </p>
          {item.level !== "info" && !item.approvalNotice && item.transition !== "recovered" && <ProblemActions kind="feed" id={item.id} label={item.title} row />}
        </div>
      </article>
    </li>
  );
}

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

  // Reports and lessons are for reading at any age. An old alarm must not stand among the new ones.
  const folds = channel !== "reports" && channel !== "learning";
  const looks = items.map((item) => ({ item, look: lookOf(item, item.nodeId ? byId.get(item.nodeId) : undefined, now) }));
  const aside = (l: (typeof looks)[number]) => folds && isOld(l.item, now) && l.look !== "alarm" && l.look !== "warning";
  const old = looks.filter(aside);
  const recent = looks.filter((l) => !aside(l));
  // Newest first, except that a real alarm is never under a warning.
  if (channel === "alerts") recent.sort((a, b) => Number(b.look === "alarm") - Number(a.look === "alarm"));
  const alarms = channel === "alerts" ? recent.filter((l) => l.look === "alarm").length : 0;
  const list = (some: typeof looks) => <ol className="divide-y divide-edge">{some.map(({ item }) => <Message key={item.id} item={item} Heading={Heading} />)}</ol>;

  const problem = sourceProblem(source, now);
  const trouble = failed ? "Няма връзка с Live OS. Съобщенията може да са стари." : problem;
  // "No alarms" is a claim. Make it only when the whole list is fresh and readable.
  const complete = !trouble && source.rejected === 0;

  return (
    <div className="max-w-3xl">
      {view.mode === "mock" && <SampleNotice className="mb-6 rounded-lg" />}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Tile Icon={CHANNEL[channel].Icon} color={alarms ? SIGN.red : CHANNEL[channel].color} className="size-12" />
        <h1 className="text-4xl font-extrabold tracking-tight sm:text-5xl">{copy.title}</h1>
        {alarms > 0 && <p data-alarms={alarms} className={`rounded-full px-3 py-1 text-lg font-bold ${PILL.red}`}><span className="num">{alarms}</span> {alarms === 1 ? "аларма" : "аларми"}</p>}
      </div>
      <p className="mt-2 text-lg text-soft">{copy.about}</p>
      {channel === "alerts" && <><Inbox inline /><HiddenProblems /></>}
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
        <>
          {recent.length > 0 ? <div className="sheet mt-6 px-4 sm:px-6">{list(recent)}</div>
            : complete && !(channel === "alerts" && waiting) && <p className="mt-8 text-xl">{channel === "alerts" ? "Няма нови аларми" : "Няма промени"} за последните 24 часа.</p>}
          {old.length > 0 && (
            <details className="group sheet mt-4 px-4 sm:px-6" data-old={old.length}>
              <summary className="flex min-h-14 list-none items-center gap-4 text-lg font-semibold [&::-webkit-details-marker]:hidden">
                <LOOK.past.Icon aria-hidden="true" className="size-5 shrink-0 text-soft" />
                <span className="flex-1">По-стари от 24 часа <span className="num text-soft">{old.length}</span></span>
                <ChevronDown aria-hidden="true" className="size-5 shrink-0 text-soft transition-transform group-open:rotate-180" />
              </summary>
              {list(old)}
            </details>
          )}
        </>
      )}
    </div>
  );
}
