"use client";
import { ChevronDown } from "lucide-react";
import { useState } from "react";
import type { Briefing } from "@/lib/briefing";
import { STALE_AFTER_MS } from "@/lib/state";
import { useLive } from "./live-store";
import { useChunk } from "./use-chunk";
const load = () => import("./task-row").then((m) => m.Task);

export function Stalled({ report, offline }: { report: Briefing; offline: boolean }) {
  const now = useLive((s) => s.now);
  const work = report.work;
  const [open, setOpen] = useState(false);
  const { part: Task, failed, retry } = useChunk(load, open);
  const available = !offline && work && now - Date.parse(work.at) <= STALE_AFTER_MS;
  return (
    <details onToggle={(e) => setOpen(e.currentTarget.open)} data-testid="stalled" className="group mt-4 border-y border-edge">
      <summary className="flex min-h-14 list-none items-center gap-2 font-bold [&::-webkit-details-marker]:hidden">
        <span className="flex-1">Заседнали задачи</span>
        <span className="text-soft tabular-nums">{available ? `${work.partial ? "≥" : ""}${work.rows.length}` : "Не се чете"}</span>
        <ChevronDown aria-hidden="true" className="size-5 group-open:rotate-180" />
      </summary>
      {!available ? <p className="pb-4 text-soft">Бордът не се чете. Не знаем кои задачи чакат.</p> : <>
        <p className="pb-2 text-soft">{work.partial ? "Поне " : "Общо "}{work.rows.length} по последните данни. Броим всички получени задачи без движение над 2 часа в работа или 24 часа в изчакване. Часовете са за София.</p>
        {work.partial && <p className="pb-2 text-soft">{work.origin === "notify" ? "Само събития от Notify. Бордът не се чете." : "Списъкът е непълен."}</p>}
        {failed ? <button type="button" className="min-h-12 underline" onClick={retry}>Зареди отново</button> : work.rows.length ? Task && open && <ul className="divide-y divide-edge">{work.rows.map((row) => <Task key={row.id} item={row} now={now} />)}</ul>
          : !work.partial && <p className="pb-4">Няма задачи над прага.</p>}
      </>}
    </details>
  );
}
