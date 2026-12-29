"use client";

import { ChevronDown, CircleCheck, CircleHelp, CircleX, Coins, OctagonX, ScrollText, ShieldBan, TriangleAlert, WandSparkles } from "lucide-react";
import { type ReactNode, useState } from "react";
import { formatMetric } from "@/lib/numbers";
import type { ActionEvent, ActivityView, Sight, SightId } from "@/lib/contract";
import type { ProblemStatus } from "@/lib/repair";
import { STALE_AFTER_MS, ageText, sourceProblem } from "@/lib/state";
import { useLive, usePolling } from "./live-store";
import { metricText } from "@/lib/observation";
import { Num } from "./num";
import { ProblemActions } from "./problem-actions";
import { PROBLEM, Tile } from "./tile";

/** Seen at a glance by colour and sign, and always said in words too. */
const STATUS: Record<ProblemStatus, { Icon: typeof OctagonX; color: string; pill: string; label: string }> = {
  success: { Icon: CircleCheck, color: "#1f8a5b", pill: "bg-[#def3e7] text-[#0a4f32]", label: "Успешно" },
  error: { Icon: CircleX, color: PROBLEM, pill: "bg-blocked-wash text-blocked-deep", label: "Грешка" },
  suspicious: { Icon: TriangleAlert, color: "#e0ae00", pill: "bg-[#fff2bf] text-ink", label: "За проверка" },
  blocked: { Icon: ShieldBan, color: "#6a45c9", pill: "bg-[#ece6fb] text-[#43268f]", label: "Блокирано" },
  unknown: { Icon: CircleHelp, color: "#6b7a94", pill: "bg-hollow text-ink", label: "Неясно" },
};
const FROM: Record<ActionEvent["result"], ProblemStatus> = { allowed: "success", failed: "error", suspicious: "suspicious", blocked: "blocked", unclear: "unknown" };
const statusOf = (e: ActionEvent) => e.status ?? FROM[e.result];
const isProblem = (e: ActionEvent) => ["error", "suspicious", "blocked"].includes(statusOf(e));

