"use client";

import { Bot, ChevronRight, Search, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { factoryView, type FactoryView } from "@/lib/coding";
import type { NodeView } from "@/lib/contract";
import { MAX_PEGS, glazeOf } from "./miniature";
import { useLive, useTree } from "./live-store";
import { ProblemActions } from "./problem-actions";
import { StateMark } from "./state-mark";
import { Tile } from "./tile";

type Select = (id: string | null) => void;

/** Highlight the same twelve workers as the map. Never hide a fault behind a type, a limit or another tap. */
function Roster({ view, select }: { view: FactoryView; select: Select }) {
  const figures = new Set(view.members.slice(0, MAX_PEGS));
  const priority = view.members.filter((m) => m.priority);
  const types = Map.groupBy(view.members.filter((m) => !m.priority), (m) => m.node.codingType ?? "Други");
  const rows = (members: FactoryView["members"], showType = false) => (
    <ul className="divide-y divide-edge">{members.map((m) => {
      const { node, label, state, working } = m;
      return <li key={node.id}>
        <button type="button" data-coding-agent={node.id} data-coding-type={node.codingType} onClick={() => select(node.id)}
          className="-mx-2 flex min-h-14 w-[calc(100%+1rem)] items-center gap-3 rounded-xl px-2 py-2 text-left hover:bg-hollow focus-visible:bg-hollow">
          {figures.has(m) && <span className="hidden sm:block" data-figure=""><Tile Icon={Bot} className="size-10" color={glazeOf(view.node.id)} /></span>}
          <span className="min-w-0 flex-1">
            <span className="block font-bold wrap-anywhere">{node.label}</span>
            <span className={`flex items-center gap-1.5 ${state === "blocked" ? "font-semibold text-blocked-deep" : working ? "text-cobalt" : "text-soft"}`}>
              <StateMark state={state} active={working} className="size-4" />{label}
              {showType && <span className="font-normal text-soft wrap-anywhere">· {node.codingType}</span>}
            </span>
          </span>
          <ChevronRight aria-hidden="true" className="size-5 shrink-0 text-soft" />
        </button>
        {state === "blocked" && <div className="not-has-[button,p]:h-px"><ProblemActions row kind="node" id={node.id} label={node.label} /></div>}
      </li>;
    })}</ul>
  );
  return <>
    {priority.length > 0 && <div className="mt-2">{rows(priority, true)}</div>}
    {[...types].map(([type, members]) => <div key={type} className="mt-4">
      <h4 className="border-b border-edge pb-1 font-bold wrap-anywhere">{type} <span className="font-normal text-soft">
        {priority.some((m) => m.node.codingType === type) && "· още "}<span className="num">{members.length}</span>
      </span></h4>
      {rows(members)}
    </div>)}
  </>;
}

/** A building opens just its roster. The filter searches all working buildings and the unassigned queue in one panel. */
export function CodingPanel({ node, select }: { node?: NodeView; select: Select }) {
  const tree = useTree();
  const now = useLive((s) => s.now);
  const links = useLive((s) => s.status.links);
  const title = useRef<HTMLHeadingElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [search, setSearch] = useState("");
  const query = search.trim().toLocaleLowerCase("bg");
  const groups = (node ? [node] : tree.top).flatMap((n) => {
    const view = factoryView(tree, n, now);
    if (!view || (!node && view.state === "stopped")) return [];
    const members = view.members.filter(({ node: agent }) =>
      `${n.label} ${n.about ?? ""} ${agent.codingType} ${agent.label}`.toLocaleLowerCase("bg").includes(query));
    return members.length || !query ? [{ ...view, members }] : [];
  }).sort((a, b) => (a.members[0]?.rank ?? 4) - (b.members[0]?.rank ?? 4) || (b.members[0]?.at ?? 0) - (a.members[0]?.at ?? 0));
  const matches = groups.reduce((n, group) => n + group.members.length, 0);
  const linked = node && links.some((l) => l.to === node.id && l.from === "archestra");

  useEffect(() => {
    title.current?.focus({ preventScroll: true });
    if (matchMedia("(max-width: 63.99rem)").matches) window.scrollTo(0, 0);
    else if (title.current && title.current.getBoundingClientRect().top < 0) title.current.scrollIntoView({ block: "nearest" });
  }, []);

  return <section aria-labelledby="node-title" className="reveal sheet p-4 sm:p-6" data-testid="coding-panel">
    <div className="flex items-start justify-between gap-2">
      <h2 id="node-title" tabIndex={-1} ref={title} className="scroll-mt-24 text-2xl leading-tight font-bold wrap-anywhere outline-none">
        {node?.label ?? "Кодиращи агенти"}
      </h2>
      <button type="button" className="-mt-2 -mr-2 grid size-12 shrink-0 place-items-center rounded-full hover:bg-hollow" aria-label="Затвори" onClick={() => select(null)}>
        <X aria-hidden="true" />
      </button>
    </div>
    {node?.about && <p className="text-soft">{node.about}</p>}
    {linked && <button type="button" onClick={() => select("archestra")} className="min-h-11 font-semibold underline underline-offset-4">Връзка с Archestra</button>}
    <div className="mt-3 flex min-h-12 items-center gap-2 rounded-xl border border-edge pl-3 focus-within:border-ink">
      <Search className="size-5 shrink-0 text-soft" aria-hidden="true" />
      <input ref={field} type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Търси по име или тип"
        aria-label="Търси кодиращ агент" className="min-h-12 min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-soft [&::-webkit-search-cancel-button]:hidden" />
      {search && <button type="button" className="grid size-11 place-items-center" onClick={() => { setSearch(""); field.current?.focus(); }} aria-label="Изчисти търсенето"><X aria-hidden="true" className="size-5" /></button>}
    </div>
    <p className="mt-2 text-soft empty:hidden" role="status">{query ? matches ? `Намерени: ${matches}` : "Няма съвпадения." : !matches ? "Няма отчетени агенти." : null}</p>
    {groups.map((view) => <div key={view.node.id} data-roster={view.node.factory} className="mt-4">
      <h3 className={node ? "sr-only" : "text-xl font-bold"}>{node ? "Кодиращи агенти" :
        <button type="button" onClick={() => select(view.node.id)} className="flex min-h-11 w-full items-center justify-between gap-2 hover:underline">
          {view.node.label}<ChevronRight aria-hidden="true" className="size-5" />
        </button>}</h3>
      <p className="flex items-center gap-2 font-semibold tabular-nums"><StateMark state={view.mark} active={view.working} />
        {view.problems ? view.label : `${view.label} · Агенти: ${view.total}`}
      </p>
      {view.node.power === "running" && view.members.every((m) => m.state === "unknown") &&
        <p className="text-soft">Машината работи. Няма данни за агентите.</p>}
      <Roster view={view} select={select} />
    </div>)}
  </section>;
}
