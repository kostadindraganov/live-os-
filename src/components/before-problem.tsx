"use client";

import { type LucideIcon, Rocket, RotateCw, Settings2 } from "lucide-react";
import { useState } from "react";
import { type History, TURN_LABEL, type Turn, before } from "@/lib/before";
import type { NodeView } from "@/lib/contract";
import { useLive, usePolling, useTree } from "./live-store";
import { Num } from "./num";
import { Tile } from "./tile";

const SIGN: Record<Turn["what"], [LucideIcon, string]> = { deploy: [Rocket, "#a53fb8"], restart: [RotateCw, "#2485c4"], config: [Settings2, "#7c55c7"] };
const clock = new Intl.DateTimeFormat("bg-BG", { timeZone: "Europe/Sofia", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** How long before the problem. A change that was only seen between two looks may also have come together with it. */
function lead(turn: Turn, since: string): string {
  const minutes = Math.round((Date.parse(since) - Date.parse(turn.at)) / 60_000);
  return minutes < 1 ? "около същото време" : minutes < 60 ? `${minutes} мин преди проблема` : `${Math.floor(minutes / 60)} ч ${minutes % 60} мин преди проблема`;
}

/** Shown only under a problem. It puts facts next to each other in time and names no cause. */
export function BeforeProblem({ node, onSelect }: { node: NodeView; onSelect: (id: string) => void }) {
  const now = useLive((s) => s.now);
  const tree = useTree();
  const [history, setHistory] = useState<History | null | undefined>();
  usePolling<{ history: History | null }>("/api/history", (next) => { if (next) setHistory(next.history); }, true);
  if (!history) return null; // still loading, or an older collector: nothing may be said
  const found = before(node, tree, history, now);
  if (!found) return null;
  const { turns, blind, short } = found;
  return (
    <section className="mt-6" data-before={turns.length} aria-labelledby="before-title">
      <h3 id="before-title" className="text-xl font-bold">Какво се промени преди това</h3>
      {turns.length > 0 && <ul className="mt-1 divide-y divide-edge">
        {turns.slice(0, 5).map((t) => {
          const [Icon, color] = SIGN[t.what];
          const where = tree.byId.get(t.nodeId);
          return (
            <li key={`${t.nodeId}${t.what}${t.at}`} data-turn={t.what} className="flex items-start gap-4 py-3">
              <Tile Icon={Icon} color={color} />
              <div className="min-w-0">
                <p className="text-lg font-semibold break-words">{TURN_LABEL[t.what]}{where && where.id !== node.id && <> на <button type="button" onClick={() => onSelect(where.id)} className="-my-3 inline-flex min-h-12 min-w-12 items-center underline underline-offset-4">{where.label}</button></>}</p>
                <p className="text-soft"><Num>{`${clock.format(Date.parse(t.at))}, ${lead(t, node.problemSince!)}`}</Num></p>
              </div>
            </li>
          );
        })}
      </ul>}
      <p className="mt-1 text-soft">
        {turns.length > 0 ? "Съвпада по време. Не е доказано, че това е причината."
          : blind ? "За тази част не следим версии, рестарти и настройки."
          : "Не видяхме нова версия, рестарт или промяна на настройки в двата часа преди проблема."}
        {turns.length > 0 && blind && " За самата част не следим версии, рестарти и настройки."}
        {short && !blind && " Историята още не покрива целия период."}
      </p>
    </section>
  );
}
