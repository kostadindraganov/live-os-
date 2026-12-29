"use client";

import type { FeedItem, SourceHealth } from "@/lib/contract";
import { bgNumber } from "@/lib/numbers";
import { ageText, doubtAbout, isStale, sourceProblem, summarize, verdict } from "@/lib/state";
import { useLive } from "./live-store";
import { Num } from "./num";
import { StateTile } from "./tile";
import { TroubleGroups } from "./trouble";

function Sight({ name, source, online }: { name: string; source: SourceHealth; online: boolean }) {
  const now = useLive((s) => s.now);
  const problem = online ? sourceProblem(source, now) : "Няма връзка с Live OS.";
  const text = source.state === "not_configured" ? "Не е свързано."
    : problem ?? (source.generatedAt ? `Обновено ${ageText(source.generatedAt, now)}.` : "Няма потвърдени данни.");
  return (
    <li className="flex items-center gap-4 py-3 text-lg">
      <StateTile state={source.state === "not_configured" ? "not_connected" : problem || !source.generatedAt || source.rejected > 0 ? "unknown" : "ok"} />
      <span><span className="font-semibold">{name}.</span> <Num>{text}</Num>{source.rejected > 0 && ` Непрочетени записи: ${source.rejected}.`}</span>
    </li>
  );
}

/** What is wrong right now, and whether we can see well enough to say so. */
export function Diagnosis({ feed, feedOnline, items }: { feed: SourceHealth; feedOnline: boolean; items: FeedItem[] }) {
  const nodes = useLive((s) => s.status.nodes);
  const source = useLive((s) => s.status.source);
  const online = useLive((s) => s.online);
  const now = useLive((s) => s.now);
  const { blocked, healthy, notConnected, snoozed, stale, stopped, unconfirmed, unknown, withIssues } = summarize(nodes, now);
  const doubt = doubtAbout(source, now, online);
  const fresh = online && source.state === "ok" && source.generatedAt && !isStale(source.generatedAt, now) && notConnected.length < nodes.length;
  return (
    <>
      <section aria-labelledby="now-title" className="mt-8">
        <h2 id="now-title" className="text-2xl font-bold">{doubt ? "Последно известно състояние" : "Състояние сега"}</h2>
        <p className="mt-2 font-semibold">{verdict(nodes, now, doubt)}</p>
        {doubt && <p className="text-soft">Обхватът не е потвърден: {doubt}.</p>}
        <p data-totals className="flex w-full flex-wrap gap-x-4 gap-y-1 py-2 text-base text-soft tabular-nums">
          {!fresh ? <span>Няма текуща справка за възлите.</span> : <>
            {source.rejected > 0 && <span>Само прочетените:</span>}
            <span>Изправни: <b className="text-ink">{bgNumber.format(healthy.length)}</b></span>
            <span>Проблеми: {blocked.length}</span>
            <span>Спрени: {stopped.length}</span>
            <span>Непотвърдени: {unconfirmed.length}</span>
            {stale.length > 0 && <span>Стари данни: {stale.length}</span>}
          </>}
        </p>
        <p className="text-soft">Броим всеки възел отделно, включително скритите от картата. Изправни са тези с прясно потвърждение и без предупреждения. В гаража се броят машини, а не всички спрени части.</p>
        {blocked.length + snoozed.length + stopped.length + unknown.length + withIssues.length > 0 ? (
          <TroubleGroups items={items} />
        ) : null}
      </section>
      <section aria-labelledby="sight-title" className="mt-8">
        <h2 id="sight-title" className="text-2xl font-bold">Идват ли данните</h2>
        <ul className="sheet mt-3 divide-y divide-edge px-4 sm:px-6">
          <Sight name="Карта и системи" source={source} online={online} />
          <Sight name="Съобщения" source={feed} online={feedOnline} />
        </ul>
      </section>
    </>
  );
}
