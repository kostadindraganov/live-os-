"use client";

import {
  Archive, Blocks, Bot, Bug, Calculator, ChartColumn, ChevronRight, CodeXml, Database, FilePenLine, Handshake,
  Headset, Languages, ListChecks, Megaphone, Network, PenLine, PenTool, Plug, RadioTower, Scale, Search, Server,
  ShieldCheck, Workflow, X, type LucideIcon,
} from "lucide-react";
import { useRef, useState } from "react";
import { Tile, PROBLEM } from "./tile";
import { useWeek, WeekLine } from "./agent-week";
import type { NodeView } from "@/lib/contract";
import { isActive, nodeStatusText, stateOf } from "@/lib/state";

// Pictograms, not an inferred job description. Only the source supplies a role label.
const roles: [RegExp, LucideIcon][] = [
  [/orchestrat|jarvis|координат|оркестрат/i, Workflow], [/plan|план/i, ListChecks], [/architect|архитект/i, Blocks],
  [/research|scout|изслед|търсене/i, Search], [/analyst|анализ/i, ChartColumn], [/data|sql|данни/i, Database],
  [/devops|infra|sysadmin|инфра/i, Server], [/developer|coding|coder|разработ|програм/i, CodeXml], [/qa\b|test|тест/i, Bug],
  [/security|audit|сигурност|одит/i, ShieldCheck], [/integration|интеграц/i, Plug], [/design|дизайн/i, PenTool],
  [/writer|author|автор/i, PenLine], [/editor|review|редакт/i, FilePenLine], [/translat|език|превод/i, Languages],
  [/marketing|маркетинг/i, Megaphone], [/sale|продаж/i, Handshake], [/support|поддръж/i, Headset],
  [/financ|account|финанс/i, Calculator], [/legal|law|право/i, Scale], [/monitor|watch|наблюд/i, RadioTower],
  [/network|мреж/i, Network], [/archiv|backup|архив/i, Archive],
];
export const roleIcon = (role: string) => roles.find(([match]) => match.test(role))?.[1] ?? Bot;
/** The worst are first, so five are enough at a glance. */
const PAGE = 5;
export function AgentRoster({ agents, now, onSelect }: { agents: NodeView[]; now: number; onSelect: (id: string) => void }) {
  const week = useWeek();
  const [compare, setCompare] = useState(false);
  const byAgent = new Map(week?.agents.map((row) => [row.nodeId, row]));
  const [search, setSearch] = useState("");
  const [limit, setLimit] = useState(PAGE);
  const results = useRef<HTMLUListElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const q = search.trim().toLocaleLowerCase("bg");
  const filtered = agents.filter((n) => (!compare || !week || (byAgent.get(n.id)?.runs ?? 0) > 0) && `${n.label} ${n.role ?? ""}`.toLocaleLowerCase("bg").includes(q))
    .toSorted((a, b) => Number(stateOf(b, now) === "blocked") - Number(stateOf(a, now) === "blocked") ||
      Number(stateOf(a, now) === "stopped") - Number(stateOf(b, now) === "stopped") || a.label.localeCompare(b.label, "bg", { numeric: true }));
  const shown = filtered.slice(0, limit);
  const clear = () => { setSearch(""); setLimit(PAGE); field.current?.focus(); };
  const more = () => {
    setLimit(Infinity);
    requestAnimationFrame(() => results.current?.querySelectorAll("button")[limit]?.focus());
  };
  return <section aria-labelledby="agents-title" className="mt-6" data-testid="agents">
    <div className="flex items-baseline justify-between gap-2">
      <h3 id="agents-title" className="text-xl font-bold">Агенти</h3>
      {!!agents.length && <span aria-live="polite" className="text-soft tabular-nums">{shown.length} от {filtered.length}</span>}
    </div>
    {!agents.length ? <p className="mt-2 text-soft">Списъкът с агенти не се чете.</p> : <>
      {agents.length > 8 && <div className="mt-3 flex items-center gap-2 rounded-xl border border-edge bg-white pl-3 focus-within:border-ink">
        <Search aria-hidden="true" className="size-5 shrink-0 text-soft" />
        <input ref={field} value={search} aria-label="Търси по име или роля" placeholder="Търси по име или роля" className="min-h-12 min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-soft"
          onChange={(event) => { setSearch(event.target.value); setLimit(PAGE); }} />
        {search && <button aria-label="Изчисти търсенето" type="button" className="grid size-12 shrink-0 place-items-center rounded-xl" onClick={clear}><X aria-hidden="true" className="size-5" /></button>}
      </div>}
      {!shown.length && <p className="mt-4 text-soft">{!q && compare && week ? "Няма агенти с отчетено изпълнение за периода." : "Няма съвпадения."}</p>}
      {week && <label className="mt-2 flex min-h-12 cursor-pointer items-center gap-3">
        <input type="checkbox" checked={compare} onChange={(e) => { setCompare(e.target.checked); setLimit(PAGE); }} className="size-5" />
        <span>Работа за 7 дни · само с изпълнения{week.complete ? "" : " · частични данни"}</span>
      </label>}
      <ul ref={results} className="mt-2 divide-y divide-edge">
        {shown.map((agent) => {
          const Icon = roleIcon(agent.role ?? "");
          const record = byAgent.get(agent.id);
          const active = isActive(agent, now);
          const state = stateOf(agent, now);
          const color = state === "blocked" ? PROBLEM : active ? "#1746c8" : "#8545a4";
          return <li key={agent.id}>
            <button type="button" onClick={() => onSelect(agent.id)} data-agent={agent.id}
              className="group -mx-2 flex min-h-16 w-[calc(100%+1rem)] items-center gap-3 rounded-xl px-2 py-2 text-left hover:bg-hollow focus-visible:bg-hollow">
              <Tile Icon={Icon} color={color} className="size-10" />
              <span className="min-w-0 flex-1">
                <span className="block font-bold wrap-anywhere">{agent.label}</span>
                <span className={`block text-base leading-tight ${state === "blocked" ? "font-semibold text-blocked-deep" : active ? "font-semibold text-ink" : "text-soft"}`}>
                  {!active && state === "ok" && agent.catalogOnly && nodeStatusText(agent, now) !== "В покой" ? "Наличен" : nodeStatusText(agent, now)}
                </span>
                {week && compare && record && <WeekLine row={record} />}
              </span>
              <ChevronRight aria-hidden="true" className="size-5 shrink-0 text-soft motion-safe:transition-transform motion-safe:group-hover:translate-x-0.5" />
            </button>
          </li>;
        })}
      </ul>
      {filtered.length > shown.length && <button type="button" onClick={more}
        className="mt-2 min-h-12 w-full rounded-xl border border-edge bg-white px-4 font-bold hover:border-ink">Покажи още {filtered.length - shown.length}</button>}
    </>}
  </section>;
}
