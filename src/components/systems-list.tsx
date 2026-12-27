"use client";

import { ChevronDown } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import type { NodeView } from "@/lib/contract";
import { codingStatus, factoryView, type FactoryView } from "@/lib/coding";
import { ACTIVE_LABEL, KIND_LABEL, STATE_LABEL, ageText, blockedInsideText, descendants, isActive, stateOf } from "@/lib/state";
import { useLive, useTree } from "./live-store";
import { Num } from "./num";
import { StateMark } from "./state-mark";

function Line({ node, blockedInside = 0, factory }: { node: NodeView; blockedInside?: number; factory?: FactoryView }) {
  const now = useLive((s) => s.now);
  const coding = factory ?? (node.factory && node.kind === "agent" ? codingStatus(node, now) : undefined);
  const state = coding?.state ?? stateOf(node, now);
  const active = coding?.working ?? isActive(node, now);
  return (
    <>
      <StateMark state={factory?.mark ?? state} active={active} />
      <span className="min-w-0 flex-1 text-lg font-semibold wrap-anywhere">{node.label}
        {node.mapHidden && <span className="block text-base font-normal text-soft">Скрито само от картата</span>}
        {node.codingType && <span className="block text-base font-normal text-soft">{node.codingType}</span>}
      </span>
      <span className="text-right text-soft">
        {blockedInside > 0 && !factory && <span className="block font-semibold text-blocked">{blockedInsideText(blockedInside)}</span>}
        <span className="block">{coding?.label ?? (active ? ACTIVE_LABEL : STATE_LABEL[state])}</span>
        {node.observedAt && <span className="block"><Num>{`${state === "unknown" ? "Последно" : "Проверено"} ${ageText(node.observedAt, now)}`}</Num></span>}
      </span>
    </>
  );
}

export function SystemsList() {
  const now = useLive((s) => s.now);
  const tree = useTree();
  const [query, setQuery] = useState("");
  const q = query.trim().toLocaleLowerCase("bg");
  const results = q ? [...tree.byId.values()].filter((n) => [n.label, n.gatewayName, n.codingType, n.machine, n.role]
    .join(" ").toLocaleLowerCase("bg").includes(q)) : [];
  const garage = "гараж".includes(q);
  return (
    <div className="max-w-3xl">
      <h1 className="text-4xl font-extrabold tracking-tight sm:text-5xl">Всички системи</h1>
      <p className="mt-2 text-soft">Тук са и скритите от картата системи и фигури.</p>
      <input type="search" aria-label="Търси във всички системи" placeholder="Система, агент, машина или роля"
        className="mt-4 min-h-12 w-full rounded-xl border border-edge bg-white px-3 text-base" value={query} onChange={(e) => setQuery(e.target.value)} />
      {garage && <Link href="/?view=garage" className="mt-2 inline-flex min-h-12 items-center font-semibold underline underline-offset-4">Гараж · паркирани машини</Link>}
      {q && <p role="status" className="mt-3 text-soft">{results.length || garage ? `Намерени: ${results.length + Number(garage)}` : "Няма съвпадения."}</p>}
      <ul className="mt-4 divide-y divide-edge border-y border-edge">
        {q ? results.map((n) => <li key={n.id}>
          <Link href={`/?node=${encodeURIComponent(n.id)}`} className="flex min-h-16 items-center gap-4 py-2 hover:underline">
            <Line node={n} factory={factoryView(tree, n, now)} />
          </Link>
        </li>) : tree.top.map((node) => {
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
                  <ul className="mt-2 divide-y divide-edge">
                    {inside.map((child) => (
                      <li key={child.id}>
                        <Link href={`/?node=${encodeURIComponent(child.id)}`} className="flex min-h-14 items-center gap-4 py-2 hover:underline" title={KIND_LABEL[child.kind][0]}>
                          <Line node={child} />
                        </Link>
                      </li>
                    ))}
                  </ul>
                  <Link href={`/?node=${encodeURIComponent(node.id)}`} className="mt-2 inline-flex min-h-12 items-center font-semibold underline underline-offset-4">
                    {factory ? `Агенти: ${node.label}` : node.mapHidden || node.id === "vault" ? `Подробности: ${node.label}` : `Покажи ${node.label} на картата`}
                  </Link>
                </div>
              </details>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
