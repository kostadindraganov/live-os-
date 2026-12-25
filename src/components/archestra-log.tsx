"use client";

import { ChevronDown, CircleCheck, CircleHelp, CircleX, Coins, OctagonX, ScrollText, TriangleAlert, WandSparkles } from "lucide-react";
import { type ReactNode, useState } from "react";
import type { ActionEvent, ActivityView, Sight, SightId } from "@/lib/contract";
import { STALE_AFTER_MS, ageText, sourceProblem } from "@/lib/state";
import { useLive, usePolling } from "./live-store";
import { Num } from "./num";
import { PROBLEM, Tile } from "./tile";

const RESULT: Record<ActionEvent["result"], { Icon: typeof OctagonX; color: string; label: string }> = {
  blocked: { Icon: OctagonX, color: PROBLEM, label: "Спряно" },
  suspicious: { Icon: TriangleAlert, color: "#5b63c9", label: "За проверка" },
  failed: { Icon: CircleX, color: "#6b7a94", label: "Грешка" },
  unclear: { Icon: CircleHelp, color: "#6b7a94", label: "Неясно" },
  allowed: { Icon: CircleCheck, color: "#1f8a5b", label: "Пуснато" },
};
const flagged = (e: ActionEvent) => e.result === "blocked" || e.result === "suspicious";

/** What each part is, and the exact permission in Archestra that opens it. */
const PART: Record<SightId, { name: string; needs: string }> = {
  skills: { name: "Скилове", needs: "skill:read" },
  actions: { name: "Извиквания на инструменти", needs: "log:read, log:admin" },
  guardrails: { name: "Записи на Guardrails", needs: "guardrailsLog:read, guardrailsLog:admin" },
  limits: { name: "Лимити", needs: "llmLimit:read" },
  usage: { name: "Разход", needs: "usage:read" },
};

/** Why a part is not read, or null when it is. */
function gap(sights: Sight[] | null, id: SightId, now: number): string | null {
  const sight = sights?.find((s) => s.id === id);
  if (!sight) return "Събирачът още не го изпраща. Трябва новата му версия.";
  const last = sight.readAt ? ` Последно прочетено ${ageText(sight.readAt, now)}.` : "";
  switch (sight.state) {
    case "denied": return `Ролята на събирача няма право да го чете.${last}`;
    case "own": return "Ролята на събирача вижда само своите записи, не тези на другите. Тишината тук не значи, че няма спрени действия.";
    case "unreachable": return `Archestra не отговори на събирача.${last}`;
    case "unreadable": return `Archestra отговори във вид, който събирачът не разбира.${last}`;
    case "pending": return "Събирачът още не го е прочел.";
    case "ok": return sight.readAt && now - Date.parse(sight.readAt) > STALE_AFTER_MS ? `Няма свежи данни.${last}` : null;
  }
}

function Gap({ id, why, sights }: { id: SightId; why: string; sights: Sight[] | null }) {
  const state = sights?.find((s) => s.id === id)?.state;
  return (
    <div data-gap={id} className="py-4 text-lg">
      <p className="flex items-center gap-2 font-semibold"><CircleHelp aria-hidden="true" className="size-5 shrink-0 text-soft" /> {PART[id].name}: {state === "own" ? "вижда се само част" : "не се чете"}</p>
      <p className="mt-1 text-soft">{why}</p>
      {(state === "denied" || state === "own") && <p className="mt-1 text-soft">Трябва право <span className="num break-words text-ink">{PART[id].needs}</span></p>}
    </div>
  );
}

const SIGN: Record<string, { Icon: typeof OctagonX; color: string }> = {
  log: { Icon: ScrollText, color: "#a53fb8" }, numbers: { Icon: Coins, color: "#138da0" }, "skills-gap": { Icon: WandSparkles, color: "#6b8f16" },
};

