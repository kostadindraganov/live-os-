"use client";

import Link from "next/link";
import { summarize } from "@/lib/state";
import { useLive, useTree } from "./live-store";
import { NodeRow } from "./node-row";
import { blockedNote } from "@/lib/incident-note";
import { useChunk } from "./use-chunk";

const loadActions = () => import("./problem-actions").then((m) => m.ProblemActions);
const loadDetails = () => import("./node-details").then((m) => m.Details);

type Select = (id: string | null) => void;

const SHOWN = 6;

/** Only what is stopped. Everything else that is not perfect waits in Диагностика. */
function Critical({ doubt, onOpen }: { doubt: string | null; onOpen: (id: string) => void }) {
  const { part: Actions } = useChunk(loadActions, true);
  const nodes = useLive((s) => s.status.nodes);
  const now = useLive((s) => s.now);
  const tree = useTree();
  const { blocked, snoozed, unknown, withIssues, notConnected } = summarize(nodes, now);
  const rest = snoozed.length + unknown.length + withIssues.length;

  return (
    <section aria-labelledby="attention-title" data-critical={blocked.length} className="sheet p-6">
      <h2 id="attention-title" tabIndex={-1} className="flex scroll-mt-4 items-center gap-3 text-2xl font-bold outline-none">
        <span>Критични грешки {blocked.length > 0 && <span className="num ml-1 inline-grid min-w-8 place-items-center rounded-full bg-blocked px-2 text-white">{blocked.length}</span>}</span>
      </h2>
      {blocked.length === 0 ? (
        <p className="mt-4 text-lg text-soft">
          {doubt ? `${doubt}. Не знаем дали нещо чака.`
            : notConnected.length === nodes.length ? "Няма откъде да знаем. Никоя система още не изпраща данни."
            : snoozed.length > 0 ? `Няма нови критични грешки. Заглушени: ${snoozed.length}.`
            : unknown.length > 0 ? "Няма критични грешки. За част от системите обаче няма свежи данни."
            : "Нищо не чака. Докосни сграда, за да видиш какво има вътре."}
        </p>
      ) : (
        <ul className="mt-2 divide-y divide-edge">
          {blocked.slice(0, SHOWN).map((n) => <NodeRow key={n.id} node={n} opener onSelect={onOpen} note={blockedNote(tree, n, now)}>
            {Actions ? <Actions kind="node" id={n.id} label={n.label} row /> : <div className="h-15" />}</NodeRow>)}
        </ul>
      )}
      <Link href="/channels/diagnostics" className="btn btn-plain mt-4 w-full">
        {blocked.length > SHOWN ? `Виж всички ${blocked.length} в Диагностика` : rest > 0 ? `Още ${rest} за преглед в Диагностика` : "Виж Диагностика"}
      </Link>
    </section>
  );
}

export function NodePanel({ doubt, selectedId, onSelect, onOpen }: {
  doubt: string | null;
  selectedId: string | null;
  onSelect: Select;
  onOpen: (id: string) => void;
}) {
  const tree = useTree();
  const node = selectedId ? tree.byId.get(selectedId) : undefined;
  const { part: Details, failed, retry } = useChunk(loadDetails, !!node);
  if (node && Details) return <Details node={node} onSelect={onSelect} />;
  if (node) return <div role="status">{failed ? <button type="button" className="min-h-12 underline" onClick={retry}>Зареди отново</button> : "Зареждам…"}
    <button type="button" className="ml-4 min-h-12 underline" onClick={() => onSelect(null)}>Затвори</button></div>;
  return (
    <>
      {selectedId && <p role="status" className="mb-6 rounded-lg bg-white px-4 py-4 text-lg">Тази част вече не е на картата.</p>}
      <Critical doubt={doubt} onOpen={onOpen} />
    </>
  );
}
