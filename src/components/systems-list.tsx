"use client";

import { PagedList } from "./paged-list";
import { ChevronDown } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import type { NodeView } from "@/lib/contract";
import { codingStatus, factoryView, type FactoryView } from "@/lib/coding";
import { KIND_LABEL, ageText, blockedInsideText, descendants, isActive, isStale, isUnit, nodeStatusText, scopeText, stateOf } from "@/lib/state";
import { useLive, useTree } from "./live-store";
import { Num } from "./num";
import { StateMark } from "./state-mark";

function Line({ node, blockedInside = 0, factory, suffix }: { suffix?: string; node: NodeView; blockedInside?: number; factory?: FactoryView }) {
  const now = useLive((s) => s.now);
  const coding = factory ?? (node.factory && node.kind === "agent" ? codingStatus(node, now) : undefined);
  const state = coding?.state ?? stateOf(node, now);
  const active = coding?.working ?? isActive(node, now);
  return (
    <>
      <StateMark state={factory?.mark ?? state} active={active} warning={!!(node.issues || node.advisory)} />
      <span className="min-w-0 flex-1 text-lg font-semibold wrap-anywhere">{node.label}
        {suffix && <span className="block font-normal text-soft">{suffix}</span>}
        {node.garageId && <span className="block font-normal text-soft">В гаража</span>}
        {node.mapHidden && <span className="block text-base font-normal text-soft">Скрито само от картата</span>}
        {node.codingType && <span className="block text-base font-normal text-soft">{node.codingType}</span>}
      </span>
      <span className="text-right text-soft">
        {blockedInside > 0 && !factory && <span className="block font-semibold text-blocked">{blockedInsideText(blockedInside)}</span>}
        <span className="block">{coding?.label ?? (state === "ok" && (node.issues || node.advisory) ? "С предупреждения" : nodeStatusText(node, now))}</span>
        {node.observedAt && <span className="block"><Num>{`${state === "unknown" ? "Последно" : "Проверено"} ${ageText(node.observedAt, now)}`}</Num></span>}
      </span>
    </>
  );
}