type LogRow = ActionEvent & { occurrences?: number; firstAt?: string };
const eventClock = new Intl.DateTimeFormat("bg-BG", { timeZone: "Europe/Sofia", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" });

/** Only the problem view is grouped. Keep the original events and their action IDs in the full log. */
function groupFailures(events: ActionEvent[]): LogRow[] {
  const known = (e: ActionEvent) => e.from === "actions" && e.result === "failed" && (e.nodeId || e.who)
    && e.why && !e.why.startsWith("Инструментът върна грешка") && !e.what.startsWith("Ползва инструмент от ");
  const wrapper = (e: ActionEvent) => /^Ползва run_tool от archestra(?: mcp)?$/i.test(e.what);
  const hidden = new Set<ActionEvent>();
  // Same caller, category and second, with exactly one wrapper and one target. Never guess between targets.
  const attempts = Map.groupBy(events.filter(known), (e) => JSON.stringify([e.nodeId, e.who, e.why, Math.floor(Date.parse(e.at) / 1000)]));
  for (const pair of attempts.values()) {
    if (pair.length !== 2) continue;
    const outer = pair.find(wrapper);
    if (outer && !pair.every(wrapper)) hidden.add(outer);
  }
  const groups = Map.groupBy(events.filter((e) => !hidden.has(e)), (e) => {
    // Group identical visible rows, not inferred causes. Distinct policies, known callers and
    // outcomes stay separate. The full log keeps every event and action target.
    const attributed = !!(e.nodeId || e.who);
    const refusal = (e.result === "blocked" || e.result === "suspicious") && e.why &&
      (attributed || (e.from === "guardrails" && e.what.startsWith("Проверка от ")));
    // An unnamed Guardrails check can repeat verbatim (e.g. non_success). Group the visible
    // check and outcome, not an inferred caller. Unattributed MCP failures still stay separate.
    const repeated = e.from === "actions" && e.result === "failed" && attributed;
    return repeated || refusal ? JSON.stringify([e.from, e.result, statusOf(e), e.nodeId, e.who, e.what, e.why]) : e.id;
  });
  // Explain/Fix points to the latest actual call, not a synthetic group ID.
  return Array.from(groups.values(), (group) => group.length === 1 ? group[0]! : {
    ...group[0]!, occurrences: group.length, firstAt: group.at(-1)!.at,
  });
}

/** The badge counts exactly the first group. Unreliable times remain available in the full log. */
export function logProblems(events: ActionEvent[], now: number) {
  const recent: ActionEvent[] = [], old: ActionEvent[] = [];
  const compact = (value: string) => value.trim().replace(/\s+/g, " ");
  for (const event of events) {
    if (!isProblem(event)) continue;
    const age = now - Date.parse(event.at);
    if (!(age >= 0)) continue;
    const row = { ...event, what: compact(event.what), why: event.why && compact(event.why) };
    if (age >= 86_400_000) old.push(row);
    else recent.push(row);
  }
  const newestFirst = (a: ActionEvent, b: ActionEvent) => Date.parse(b.at) - Date.parse(a.at);
  return { recent: groupFailures(recent.sort(newestFirst)), old: groupFailures(old.sort(newestFirst)) };
}

/** What each part is, and the exact permission in Archestra that opens it. */
const PART: Record<SightId, { name: string; needs: string }> = {
  skills: { name: "Скилове", needs: "skill:read" },
  actions: { name: "Извиквания на инструменти", needs: "log:read, log:admin" },
  guardrails: { name: "Записи на Guardrails", needs: "guardrailsLog:read, guardrailsLog:admin" },
  limits: { name: "Лимити", needs: "llmLimit:read" },
  usage: { name: "Разход", needs: "usage:read" },
};

/** A readable log without an explicit resource grant is not a complete view, even on an older snapshot. */
export function visibility(sight: Sight, now: number, current = true) {
  if ((sight.id !== "actions" && sight.id !== "guardrails") || (sight.state !== "ok" && sight.state !== "own")) return sight.state;
  const age = now - Date.parse(sight.readAt ?? "");
  if (!current || !(age >= 0 && age <= STALE_AFTER_MS)) return "unknown";
  if (sight.state === "own" || sight.scope === "own") return "own";
  if (sight.scope === "admin") return "ok";
  const agents = Number(sight.facts?.find((f) => f.label === "Различни агенти")?.value);
  return Number.isSafeInteger(agents) && agents > 1 ? "others" : "unknown";
}

/** Why this part cannot be taken as complete, or null when it can. */
function gap(sights: Sight[] | null, id: SightId, now: number, current = true) {
  const sight = sights?.find((s) => s.id === id);
  if (!sight) return { id, state: "missing", why: "Събирачът още не го изпраща. Трябва новата му версия." };
  const last = sight.readAt ? ` Последно прочетено ${ageText(sight.readAt, now)}.` : "";
  const state = visibility(sight, now, current);
  const note = (why: string) => ({ id, state, why });
  switch (state) {
    case "denied": return note(`Ролята на събирача няма право да го чете.${id === "limits" ? " За екипните лимити Archestra може да изисква и администратор на екипа." : ""}${last}`);
    case "others": return note(`Събирачът вижда и други агенти, пълен обхват не е доказан.${last}`);
    case "unknown": return note(`Няма актуално потвърждение за обхвата на дневника.${last}`);
    case "own": return note("Ролята на събирача вижда само своите записи, не тези на другите. Тишината тук не значи, че няма спрени действия.");
    case "unreachable": return note(`Archestra не отговори на събирача.${last}`);
    case "unreadable": return note(`Archestra отговори във вид, който събирачът не разбира.${last}`);
    case "pending": return note("Събирачът още не го е прочел.");
    case "ok": return sight.readAt && now - Date.parse(sight.readAt) > STALE_AFTER_MS ? note(`Няма свежи данни.${last}`) : null;
  }
}

function Gap({ id, why, state }: NonNullable<ReturnType<typeof gap>>) {
  const label = state === "others" ? "чете се" : state === "unknown" ? "неизвестен обхват" : state === "own" ? "вижда се само част" : "не се чете";
  return (
    <div data-gap={id} className="py-4 text-lg">
      <p className="flex items-center gap-2 font-semibold"><CircleHelp aria-hidden="true" className="size-5 shrink-0 text-soft" /> {PART[id].name}: {label}</p>
      <p className="mt-1 text-soft">{why}</p>
      {state !== "pending" && <ProblemActions kind="sight" id={id} label={PART[id].name} row />}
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

function Event({ event, onSelect }: { event: LogRow; onSelect?: (id: string) => void }) {
  const now = useLive((s) => s.now);
  const name = useLive((s) => s.status.nodes.find((n) => n.id === event.nodeId)?.label);
  const status = statusOf(event);
  const { Icon, color, pill, label } = STATUS[status];
  return (
    <li data-event={event.result} data-status={status} className="flex gap-4 py-4 text-lg">
      <Tile Icon={Icon} color={color} className="size-10" />
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center justify-between gap-x-3">
          <span className={`rounded-full px-3 font-bold ${pill}`}>{label}</span>
          <span className="text-base text-soft">{event.occurrences ? <><span className="num">{event.occurrences}</span> пъти</>
            : <time dateTime={event.at} title={eventClock.format(Date.parse(event.at))}><Num>{ageText(event.at, now)}</Num></time>}</span>
        </p>
        {event.firstAt && <p className="flex flex-wrap gap-x-3 text-base text-soft" data-event-range>
          <span>Първи: <time dateTime={event.firstAt}><Num>{eventClock.format(Date.parse(event.firstAt))}</Num></time></span>
          <span>Последен: <time dateTime={event.at}><Num>{eventClock.format(Date.parse(event.at))}</Num></time></span>
        </p>}
        {!onSelect ? null : name && event.nodeId
          ? <button type="button" onClick={() => onSelect(event.nodeId!)} className="-my-2 min-h-12 text-left font-semibold break-words underline underline-offset-4">{name}</button>
          : <p className="font-semibold break-words">{event.who ?? "Не се знае кой"}</p>}
        {onSelect && <p className="text-soft wrap-anywhere">{event.from === "guardrails" ? "Проверка на правило" : "Извикване на инструмент"}
          {name && event.who && event.who !== name && ` · ${event.who}`}</p>}
        <p className="break-words">{event.what}</p>
        {event.why && <p className="text-soft break-words">{event.why}</p>}
        {isProblem(event) && <ProblemActions kind="event" id={event.id} label={`${name ?? event.who ?? "Archestra"}: ${event.what}`} row />}
      </div>
    </li>
  );
}

const PAGE = 20;

/** Each list pages independently; expanding the archive must not cut off fresh problems. */
function EventList({ events, onSelect }: { events: LogRow[]; onSelect: (id: string) => void }) {
  const [shown, setShown] = useState(PAGE);
  if (!events.length) return null;
  return (
    <>
      <ul className="divide-y divide-edge">{events.slice(0, shown).map((e) => <Event key={e.id} event={e} onSelect={onSelect} />)}</ul>
      {events.length > shown && <button type="button" onClick={() => setShown(shown + PAGE)} className="mr-6 min-h-12 text-lg font-semibold underline underline-offset-4">Още {Math.min(PAGE, events.length - shown)}</button>}
    </>
  );
}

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
  const why = failed ? "Няма връзка с Live OS." : sourceProblem(view.source, now) ?? gap(view.sights, "actions", now)?.why;
  const wrong = own.filter(isProblem).length;
  return (
    <section className="mt-6" data-testid="agent-log">
      <h3 className="text-xl font-bold">Последни действия</h3>
      <p className="mt-2 text-soft">Това са последните видими записи, не непременно всички действия за 24 часа.</p>
      {own.length > 0 && <p className="mt-1 text-soft">{wrong ? <>За внимание: <span className="num">{wrong}</span> от <span className="num">{own.length}</span></> : why ? null : "Без грешки в последните записи."}</p>}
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
  const [mode, setMode] = useState<"recent" | "expanded" | "all">("recent");
  const all = mode === "all";
  usePolling<ActivityView>("/api/activity", (next) => {
    if (next) setView(next);
    setFailed(next === null);
  }, true);

  if (!view) return failed ? <p role="status" className="py-4 text-lg">Дневникът не се зареди. Няма връзка с Live OS.</p> : null;
  const { sights, events } = view;
  // No sights and no source is one problem, not five: the map already says that nothing is connected.
  if (!sights && view.source.state !== "ok") return null;

  const doubt = failed ? "Няма връзка с Live OS. Записите може да са стари." : sourceProblem(view.source, now);
  const current = !doubt && view.source.state === "ok" && view.rejected === 0;
  const logs: SightId[] = ["guardrails", "actions"];
  const missing = (ids: SightId[]) => ids.flatMap((id) => gap(sights, id, now, current) ?? []);
  const [logGaps, numberGaps, skillGaps] = [missing(logs), missing(["limits", "usage"]),
    // Skills that are on the map age there by themselves, also when the collector is too old to say how it reads them.
    hasSkills && !sights?.some((s) => s.id === "skills") ? [] : missing(["skills"])];
  const readableLog = sights?.some((s) => (s.id === "actions" || s.id === "guardrails") && (s.state === "ok" || s.state === "own"));
  const incomplete = logGaps.length > 0 || view.rejected > 0;
  const { recent, old } = logProblems(events, now);
  const unclear = events.filter((e) => e.result === "unclear").length;
  const list = all ? events : recent;
  const facts = (sights ?? []).filter((s) => s.id === "limits" || s.id === "usage").flatMap((s) => s.facts ?? [])
    .map((fact) => ({ ...fact, value: formatMetric(fact.value) }));
  const confirmed = logs.filter((id) => {
    const sight = sights?.find((s) => s.id === id);
    return sight?.scope === "admin" && visibility(sight, now, current) === "ok";
  });
  const noRecent = !readableLog && events.length === 0 ? "не се чете" : incomplete || doubt ? "непълно" : "0";

  return (
    <>
      {skillGaps.map((g) => (
        <Fold key={g.id} part="skills-gap" title="Скилове" badge={hasSkills ? "стари данни" : "не се чете"}><Gap {...g} /></Fold>
      ))}
      <Fold part="log" title="Observability" badge={
        recent.length > 0 ? <span title="Групи проблеми през последните 24 часа" className="inline-flex items-center gap-1 text-ink"><span className="num">{recent.length}</span><CircleX aria-hidden="true" className="size-5 text-blocked" /></span>
          : <Num>{old.length ? `${noRecent} · ${old.length} ${old.length === 1 ? "стар" : "стари"}` : noRecent}</Num>
      }>
        {doubt && <p role="status" className="py-2 text-lg font-semibold"><Num>{doubt}</Num></p>}
        {confirmed.length > 0 && <p className="py-2 text-soft">{confirmed.length === 2 ? "Двата дневника" : PART[confirmed[0]!].name}: всички агенти</p>}
        {logGaps.map((g) => <Gap key={g.id} {...g} />)}
        {events.length > 0 && <div role="group" aria-label="Изглед на дневника" className="mt-2 flex flex-wrap gap-1 rounded-xl bg-hollow p-1">
          <button type="button" aria-pressed={!all} onClick={() => setMode("recent")}
            className="min-h-12 flex-1 rounded-lg px-3 font-semibold aria-pressed:bg-ink aria-pressed:text-white">Само проблемите</button>
          <button type="button" aria-pressed={all} onClick={() => setMode("all")}
            className="min-h-12 flex-1 rounded-lg px-3 font-semibold aria-pressed:bg-ink aria-pressed:text-white">Покажи всичко ({events.length})</button>
        </div>}
        {events.length > 0 && <p className="py-2 text-soft">{all ? "Всички отделни записи, без групиране." : "Еднаквите записи са групирани по действие, причина и видим извършител. Часовете са по София. Бутоните са за последния запис."}</p>}
        {!all && recent.length > 0 && <h4 className="py-2 text-lg font-semibold">Последните 24 часа</h4>}
        <EventList key={all ? "all" : "recent"} events={list} onSelect={onSelect} />
        {list.length === 0 && !incomplete && !doubt && (
          <p className="py-2 text-lg">{all ? "Още няма записи." : "В дневника няма проблеми за последните 24 часа."}</p>
        )}
        {!all && old.length > 0 && (
          <>
            <button type="button" aria-expanded={mode === "expanded"} onClick={() => setMode(mode === "expanded" ? "recent" : "expanded")}
              className="flex min-h-12 w-full items-center justify-between gap-2 border-t border-edge text-lg font-semibold text-soft">
              <span>Стари проблеми: <span className="num">{old.length}</span></span>
              <ChevronDown aria-hidden="true" className={`size-5 shrink-0 transition-transform ${mode === "expanded" ? "rotate-180" : ""}`} />
            </button>
            {mode === "expanded" && <EventList events={old} onSelect={onSelect} />}
          </>
        )}
        {!all && unclear > 0 && <p className="py-2 text-soft">С неясен резултат: <span className="num">{unclear}</span>. Те са в „Покажи всичко“.</p>}
        {view.rejected > 0 && <p className="py-2 text-soft">Записи, които не се четат: <span className="num">{view.rejected}</span>.</p>}
      </Fold>
      <Fold part="numbers" title="Лимити и разход" badge={numberGaps.length === 2 ? "не се чете" : numberGaps.length === 1 ? "непълно" : null}>
        {facts.length > 0 && (
          <dl className="grid grid-cols-[1fr_auto] gap-x-6 gap-y-2 py-2 text-lg">
            {facts.map((f) => <div key={f.label} className="contents"><dt className="text-soft">{f.label}</dt><dd className="text-right font-semibold"><Num>{metricText(f.value)}</Num></dd></div>)}
          </dl>
        )}
        {numberGaps.map((g) => <Gap key={g.id} {...g} />)}
      </Fold>
    </>
  );
}
