"use client";

import { ChevronDown } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import type { NodeView } from "@/lib/contract";
import { runText, scriptsOf, untilText } from "@/lib/scripts";
import { ageText, doubtAbout, stateOf } from "@/lib/state";
import { PILL } from "./channel-level";
import { useLive, useTree } from "./live-store";
import { Num } from "./num";
import { ProblemActions } from "./problem-actions";
import { StateTile } from "./tile";

function Script({ node }: { node: NodeView }) {
  const now = useLive((s) => s.now);
  const { byId } = useTree();
  const state = stateOf(node, now);
  const facts: [string, string | undefined][] = [
    ["Последно пускане", node.lastUsedAt && ageText(node.lastUsedAt, now)],
    ["Следващо пускане", node.nextRunAt && state !== "unknown" ? untilText(node.nextRunAt, now) : undefined],
    ["Код от последното пускане", node.exitCode?.toString()],
    ["Проверено", node.observedAt ? ageText(node.observedAt, now) : undefined],
    ["Къде", node.parentId ? byId.get(node.parentId)?.label : undefined],
  ];
  return (
    <li>
      <details name="script" className="group/row" data-script={node.id} data-state={state}>
        <summary className="flex min-h-16 list-none items-center gap-3 py-3 [&::-webkit-details-marker]:hidden">
          <StateTile state={state} minor={node.issues > 0} />
          <span className="min-w-0 flex-1">
            <span className="block text-lg font-semibold break-words">{node.label}</span>
            <span className="mt-1 flex flex-wrap items-center justify-between gap-x-3">
              <span className={`rounded-full px-3 font-semibold ${PILL[state === "blocked" ? "red" : state !== "ok" ? "grey" : node.issues > 0 ? "yellow" : "green"]}`}><Num>{runText(node, now)}</Num></span>
              {node.lastUsedAt && <span className="text-soft"><Num>{ageText(node.lastUsedAt, now)}</Num></span>}
            </span>
          </span>
          <ChevronDown aria-hidden="true" className="size-5 shrink-0 text-soft transition-transform group-open/row:rotate-180" />
        </summary>
        <div className="pb-6 text-lg sm:pl-14">
          {state === "blocked" && <p className="rounded-lg bg-blocked-wash px-4 py-4">{node.blockedReason ?? "Не е посочена причина."}</p>}
          {(state === "blocked" || (state === "ok" && node.issues > 0)) && <ProblemActions kind="node" id={node.id} label={node.label} row active={state === "blocked"} />}
          {node.about && <p className="mt-2 text-soft">{node.about}</p>}
          <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-6 gap-y-1">
            {facts.map(([name, value]) => value && (
              <div key={name} className="contents">
                <dt className="text-soft">{name}</dt>
                <dd className="text-right font-semibold"><Num>{value}</Num></dd>
              </div>
            ))}
          </dl>
          <Link href={`/?node=${encodeURIComponent(node.id)}`} className="mt-2 inline-flex min-h-12 items-center font-semibold underline underline-offset-4">
            Покажи на картата
          </Link>
        </div>
      </details>
    </li>
  );
}

/** Every script the sources report, those that need attention first. */
export function ScriptInventory() {
  const nodes = useLive((s) => s.status.nodes);
  const source = useLive((s) => s.status.source);
  const online = useLive((s) => s.online);
  const now = useLive((s) => s.now);
  const [query, setQuery] = useState("");
  const q = query.trim().toLocaleLowerCase("bg");
  const scripts = nodes.filter(n => n.kind === "script");
  const { trouble, fine } = scriptsOf(q ? scripts.filter(n => [n.label, n.about].join(" ").toLocaleLowerCase("bg").includes(q)) : scripts, now);
  const doubt = doubtAbout(source, now, online);
  const list = (scripts: NodeView[]) => (
    <ul className="sheet mt-3 divide-y divide-edge px-4 sm:px-6">{scripts.map((n) => <Script key={n.id} node={n} />)}</ul>
  );
  return (
    <>
      {doubt && <p role="status" className="mt-6 rounded-lg bg-white px-4 py-4 text-lg font-semibold">{doubt}. Списъкът може да е стар или непълен.</p>}
      {(scripts.length > 6 || query) && <input type="search" aria-label="Търси в скриптовете" value={query} onChange={e => setQuery(e.target.value)} placeholder="Име или описание"
        className="mt-4 min-h-12 w-full rounded-xl border border-edge bg-white px-3 text-base" />}
      {q && <p role="status" className="mt-2 text-soft">{trouble.length + fine.length ? `Намерени: ${trouble.length + fine.length}` : "Няма съвпадения."}</p>}
      {scripts.length === 0 && !q && !doubt && <p className="mt-8 text-xl">Още никой скрипт не изпраща данни.</p>}
      {trouble.length > 0 && (
        <section aria-labelledby="trouble-title" className="mt-8">
          <h2 id="trouble-title" className="text-2xl font-bold">Искат внимание <span className="num font-medium text-soft">{trouble.length}</span></h2>
          {list(trouble)}
        </section>
      )}
      {fine.length > 0 && (
        <details className="group mt-8" data-fine>
          <summary className="flex min-h-14 list-none items-center gap-4 [&::-webkit-details-marker]:hidden">
            <h2 className="flex-1 text-2xl font-bold">Наред <span className="num font-medium text-soft">{fine.length}</span></h2>
            <ChevronDown aria-hidden="true" className="size-6 shrink-0 text-soft transition-transform group-open:rotate-180" />
          </summary>
          {list(fine)}
        </details>
      )}
    </>
  );
}
