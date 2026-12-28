"use client";

import Link from "next/link";
import { summarize } from "@/lib/state";
import { factoryView } from "@/lib/coding";
import { useLive, useTree } from "./live-store";
import { Loading } from "./loading";
import { StateMark } from "./state-mark";
import { blockedNote } from "@/lib/incident-note";
import { useChunk } from "./use-chunk";
import { useSeen } from "./use-seen";

const loadActions = () => import("./problem-actions").then((m) => m.ProblemActions);
const loadDetails = () => import("./node-details").then((m) => m.Details);
const loadCoding = () => import("./coding-panel").then((m) => m.CodingPanel);

type Select = (id: string | null) => void;

const SHOWN = 6;

/** Only what is stopped. Everything else that is not perfect waits in Диагностика. */
function Critical({ doubt, onOpen }: { doubt: string | null; onOpen: (id: string) => void }) {
  const { ref, seen } = useSeen<HTMLElement>();
  const { part: Actions } = useChunk(loadActions, seen);
  const nodes = useLive((s) => s.status.nodes);
  const now = useLive((s) => s.now);
  const tree = useTree();
  const { blocked, snoozed, stopped, unknown, unconfirmed, stale, withIssues, notConnected } = summarize(nodes, now);
  // A note about coverage is not another incident. Count a node with both a note and errors only once.
  const faults = withIssues.filter(n => n.issues > 0);
  const notes = withIssues.filter(n => !n.issues);
  const rest = snoozed.length + unknown.length + faults.length + stopped.length;
  // Keep the actual incident count, but do not spill individual workers onto the main screen.
  const rows = [...new Set(blocked.map((n) => n.factory && n.parentId ? tree.byId.get(n.parentId) ?? n : n))];

  return (
    <section ref={ref} aria-labelledby="attention-title" data-critical={blocked.length} className="sheet p-6">
      <h2 id="attention-title" tabIndex={-1} className="flex scroll-mt-4 items-center gap-3 text-2xl font-bold outline-none">
        <span>Критични грешки {blocked.length > 0 && <span className="num ml-1 inline-grid min-w-8 place-items-center rounded-full bg-blocked px-2 text-white">{blocked.length}</span>}</span>
      </h2>
      {rest + notes.length > 0 && <p className="mt-2 text-soft tabular-nums" data-other-states>Отделно: {([
        ["непотвърдени", unconfirmed], ["стари данни", stale], ["спрени", stopped], ["заглушени", snoozed],
        ["с дребни грешки", faults], ["уточнения за услуги", notes],
      ] as const).filter(([, list]) => list.length).map(([label, list]) => `${label} ${list.length}`).join(" · ")}</p>}
      {blocked.length === 0 ? (
        <p className="mt-4 text-lg text-soft">
          {doubt ? `${doubt}. Не знаем дали нещо чака.`
            : notConnected.length === nodes.length ? "Няма откъде да знаем. Никоя система още не изпраща данни."
            : snoozed.length > 0 ? `Няма нови критични грешки. Заглушени: ${snoozed.length}.`
            : unknown.length > 0 ? "Няма потвърдени критични грешки. Някои състояния са неизвестни."
            : rest || notes.length ? "Няма потвърдени критични грешки."
            : "Нищо не чака. Докосни сграда, за да видиш какво има вътре."}
        </p>
      ) : (
        <ul className="mt-2 divide-y divide-edge">
          {rows.slice(0, SHOWN).map((n) => {
            const factory = factoryView(tree, n, now);
            return <li key={n.id}>
              <button type="button" data-row={n.id} onClick={() => onOpen(n.id)} className="flex min-h-12 w-full items-center gap-3 rounded-lg p-2 text-left hover:bg-hollow">
                <StateMark state="blocked" />
                <span className="min-w-0 wrap-anywhere"><strong>{n.label}</strong>
                  <span className="block text-soft">{factory?.label ?? blockedNote(tree, n, now)}</span>
                </span>
              </button>
              {!factory && (Actions ? <Actions kind="node" id={n.id} label={n.label} row /> : <div className="h-15" />)}
            </li>;
          })}
        </ul>
      )}
      <Link href="/channels/diagnostics" className="btn btn-plain mt-4 w-full">
        {blocked.length > SHOWN ? `Виж всички ${blocked.length} в Диагностика` : rest > 0 ? `Още ${rest} за преглед в Диагностика` : "Виж Диагностика"}
      </Link>
    </section>
  );
}

export function NodePanel({ doubt, selectedId, coding, onSelect, onOpen }: {
  doubt: string | null;
  coding: boolean;
  selectedId: string | null;
  onSelect: Select;
  onOpen: (id: string) => void;
}) {
  const tree = useTree();
  const node = selectedId ? tree.byId.get(selectedId) : undefined;
  const list = coding || (node?.factory && node.kind === "system") || (node?.kind === "host" && node.parentId === "factory/unassigned");
  const roster = useChunk(loadCoding, !!list);
  const { part: Details, failed, retry } = useChunk(loadDetails, !!node && !list, 12_000);
  if (list) return roster.part ? <roster.part key={node?.id ?? "all"} node={node} select={onSelect} />
    : <Loading failed={roster.failed} retry={roster.retry} close={() => onSelect(null)} />;
  if (node) return Details ? <Details key={node.id} node={node} onSelect={onSelect} />
    : <Loading quiet failed={failed} retry={retry} close={() => onSelect(null)} />;
  return (
    <>
      {selectedId && <p role="status" className="mb-6 rounded-lg bg-white px-4 py-4 text-lg">Тази част вече не е на картата.</p>}
      <Critical doubt={doubt} onOpen={onOpen} />
    </>
  );
}
