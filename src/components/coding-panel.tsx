"use client";

import { ArrowLeft, Bot, ChevronRight, Search, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { factoryView, type FactoryView } from "@/lib/coding";
import { isStale } from "@/lib/state";
import type { NodeView } from "@/lib/contract";
import { MAX_PEGS, glazeOf } from "./miniature";
import { useLive, useTree } from "./live-store";
import { ProblemActions } from "./problem-actions";
import { StateMark } from "./state-mark";
import { Tile } from "./tile";

type Select = (id: string | null) => void;

/** Highlight the same twelve workers as the map. Never hide a fault behind a type, a limit or another tap. */
function Roster({ view, select }: { view: FactoryView; select: Select }) {
  const figures = new Set(view.members.filter((m) => !m.node.mapHidden).slice(0, MAX_PEGS));
  const priority = view.members.filter((m) => m.priority);
  const types = Map.groupBy(view.members.filter((m) => !m.priority), (m) => m.node.codingType ?? "Други");
  const rows = (members: FactoryView["members"]) => (
    <ul className="divide-y divide-edge">{members.map((m) => {
      const { node, label, state, working } = m;
      return <li key={node.id}>
        <button type="button" data-coding-agent={node.id} data-coding-type={node.codingType} onClick={() => select(node.id)}
          className="-mx-2 flex min-h-14 w-[calc(100%+1rem)] items-center gap-3 rounded-xl px-2 py-2 text-left hover:bg-hollow focus-visible:bg-hollow">
          {figures.has(m) && <span className="hidden sm:block" data-figure=""><Tile Icon={Bot} className="size-10" color={glazeOf(view.node.id)} /></span>}
          <span className="min-w-0 flex-1">
            <span className="block font-bold wrap-anywhere">{node.label}</span>
            <span className={`flex flex-wrap items-center gap-1.5 ${state === "blocked" ? "font-semibold text-blocked-deep" : working ? "text-cobalt" : "text-soft"}`}>
              <StateMark state={state} active={working} className="size-4" />{label}
              <span className="rounded-md bg-hollow px-1.5 text-base font-semibold text-soft wrap-anywhere">{node.codingType ?? "Не се чете"}</span>
            </span>
          </span>
          <ChevronRight aria-hidden="true" className="size-5 shrink-0 text-soft" />
        </button>
        {state === "blocked" && <div className="not-has-[button,p]:h-px"><ProblemActions row kind="node" id={node.id} label={node.label} /></div>}
      </li>;
    })}</ul>
  );
  if (view.node.factory === "unassigned") {
    // Sorted members feed insertion order: a machine with a problem is itself first.
    const machines = Map.groupBy(view.members, (m) => m.node.machine?.toLowerCase() ?? "");
    return [...machines].map(([machine, members]) => <section key={machine} className="mt-4" data-machine={machine}>
      <h4 className="flex items-center justify-between gap-2 border-b border-edge pb-1 text-lg font-bold wrap-anywhere">
        {members[0]?.node.machine ?? "Машина: Не се чете"}<span className="num font-normal text-soft">{members.length}</span>
      </h4>
      {rows(members)}
    </section>);
  }
  return <>
    {priority.length > 0 && <div className="mt-2">{rows(priority)}</div>}
    {[...types].map(([type, members]) => <div key={type} className="mt-4">
      <h4 className="border-b border-edge pb-1 font-bold wrap-anywhere">{type} <span className="font-normal text-soft">
        {priority.some((m) => m.node.codingType === type) && "· още "}<span className="num">{members.length}</span>
      </span></h4>
      {rows(members)}
    </div>)}
  </>;
}

/** A building opens just its roster. The filter includes parked and hidden factories too. */
export function CodingPanel({ node, select }: { node?: NodeView; select: Select }) {
  const tree = useTree();
  const now = useLive((s) => s.now);
  const links = useLive((s) => s.status.links);
  const title = useRef<HTMLHeadingElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [search, setSearch] = useState("");
  const query = search.trim().toLocaleLowerCase("bg");
  const machine = node?.kind === "host" && node.parentId === "factory/unassigned";
  // A search started from the shared icon also finds workers in hidden factories, without counting them on the icon.
  const all = !node || (node.factory === "unassigned" && !!query);
  const sources = all ? tree.top : machine ? tree.top.filter((n) => n.factory === "unassigned") : [node];
  const groups = sources.flatMap((n) => {
    const view = factoryView(tree, n, now);
    if (!view) return [];
    const members = view.members.filter(({ node: agent }) => (!machine || agent.garageId === node.id) &&
      [n.label, n.about, agent.codingType, agent.label, agent.gatewayName, agent.machine].join(" ").toLocaleLowerCase("bg").includes(query));
    return members.length || !query ? [{ ...view, members }] : [];
  }).sort((a, b) => (a.members[0]?.rank ?? 4) - (b.members[0]?.rank ?? 4) || (b.members[0]?.at ?? 0) - (a.members[0]?.at ?? 0));
  const matches = groups.reduce((n, group) => n + group.members.length, 0);
  // The shared building is scoped to unassigned workers. The roster (unlike icons) also covers hidden and parked workers.
  const shared = !query && node?.factory === "unassigned";
  const inFactories = shared ? tree.top.reduce((sum, parent) => sum + (parent.factory && parent.factory !== "unassigned"
    ? (tree.children.get(parent.id) ?? []).filter((n) => n.kind === "agent").length : 0), 0) : 0;
  const hidden = shared ? groups[0]?.members.filter((m) => m.node.mapHidden).length : 0;
  const linked = node && links.some((l) => l.to === node.id && l.from === "archestra");

  useEffect(() => {
    title.current?.focus({ preventScroll: true });
    // The sticky heading can be visible even when the first workers are above the viewport.
    const panel = title.current?.closest("section");
    if (matchMedia("(max-width: 63.99rem)").matches) window.scrollTo(0, 0);
    else if (panel && panel.getBoundingClientRect().top < 0) panel.scrollIntoView({ block: "start" });
  }, []);

  return <section aria-labelledby="node-title" className="coding-screen reveal sheet p-4 sm:p-6" data-testid="coding-panel">
    <button type="button" className="coding-back -mt-2 flex min-h-11 items-center gap-2 font-semibold lg:hidden" onClick={() => select(null)}>
      <ArrowLeft aria-hidden="true" className="size-5" />Назад
    </button>
    <div className="flex items-start justify-between gap-2 bg-white py-2 lg:sticky lg:top-0 lg:z-10">
      <h2 id="node-title" tabIndex={-1} ref={title} className="scroll-mt-24 text-2xl leading-tight font-bold wrap-anywhere outline-none">
        {node?.label ?? "Кодиращи агенти"}
      </h2>
      <button type="button" className="-mt-2 -mr-2 grid size-12 shrink-0 place-items-center rounded-full hover:bg-hollow" aria-label="Затвори" onClick={() => select(null)}>
        <X aria-hidden="true" />
      </button>
    </div>
    {node?.about && <p className="text-soft">{node.about}</p>}
    {shared && <div className="mt-3 rounded-xl bg-hollow p-3 tabular-nums" data-coder-totals>
      <strong>Общо кодери: {inFactories + matches}</strong>
      <p>Във фабриките: {inFactories} · Извън тях: {matches}</p>
      <p className="text-base text-soft">Разпознати в Archestra, включително скритите и спрени агенти.</p>
      {!!hidden && <p>Скрити от общата икона: {hidden}</p>}
    </div>}
    {node?.factory === "unassigned" && <button type="button" className="min-h-11 font-semibold underline underline-offset-4"
      onClick={() => window.history.pushState(null, "", "/?view=coding")}>Всички кодиращи агенти</button>}
    {linked && node?.factory !== "unassigned" && <button type="button" onClick={() => select("archestra")} className="min-h-11 font-semibold underline underline-offset-4">Връзка с Archestra</button>}
    {(matches > 0 || !!search) && <div className="mt-3 flex min-h-12 items-center gap-2 rounded-xl border border-edge pl-3 focus-within:border-ink">
      <Search className="size-5 shrink-0 text-soft" aria-hidden="true" />
      <input ref={field} type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Име, машина или тип"
        aria-label="Търси кодиращ агент" className="min-h-12 min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-soft [&::-webkit-search-cancel-button]:hidden" />
      {search && <button type="button" className="grid size-11 place-items-center" onClick={() => { setSearch(""); field.current?.focus(); }} aria-label="Изчисти търсенето"><X aria-hidden="true" className="size-5" /></button>}
    </div>}
    <p className="mt-2 text-soft empty:hidden" role="status">{query ? matches ? `Намерени: ${matches}` : "Няма съвпадения." : shared && !matches ? "Няма разпознати кодери извън фабриките." : !matches ? "Няма отчетени агенти." : null}</p>
    {groups.map((view) => <div key={view.node.id} data-roster={view.node.factory} className="mt-4">
      <h3 className={all ? "text-xl font-bold" : "sr-only"}>{!all ? "Кодиращи агенти" :
        <button type="button" onClick={() => select(view.node.id)} className="flex min-h-11 w-full items-center justify-between gap-2 hover:underline">
          {view.node.label}<ChevronRight aria-hidden="true" className="size-5" />
        </button>}</h3>
      {view.node.factory === "unassigned" ? !!view.members.length && <p className="font-semibold tabular-nums">
        Извън фабриките: {view.members.length} · {view.members.filter((m) => m.working).length} работят
        <span className="block font-normal text-soft">Непотвърден произход · по етикетите в Archestra</span>
      </p> : <>
        <p className="flex items-center gap-2 font-semibold tabular-nums"><StateMark state={view.mark} active={view.working} />
          {view.problems || !view.total ? view.label : `${view.label} · Агенти: ${view.total}`}
        </p>
        {view.node.power && view.node.observedAt && !isStale(view.node.observedAt, now) && <p className="text-soft">
          {view.node.power === "running" ? "Машината работи." : view.node.power === "stopped" ? "Машината е спряна." : "Машината не е потвърдена от Proxmox."}
        </p>}
        {!query && view.total > 0 && <p className="text-soft">Работят сега: {view.activeCount}. Агенти с непотвърдено състояние: {view.members.filter((m) => m.state === "unknown").length}.</p>}
      </>}
      <Roster view={view} select={select} />
    </div>)}
  </section>;
}
