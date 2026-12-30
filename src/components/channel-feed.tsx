"use client";

import { ChevronDown, CircleCheck, History, Info, KeyRound, type LucideIcon, OctagonX, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { Fragment, useState } from "react";
import type { ChannelId, ChannelView, MessageView } from "@/lib/contract";
import { recentObservedStops } from "@/lib/incident-note";
import { alarmAside, isOld, lessonLink, lessonText, lookOf, type MessageLook, opening, testNotice, unreportedAlerts } from "@/lib/message";
import { ageText, nodeStatusText, doubtAbout, isStale, mapAncestor, sourceProblem, stateOf } from "@/lib/state";
import { CHANNEL, PILL, SIGN, wordFor } from "./channel-level";
import { ReadingList } from "./reading-list";
import { Inbox, useApprovalNotices } from "./inbox";
import { Diagnosis } from "./diagnosis";
import { useLive, usePolling, useTree } from "./live-store";
import { HiddenProblems } from "./map-settings";
import { Num } from "./num";
import { ProblemActions } from "./problem-actions";
import { SampleNotice } from "./sample-notice";
import { ScriptInventory } from "./script-inventory";
import { Tile } from "./tile";
import { TroubleRows } from "./trouble";

const LOOK: Record<MessageLook, { Icon: LucideIcon; color: string; pill: string }> = {
  alarm: { Icon: OctagonX, color: SIGN.red, pill: PILL.red },
  warning: { Icon: TriangleAlert, color: SIGN.yellow, pill: PILL.yellow },
  fixed: { Icon: CircleCheck, color: SIGN.green, pill: PILL.green },
  past: { Icon: History, color: SIGN.grey, pill: PILL.grey },
  request: { Icon: KeyRound, color: SIGN.grey, pill: PILL.grey },
  report: { ...CHANNEL.reports, pill: "bg-[#e0f0fa] text-[#0f4a70]" },
  lesson: { ...CHANNEL.learning, pill: "bg-[#eee8fa] text-[#4a2d8c]" },
  note: { Icon: Info, color: SIGN.grey, pill: PILL.grey },
};

const COPY: Record<ChannelId, { title: string; about: string; empty: string }> = {
  alerts: { title: "Аларми", about: "Спрени неща и рискове, които искат теб.", empty: "Няма аларми." },
  reports: { title: "Доклади", about: "Какво е свършено и проверено.", empty: "Още няма доклади." },
  scripts: { title: "Скриптове", about: "Таймерите на машината ops-scripts и как мина всяко последно пускане.", empty: "Няма промени, откакто събирачът гледа." },
  diagnostics: { title: "Диагностика", about: "Какво не работи и виждаме ли всичко.", empty: "Няма записи за промени през последните 24 часа в наличните данни." },
  learning: { title: "Учене", about: "Какво научи фабриката от работата си.", empty: "Още няма записани уроци. Появяват се, когато Notify изпрати съобщение за канал „Учене“." },
};
const clock = new Intl.DateTimeFormat("bg-BG", {
  day: "numeric", month: "long", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Sofia",
});

function Body({ text, detail, lesson }: { text: string; detail: boolean; lesson: boolean }) {
  const [all, setAll] = useState(false);
  const start = detail ? null : opening(text);
  const received = all || !start ? text : start;
  // Only an intact, allowlisted source on its own line can become a link. Mask other URLs in previews too.
  const visible = !lesson ? received : received.split("\n").map((line) => {
    const heading = line.match(/^#{1,6}\s+/u)?.[0] ?? "";
    const content = line.slice(heading.length);
    return lessonLink(content) ? line : heading + lessonText(content);
  }).join("\n");
  return (
    <>
      <p className="mt-1 text-lg wrap-anywhere whitespace-pre-line">{!lesson ? visible : visible.split("\n").map((line, i) => {
        const heading = line.match(/^#{1,6}\s+(.+)$/u)?.[1];
        const href = lessonLink(heading ?? line);
        return <Fragment key={i}>{i > 0 && "\n"}{href ? <a href={href} className="inline-block min-h-12 max-w-full py-3 align-middle underline underline-offset-4" target="_blank" rel="noopener noreferrer">Източник: {new URL(href).hostname}</a>
          : heading ? <strong>{heading}</strong> : line}</Fragment>;
      })}</p>
      {received === text && text.length === 4000 && text.endsWith("…") && <p className="mt-1 text-soft">Достигнат е лимитът от 4000 знака за полученото съобщение.</p>}
      {start && <button type="button" aria-expanded={all} onClick={() => setAll(!all)} className="min-h-11 font-semibold underline underline-offset-4">{all ? "Покажи по-малко" : "Покажи целия получен текст"}</button>}
    </>
  );
}

/** The sign and the word first, then what happened, then what he can do. On a phone the text takes the whole width under the sign. */
function Message({ item, Heading, open }: { item: MessageView; Heading: "h2" | "h3"; open?: () => void }) {
  const now = useLive((s) => s.now);
  const { byId } = useTree();
  const node = item.nodeId ? byId.get(item.nodeId) : undefined;
  const reliable = useLive((s) => s.status.source.state === "ok" && !doubtAbout(s.status.source, s.now, s.online));
  const report = item.channel === "reports";
  const lesson = item.channel === "learning";
  const detail = (report || lesson) && !open;
  const historical = item.transition === "recovered" && !!node && (!reliable || stateOf(node, now) !== "ok");
  const look = historical ? "past" : lookOf(item, node, now);
  const { Icon, color, pill } = LOOK[look];
  return (
    <li data-look={look}>
      <article className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-2 py-5">
        <Tile Icon={Icon} color={color} />
        <p className="flex flex-wrap items-center justify-between gap-x-3">
          <span className={`rounded-full px-3 py-0.5 text-lg font-bold ${pill}`}>{item.nodeId === "coolify" && look === "warning" ? "Предупреждение" : wordFor(look, item.channel)}</span>
          <span className="text-soft"><Num>{ageText(item.occurredAt, now)}</Num></span>
        </p>
        <div className="col-span-2 min-w-0 sm:col-span-1 sm:col-start-2">
          <Heading className="text-xl leading-snug font-bold break-words">{lesson ? item.title.replace(/^#{1,6}\s+/u, "")
            : node && !/[Ѐ-ӿ]/u.test(item.title) && !item.title.startsWith(node.label) ? `${node.label} · ${item.title}` : item.title}</Heading>
          {item.body ? <Body text={item.body} detail={detail} lesson={lesson} /> : report && detail && <p className="mt-1 text-soft">Източникът е изпратил само заглавие.</p>}
          {historical && <p className="mt-1 font-semibold">Тогава е отчетено възстановяване. Сега: {reliable ? nodeStatusText(node, now) : "Непотвърдено"}.</p>}
          {report && (detail || item.level !== "info") && <p className="mt-2 rounded-lg bg-hollow p-3 text-soft">
            Докладът е за {clock.format(Date.parse(item.occurredAt))}. {node
              ? `Сега · ${node.label}: ${reliable ? nodeStatusText(node, now) : "Непотвърдено"}.`
              : "Няма посочена система за проверка на текущото състояние."}
          </p>}
          <p className="mt-1 flex flex-wrap items-center gap-x-4 text-soft">
            <span className="min-w-0 break-words">{item.source}</span>
            {item.times > 1 && <span data-times={item.times}><Num>{`Дойде ${item.times} пъти, последно`}</Num></span>}
            <time dateTime={item.occurredAt}><Num>{clock.format(new Date(item.occurredAt))}</Num></time>
            {open && <button type="button" className="min-h-12 font-semibold underline underline-offset-4" onClick={open}>
              {report ? "Отвори доклада" : "Отвори урока"}
            </button>}
            {report && detail && <Link href="/channels/diagnostics" className="inline-flex min-h-12 items-center font-semibold underline underline-offset-4">Към диагностиката</Link>}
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
  const [hideTests, setHideTests] = useState(false);
  const [failed, setFailed] = useState(false);
  const now = useLive((s) => s.now);
  const tree = useTree();
  const { byId } = tree;
  const snapshot = useLive((s) => s.status.source);
  const online = useLive((s) => s.online);
  const { channel, source } = view;
  const mapReady = useLive(s => s.status.source.state === "ok" && !doubtAbout(s.status.source, s.now, s.online));
  const critical = channel === "alerts" && mapReady ? [...byId.values()].filter(n => stateOf(n, now) === "blocked") : [];
  const coolify = channel === "alerts" && mapReady ? byId.get("coolify") : undefined;
  const coolifyWarning = coolify && stateOf(coolify, now) === "ok" && !!(coolify.issues || coolify.advisory);
  const { known, waiting } = useApprovalNotices();
  const diagnostics = channel === "diagnostics";
  const mapAt = online && snapshot.state === "ok" && snapshot.generatedAt && !isStale(snapshot.generatedAt, now) ? snapshot.generatedAt : null;
  const freshMap = mapAt !== null;
  const items = diagnostics ? [
    ...view.items.filter((i) => Date.parse(i.occurredAt) <= now),
    ...(freshMap ? recentObservedStops(byId.values(), now) : []),
  ].sort((a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt))
    : channel === "alerts" ? view.items.filter((i) => !known.has(i.id)) : channel === "learning"
      ? view.items.map((i) => ({ ...i, title: lessonText(i.title) || "Урок", source: lessonText(i.source) || "Учене" })) : view.items;
  const copy = COPY[channel];
  /** Two channels show the state of things first, and the messages under it. */
  const reading = channel === "reports" || channel === "learning";
  const board = channel === "scripts" || channel === "diagnostics";
  const Heading = board ? "h3" : "h2";

  usePolling<ChannelView>(`/api/channels/${channel}`, (next) => {
    if (next) setView(next);
    setFailed(next === null);
  });

  // Diagnostics is a time window: ongoing faults already appear above it, in the current-state section.
  const looks = items.map((item) => { const node = item.nodeId ? byId.get(item.nodeId) : undefined; return { item, node, look: lookOf(item, node, now) }; });
  const aside = (l: (typeof looks)[number]) => alarmAside(l.item, l.node, now) || (!reading && isOld(l.item, now) && (diagnostics || (l.look !== "alarm" && l.look !== "warning")));
  const old = looks.filter(aside);
  const recent = looks.filter((l) => !aside(l));
  // Newest first, except that a real alarm is never under a warning.
  if (channel === "alerts") recent.sort((a, b) => Number(b.look === "alarm") - Number(a.look === "alarm"));
  const missing = channel === "alerts" && freshMap ? unreportedAlerts(byId, items, now) : [];
  // Hidden faults already have their own row with a Show control. Count each once.
  const visible = missing.filter((n) => !n.mapHidden && !mapAncestor(tree, n.id)?.mapHidden);
  const alarms = channel === "alerts" ? recent.filter((l) => l.look === "alarm").length : 0;
  const warnings = channel === "alerts" ? recent.filter((l) => l.look === "warning").length : 0;
  const marked = new Set(items.filter((item) => testNotice(item, item.nodeId ? byId.get(item.nodeId) : undefined, now)).map((item) => item.id));
  const shown = (some: typeof looks) => hideTests ? some.filter(({ item }) => !marked.has(item.id)) : some;
  const past = shown(old);
  const list = (some: typeof looks) => <ol className="divide-y divide-edge">{some.map(({ item }) => <Message key={item.id} item={item} Heading={Heading} />)}</ol>;

  const problem = sourceProblem(source, now);
  const trouble = failed ? "Няма връзка с Live OS. Съобщенията може да са стари." : problem;
  // "No alarms" is a claim. Make it only when the whole list is fresh and readable.
  const complete = !trouble && source.rejected === 0 && (channel !== "alerts" || (freshMap && !snapshot.rejected && !missing.length && !waiting));
  const feedMissing = source.state === "not_configured";
  const diagnosticsEmpty = complete && source.state === "ok" && source.generatedAt && freshMap && !snapshot.rejected && !view.limited
    ? copy.empty : "Няма налични записи за последните 24 часа. Справката е непълна.";

  return (
    <div className={reading ? "mx-auto max-w-4xl" : "max-w-3xl"}>
      {view.mode === "mock" && <SampleNotice className="mb-6 rounded-lg" />}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Tile Icon={CHANNEL[channel].Icon} color={alarms || missing.length ? SIGN.red : CHANNEL[channel].color} className="size-12" />
        <h1 className="text-4xl font-extrabold tracking-tight sm:text-5xl">{copy.title}</h1>
        {alarms > 0 && <p data-alarms={alarms} className={`rounded-full px-3 py-1 text-lg font-bold ${PILL.red}`}><span className="num">{alarms}</span> {alarms === 1 ? "аларма" : "аларми"} · съобщения от последните 12 часа</p>}
      </div>
      <p className="mt-2 text-lg text-soft">{copy.about}</p>
      {channel === "alerts" && (alarms > 0 || warnings > 0 || visible.length > 0 || past.length > 0) && (
        <p data-alarms-scope className="mt-2 text-soft tabular-nums">
          Как се брои: <b className="text-ink">{alarms}</b> алармени съобщения от последните 12 часа
          {warnings > 0 && <> · <b className="text-ink">{warnings}</b> {warnings === 1 ? "предупреждение" : "предупреждения"} в списъка</>}
          {visible.length > 0 && <> · <b className="text-ink">{visible.length}</b> {visible.length === 1 ? "проблем" : "проблема"} от картата без отделно съобщение</>}
          {past.length > 0 && <> · <b className="text-ink">{past.length}</b> решени или по-стари от 12 часа, сгънати долу</>}.
          Заглавният брой е само за алармените съобщения.
        </p>
      )}
      {channel === "alerts" && <><Inbox inline /><HiddenProblems />
        {coolifyWarning && <Link href="/?node=coolify" className={`mt-3 block rounded-xl p-3 font-semibold ${PILL.yellow}`}>Coolify · {nodeStatusText(coolify, now)}</Link>}
        {critical.length > 0 && <Link href="/channels/diagnostics" className="mt-3 block min-h-12 rounded-xl bg-blocked-wash p-3 text-blocked-deep wrap-anywhere">
          <strong>Проблеми сега: {critical.length}</strong> възли от картата, същият брой като в заглавката · {critical.slice(0, 3).map(n => n.label).join(", ")}{critical.length > 3 && "…"} Част от тях може да имат и съобщение в списъка долу — не се броят два пъти в заглавния брой.
          <span className="block underline">Към диагностиката</span>
        </Link>}
        {marked.size > 0 && <label className="mt-4 flex min-h-12 items-center gap-3">
          <input type="checkbox" className="size-5" checked={hideTests} onChange={(e) => setHideTests(e.target.checked)} />
          Скрий маркираните тестове ({marked.size})
        </label>}
        {hideTests && marked.size > 0 && <p className="text-soft" role="status">Скрити тестове: {marked.size}. Броячът на алармите не се променя.</p>}
        {(!freshMap || snapshot.rejected > 0) && <p role="status" className="mt-4 font-semibold">{freshMap
          ? "Част от данните за проблеми не се четат." : "Проблемите от картата не са потвърдени с актуални данни."}</p>}
        {mapAt && visible.length > 0 && <section aria-labelledby="map-alerts" className="sheet mt-4 px-4 pt-4 sm:px-6">
          <h2 id="map-alerts" className="text-xl font-bold text-blocked">Проблеми от картата · {visible.length}</h2>
          <p className="mt-1 text-soft">Без отделно съобщение в списъка. Картата е обновена {ageText(mapAt, now)}.</p>
          <TroubleRows list={visible} />
        </section>}
      </>}
      {channel === "scripts" && <ScriptInventory />}
      {diagnostics && <Diagnosis feed={source} feedOnline={!failed} items={view.items} />}
      {board && <h2 className="mt-12 text-2xl font-bold">Какво се промени</h2>}
      {diagnostics && <p className="mt-2 text-soft">Последните 24 часа, по софийско време. Показваме получените промени и спиранията от текущата справка, не пълна история.</p>}
      {trouble && <p role="status" className="mt-6 rounded-lg bg-white px-4 py-4 text-lg font-semibold">{trouble}</p>}
      {source.rejected > 0 && (
        <p role="status" className="mt-6 rounded-lg bg-white px-4 py-4 text-lg font-semibold">
          Има съобщения, които не се четат: {source.rejected}. Списъкът може да не е пълен.
        </p>
      )}
      {feedMissing && <p className="mt-8 text-xl">{diagnostics ? "Източникът на съобщения още не е свързан." : "Каналът още не е свързан. Съобщенията ще се появят тук сами."}</p>}
      {feedMissing && !diagnostics ? null : items.length === 0 && !diagnostics ? (
        complete && <p className="mt-8 text-xl">{copy.empty}</p>
      ) : reading ? (
        <ReadingList items={items} limited={view.limited} render={(item, open) => <Message key={item.id} item={item} Heading={Heading} open={open} />} />
      ) : (
        <>
          {recent.length > 0 ? shown(recent).length > 0 && <div className="sheet mt-6 px-4 sm:px-6">{list(shown(recent))}</div>
            : diagnostics ? <p className="mt-8 text-xl">{diagnosticsEmpty}</p>
              : complete && <p className="mt-8 text-xl">{channel === "alerts" ? "Няма нови аларми за последните 12 часа." : "Няма промени за последните 24 часа."}</p>}
          {past.length > 0 && (
            <details className="group sheet mt-4 px-4 sm:px-6" data-old={past.length}>
              <summary className="flex min-h-14 list-none items-center gap-4 text-lg font-semibold [&::-webkit-details-marker]:hidden">
                <LOOK.past.Icon aria-hidden="true" className="size-5 shrink-0 text-soft" />
                <span className="flex-1">{channel === "alerts" ? "История: решени и по-стари от 12 часа" : "По-стари от 24 часа"} <span className="num text-soft">{past.length}</span></span>
                <ChevronDown aria-hidden="true" className="size-5 shrink-0 text-soft transition-transform group-open:rotate-180" />
              </summary>
              {list(past)}
            </details>
          )}
        </>
      )}
    </div>
  );
}