function Fold({ title, badge, children, part }: { title: string; badge: ReactNode; children: ReactNode; part: string }) {
  return (
    <details name="inside" className="group" data-part={part}>
      <summary className="flex min-h-16 list-none items-center gap-4 [&::-webkit-details-marker]:hidden">
        <Tile {...SIGN[part]!} className="size-10" />
        <h3 className="flex-1 text-xl font-bold">{title} <span className="font-medium text-soft">{badge}</span></h3>
        <ChevronDown aria-hidden="true" className="size-5 shrink-0 text-soft transition-transform group-open:rotate-180" />
      </summary>
      <div className="pb-4">{children}</div>
    </details>
  );
}

function Event({ event, onSelect }: { event: ActionEvent; onSelect?: (id: string) => void }) {
  const now = useLive((s) => s.now);
  const name = useLive((s) => s.status.nodes.find((n) => n.id === event.nodeId)?.label);
  const { Icon, color, label } = RESULT[event.result];
  return (
    <li data-event={event.result} className="flex gap-4 py-4 text-lg">
      <Tile Icon={Icon} color={color} className="size-10" />
      <div className="min-w-0 flex-1">
        {!onSelect ? null : name && event.nodeId
          ? <button type="button" onClick={() => onSelect(event.nodeId!)} className="-my-2 min-h-12 text-left font-semibold break-words underline underline-offset-4">{name}</button>
          : <p className="font-semibold break-words">{event.who ?? "Не се знае кой"}</p>}
        <p className="break-words">{event.what}</p>
        {event.why && <p className="text-soft break-words">{event.why}</p>}
        <p className="text-soft"><Num>{`${label}, ${ageText(event.at, now)}`}</Num></p>
      </div>
    </li>
  );
}

const PAGE = 20;

/** What this one agent did last. The log is shared, so an agent that was quiet for long is not in it. */
export function AgentLog({ id }: { id: string }) {
  const now = useLive((s) => s.now);
  const [view, setView] = useState<ActivityView | null>(null);
  const [failed, setFailed] = useState(false);
  usePolling<ActivityView>("/api/activity", (next) => {
    if (next) setView(next);
    setFailed(next === null);
  }, true);
  if (!view) return failed ? <p role="status" className="mt-6 text-soft">Последните действия не се заредиха.</p> : null;
  const own = view.events.filter((e) => e.nodeId === id);
  const why = failed ? "Няма връзка с Live OS." : sourceProblem(view.source, now) ?? gap(view.sights, "actions", now);
  const wrong = own.filter((e) => e.result === "failed" || e.result === "blocked").length;
  return (
    <section className="mt-6" data-testid="agent-log">
      <h3 className="text-xl font-bold">Последни действия</h3>
      {own.length > 0 && <p className="mt-1 text-soft">{wrong ? <>С грешка или спрени: <span className="num">{wrong}</span> от <span className="num">{own.length}</span></> : why ? null : "Без грешки в последните записи."}</p>}
      {own.length > 0 && <ul className="divide-y divide-edge">{own.slice(0, 5).map((e) => <Event key={e.id} event={e} />)}</ul>}
      {why ? <p className="mt-2 text-soft"><Num>{why}</Num></p> : own.length === 0 && <p className="mt-2 text-soft">Няма негови записи сред последните в Archestra.</p>}
    </section>
  );
}

