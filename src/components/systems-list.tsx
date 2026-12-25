"use client";

import { ChevronDown } from "lucide-react";
import Link from "next/link";
import type { NodeView } from "@/lib/contract";
import { ACTIVE_LABEL, KIND_LABEL, STATE_LABEL, ageText, blockedInsideText, descendants, isActive, stateOf } from "@/lib/state";
import { useLive, useTree } from "./live-store";
import { Num } from "./num";
import { NodeIcon } from "./tile";

function Line({ node, blockedInside = 0 }: { node: NodeView; blockedInside?: number }) {
  const now = useLive((s) => s.now);
  const state = stateOf(node, now);
  const active = isActive(node, now);
  return (
    <>
      <NodeIcon node={node} state={state} active={active} />
      <span className="min-w-0 flex-1 sm:flex sm:items-center sm:gap-4">
      <span className="block min-w-0 flex-1 text-lg font-semibold break-words">{node.label}</span>
      <span className="block text-soft sm:text-right">
        {blockedInside > 0 && <span className="block font-semibold text-blocked">{blockedInsideText(blockedInside)}</span>}
        <span className="block">{active ? ACTIVE_LABEL : STATE_LABEL[state]}</span>
        {node.observedAt && <span className="block"><Num>{`${state === "unknown" ? "Последно" : "Проверено"} ${ageText(node.observedAt, now)}`}</Num></span>}
      </span>
      </span>
    </>
  );
}

export function SystemsList() {
  const now = useLive((s) => s.now);
  const tree = useTree();
  return (
    <div className="max-w-3xl">
      <h1 className="text-4xl font-extrabold tracking-tight sm:text-5xl">Всички системи</h1>
      <ul className="mt-6 sheet divide-y divide-edge px-4 sm:px-6">
        {tree.top.map((node) => {
          const inside = descendants(tree, node.id);
          const blocked = inside.filter((n) => stateOf(n, now) === "blocked").length;
          return (
            <li key={node.id}>
              <details name="system" className="group">
                <summary className="flex min-h-16 list-none items-center gap-4 py-2 [&::-webkit-details-marker]:hidden">
                  <Line node={node} blockedInside={blocked} />
                  <ChevronDown aria-hidden="true" className="size-5 shrink-0 text-soft transition-transform group-open:rotate-180" />
                </summary>
                <div className="pb-6 sm:pl-8">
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
                  <Link href={`/?node=${encodeURIComponent(node.id)}`} className="btn btn-plain mt-4">
                    Покажи {node.label} на картата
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
