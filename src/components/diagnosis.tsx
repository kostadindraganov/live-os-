"use client";

import type { FeedItem, SourceHealth } from "@/lib/contract";
import { StatusTotals } from "./problem-chip";
import { ageText, doubtAbout, sourceProblem, summarize } from "@/lib/state";
import { useLive } from "./live-store";
import { Num } from "./num";
import { StateTile } from "./tile";
import { TroubleGroups } from "./trouble";

function Sight({ name, source, online }: { name: string; source: SourceHealth; online: boolean }) {
  const now = useLive((s) => s.now);
  const problem = online ? sourceProblem(source, now) : "Няма връзка с Live OS.";
  const text = source.state === "not_configured" ? "Не е свързано."
    : problem ?? `Обновено ${source.generatedAt ? ageText(source.generatedAt, now) : ""}.`;
  return (
    <li className="flex items-center gap-4 py-3 text-lg">
      <StateTile state={source.state === "not_configured" ? "not_connected" : problem ? "unknown" : "ok"} />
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
  const { blocked, snoozed, stopped, unknown, withIssues, notConnected } = summarize(nodes, now);
  const doubt = doubtAbout(source, now, online);
  return (
    <>
      <section aria-labelledby="now-title" className="mt-8">
        <h2 id="now-title" className="text-2xl font-bold">Грешки сега</h2>
        <StatusTotals />
        <p className="text-soft">Броим всеки възел отделно, включително скритите от картата. Изправни са тези с прясно потвърждение и без предупреждения. В гаража се броят машини, а не всички спрени части.</p>
        {blocked.length + snoozed.length + stopped.length + unknown.length + withIssues.length > 0 ? (
          <TroubleGroups items={items} />
        ) : (
          <p className="mt-4 text-lg text-soft">
            {doubt ? `${doubt}. Не знаем дали има грешки.` : notConnected.length === nodes.length ? "Никоя система още не изпраща данни." : "Няма грешки."}
          </p>
        )}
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