/** Who did what in Archestra. What was stopped comes first, the rest is one press away. */
export function ArchestraLog({ onSelect }: { onSelect: (id: string) => void }) {
  const now = useLive((s) => s.now);
  const hasSkills = useLive((s) => s.status.nodes.some((n) => n.kind === "skill"));
  const [view, setView] = useState<ActivityView | null>(null);
  const [failed, setFailed] = useState(false);
  const [all, setAll] = useState(false);
  const [shown, setShown] = useState(PAGE);
  usePolling<ActivityView>("/api/activity", (next) => {
    if (next) setView(next);
    setFailed(next === null);
  }, true);

  if (!view) return failed ? <p role="status" className="py-4 text-lg">Дневникът не се зареди. Няма връзка с Live OS.</p> : null;
  const { sights, events } = view;
  // No sights and no source is one problem, not five: the map already says that nothing is connected.
  if (!sights && view.source.state !== "ok") return null;

  const missing = (ids: SightId[]) => ids.flatMap((id) => {
    const why = gap(sights, id, now);
    return why ? [{ id, why }] : [];
  });
  const [logGaps, numberGaps, skillGaps] = [missing(["guardrails", "actions"]), missing(["limits", "usage"]),
    // Skills that are on the map age there by themselves, also when the collector is too old to say how it reads them.
    hasSkills && !sights?.some((s) => s.id === "skills") ? [] : missing(["skills"])];
  const bad = events.filter(flagged);
  const unclear = events.filter((e) => e.result === "unclear").length;
  const list = all ? events : bad;
  const facts = (sights ?? []).filter((s) => s.id === "limits" || s.id === "usage").flatMap((s) => s.facts ?? []);
  const doubt = failed ? "Няма връзка с Live OS. Записите може да са стари." : sourceProblem(view.source, now);

  return (
    <>
      {skillGaps.map((g) => (
        <Fold key={g.id} part="skills-gap" title="Скилове" badge={hasSkills ? "стари данни" : "не се чете"}><Gap {...g} sights={sights} /></Fold>
      ))}
      <Fold part="log" title="Кой какво направи" badge={
        bad.length > 0 ? <span className="inline-flex items-center gap-1 text-ink"><span className="num">{bad.length}</span>{bad.some((e) => e.result === "blocked") && <OctagonX aria-hidden="true" className="size-5 text-blocked" />}</span>
          : logGaps.length === 2 && events.length === 0 ? "не се чете" : logGaps.length > 0 || doubt ? "непълно" : <span className="num">0</span>
      }>
        {doubt && <p role="status" className="py-2 text-lg font-semibold"><Num>{doubt}</Num></p>}
        {list.length > 0 && <ul className="divide-y divide-edge">{list.slice(0, shown).map((e) => <Event key={e.id} event={e} onSelect={onSelect} />)}</ul>}
        {list.length === 0 && logGaps.length === 0 && !doubt && (
          <p className="py-2 text-lg">{all ? "Още няма записи." : "Няма спрени или подозрителни действия в последните записи."}</p>
        )}
        {!all && unclear > 0 && <p className="py-2 text-soft">С неясен резултат: <span className="num">{unclear}</span>. Те са в „Покажи всичко“.</p>}
        {view.rejected > 0 && <p className="py-2 text-soft">Записи, които не се четат: <span className="num">{view.rejected}</span>.</p>}
        <div className="flex flex-wrap gap-x-6">
          {list.length > shown && <button type="button" onClick={() => setShown(shown + PAGE)} className="min-h-12 text-lg font-semibold underline underline-offset-4">Още {Math.min(PAGE, list.length - shown)}</button>}
          {events.length > bad.length && (
            <button type="button" aria-pressed={all} onClick={() => { setAll(!all); setShown(PAGE); }} className="min-h-12 text-lg font-semibold underline underline-offset-4">
              {all ? "Само спрените и подозрителните" : `Покажи всичко (${events.length})`}
            </button>
          )}
        </div>
        {logGaps.map((g) => <Gap key={g.id} {...g} sights={sights} />)}
      </Fold>
      <Fold part="numbers" title="Лимити и разход" badge={numberGaps.length === 2 ? "не се чете" : numberGaps.length === 1 ? "непълно" : null}>
        {facts.length > 0 && (
          <dl className="grid grid-cols-[1fr_auto] gap-x-6 gap-y-2 py-2 text-lg">
            {facts.map((f) => <div key={f.label} className="contents"><dt className="text-soft">{f.label}</dt><dd className="text-right font-semibold"><Num>{f.value}</Num></dd></div>)}
          </dl>
        )}
        {numberGaps.map((g) => <Gap key={g.id} {...g} sights={sights} />)}
      </Fold>
    </>
  );
}