export function SystemsList() {
  const now = useLive((s) => s.now);
  const tree = useTree();
  const [query, setQuery] = useState("");
  const params = useSearchParams();
  // The map links here with ?filter=mcp. Leaving that address (for example „Списък“ in the navigation) must
  // not keep the old filter and the old result on the screen (QA #254).
  const urlFilter = params.get("filter") === "mcp" ? "mcp" : "all";
  const [filter, setFilter] = useState(urlFilter);
  useEffect(() => { setFilter(urlFilter); setQuery(""); }, [urlFilter]);
  const q = query.trim().toLocaleLowerCase("bg");
  const active = !!q || filter !== "all";
  // A suffix distinguishes homonyms without exposing their registry identifiers or hiding either entry.
  const mcpLabels = useMemo(() => {
    const entries = (tree.children.get("archestra") ?? []).filter(isUnit).toSorted((a, b) => a.id.localeCompare(b.id));
    const labels = new Map<string, string>();
    for (const group of Map.groupBy(entries, n => n.label.trim().toLocaleLowerCase("bg")).values()) {
      group.forEach((n, i) => labels.set(n.id, [group.length > 1 ? `MCP ${i + 1} от ${group.length}` : "MCP",
        scopeText(n.scope), n.toolsCount !== undefined && `Инструменти: ${n.toolsCount}`].filter(Boolean).join(" · ")));
    }
    return labels;
  }, [tree]);
  const matches = (n: NodeView) => {
    if (filter === "hidden") return !!n.mapHidden;
    if (filter === "garage") return !!n.garageId;
    if (filter === "mcp") return isUnit(n);
    if (filter === "all") return true;
    const state = stateOf(n, now);
    if (state === "ok") return filter === (n.issues || n.advisory ? "warning" : "ok");
    return state === "unknown" && n.observedAt && isStale(n.observedAt, now) ? filter === "stale" : state === filter;
  };
  const results = active ? [...tree.byId.values()].filter(n => matches(n) && [n.label, n.gatewayName, n.codingType, n.machine, n.role, mcpLabels.get(n.id)]
    .join(" ").toLocaleLowerCase("bg").includes(q)) : [];
  const garage = filter === "all" && "гараж".includes(q);
  return (
    <div className="max-w-3xl">
      <h1 className="text-4xl font-extrabold tracking-tight sm:text-5xl">Всички системи</h1>
      <p className="mt-2 text-soft">Тук са и скритите от картата системи и фигури.</p>
      <input type="search" aria-label="Търси във всички системи" placeholder="Система, агент, машина или роля"
        className="mt-4 min-h-12 w-full rounded-xl border border-edge bg-white px-3 text-base" value={query} onChange={(e) => setQuery(e.target.value)} />
      <select aria-label="Филтър на системите" className="mt-2 min-h-12 w-full rounded-xl border border-edge bg-white px-3" value={filter} onChange={e => setFilter(e.target.value)}>
        <option value="all">Всички системи и фигури</option><option value="blocked">Проблеми</option>
        <option value="ok">Изправни</option><option value="warning">С предупреждения</option>
        <option value="unknown">Непотвърдени</option><option value="stale">Стари данни</option>
        <option value="stopped">Спрени</option><option value="hidden">Скрити от картата</option>
        <option value="garage">В гаража</option><option value="mcp">MCP сървъри към Archestra</option>
      </select>
      {active && <button type="button" className="min-h-12 font-semibold underline" onClick={() => { setFilter("all"); setQuery(""); }}>Изчисти филтрите</button>}
      {garage && <Link href="/?view=garage" className="mt-2 inline-flex min-h-12 items-center font-semibold underline underline-offset-4">Гараж · паркирани машини</Link>}
      {active && <p role="status" className="mt-3 text-soft">{results.length || garage ? `Намерени: ${results.length + Number(garage)}` : "Няма съвпадения."}</p>}
      {active ? <PagedList key={`${filter}:${q}`} label="Намерени системи" items={results} render={n => <li key={n.id}>
          <Link href={`/?node=${encodeURIComponent(n.id)}`} className="flex min-h-16 items-center gap-4 py-2 hover:underline">
            <Line node={n} suffix={mcpLabels.get(n.id)} factory={factoryView(tree, n, now)} />
          </Link>
        </li>} /> : <ul className="mt-4 divide-y divide-edge border-y border-edge">
        {tree.top.map((node) => {
          const factory = factoryView(tree, node, now);
          const inside = factory?.members.map((m) => m.node) ?? descendants(tree, node.id);
          const blocked = inside.filter((n) => stateOf(n, now) === "blocked").length;
          return (
            <li key={node.id}>
              <details name="system" className="group">
                <summary className="flex min-h-16 list-none items-center gap-4 py-2 [&::-webkit-details-marker]:hidden">
                  <Line node={node} factory={factory} blockedInside={blocked} />
                  <ChevronDown aria-hidden="true" className="size-5 shrink-0 text-soft transition-transform group-open:rotate-180" />
                </summary>
                <div className="pb-6 pl-8">
                  {node.about && <p className="text-lg text-soft">{node.about}</p>}
                  <PagedList items={inside} label={`В ${node.label}`} render={child => (
                      <li key={child.id}>
                        <Link href={`/?node=${encodeURIComponent(child.id)}`} className="flex min-h-14 items-center gap-4 py-2 hover:underline" title={KIND_LABEL[child.kind][0]}>
                          <Line node={child} suffix={mcpLabels.get(child.id)} />
                        </Link>
                      </li>
                    )} />
                  <Link href={`/?node=${encodeURIComponent(node.id)}`} className="mt-2 inline-flex min-h-12 items-center font-semibold underline underline-offset-4">
                    {factory ? `Агенти: ${node.label}` : node.mapHidden || node.id === "vault" ? `Подробности: ${node.label}` : `Покажи ${node.label} на картата`}
                  </Link>
                </div>
              </details>
            </li>
          );
        })}
      </ul>}
    </div>
  );
}
