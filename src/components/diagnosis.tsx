"use client";

import { ChevronRight } from "lucide-react";
import Link from "next/link";
import type { SourceHealth } from "@/lib/contract";
import { ageText, doubtAbout, isActive, sourceProblem, stateOf, summarize } from "@/lib/state";
import { useLive } from "./live-store";
import { Num } from "./num";
import { StateMark } from "./state-mark";
import { TroubleGroups, useOpenGroups } from "./trouble";

function Sight({ name, source, online }: { name: string; source: SourceHealth; online: boolean }) {
  const now = useLive((s) => s.now);
  const problem = online ? sourceProblem(source, now) : "Няма връзка с Live OS.";
  const text = source.state === "not_configured" ? "Не е свързано."
    : problem ?? `Обновено ${source.generatedAt ? ageText(source.generatedAt, now) : ""}.`;
  return (
    <li className="flex items-start gap-3 py-3 text-lg">
      <StateMark state={source.state === "not_configured" ? "not_connected" : problem ? "unknown" : "ok"} className="mt-1 size-5" />
      <span><span className="font-semibold">{name}.</span> <Num>{text}</Num>{source.rejected > 0 && ` Непрочетени записи: ${source.rejected}.`}</span>
    </li>
  );
}

/** What is wrong right now, and whether we can see well enough to say so. */
export function Diagnosis({ feed, feedOnline }: { feed: SourceHealth; feedOnline: boolean }) {
  const nodes = useLive((s) => s.status.nodes);
  const source = useLive((s) => s.status.source);
  const online = useLive((s) => s.online);
  const now = useLive((s) => s.now);
  const groups = useOpenGroups();
  const { blocked, unknown, withIssues, notConnected } = summarize(nodes, now);
  const doubt = doubtAbout(source, now, online);
  return (
    <>
      <section aria-labelledby="now-title" className="mt-8">
        <h2 id="now-title" className="text-2xl font-bold">Грешки сега</h2>
        {blocked.length + unknown.length + withIssues.length > 0 ? (
          <TroubleGroups
            groups={groups}
            row={(node, note) => (
              <li key={node.id}>
                <Link href={`/?node=${encodeURIComponent(node.id)}`} className="-mx-3 flex min-h-14 items-center gap-3 rounded-lg px-3 py-2 hover:bg-white">
                  <StateMark state={stateOf(node, now)} active={isActive(node, now)} />
                  <span className="min-w-0 flex-1 text-lg">
                    <span className="block font-semibold break-words">{node.label}</span>
                    <span className="block text-soft break-words">{note}</span>
                  </span>
                  <ChevronRight aria-hidden="true" className="size-5 shrink-0 text-soft" />
                </Link>
              </li>
            )}
          />
        ) : (
          <p className="mt-3 text-lg text-soft">
            {doubt ? `${doubt}. Не знаем дали има грешки.` : notConnected.length === nodes.length ? "Никоя система още не изпраща данни." : "Няма грешки."}
          </p>
        )}
      </section>
      <section aria-labelledby="sight-title" className="mt-8">
        <h2 id="sight-title" className="text-2xl font-bold">Идват ли данните</h2>
        <ul className="mt-2 divide-y divide-edge">
          <Sight name="Карта и системи" source={source} online={online} />
          <Sight name="Съобщения" source={feed} online={feedOnline} />
        </ul>
      </section>
    </>
  );
}
