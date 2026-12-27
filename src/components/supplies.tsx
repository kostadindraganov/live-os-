"use client";

import { ChevronRight } from "lucide-react";
import { Loading } from "./loading";
import { useChunk } from "./use-chunk";
import { useSeen } from "./use-seen";

const load = () => import("./supplies-panel").then((m) => m.SuppliesPanel);
const loadLine = () => import("./supplies-line").then((m) => m.SuppliesLine);

/** One line at the end of the first screen. The rules for the dates come when it is seen. */
export function SuppliesRow({ onOpen }: { onOpen: () => void }) {
  const { ref, seen } = useSeen<HTMLElement>();
  const { part: Line } = useChunk(loadLine, seen);
  return (
    <section ref={ref} className="sheet mt-6 px-6 py-3">
      <button type="button" id="supplies-open" onClick={onOpen}
        className="-mx-4 flex min-h-36 w-[calc(100%+2rem)] sm:min-h-28 items-center gap-4 rounded-xl px-4 py-3 text-left hover:bg-hollow">
        {Line ? <Line /> : <span className="flex-1 font-semibold">Срокове и запаси</span>}
        <ChevronRight aria-hidden="true" className="size-5 shrink-0 text-soft" />
      </button>
    </section>
  );
}

export function SuppliesPart({ close }: { close: () => void }) {
  const { part: Panel, failed, retry } = useChunk(load, true);
  if (Panel) return <Panel close={close} />;
  return <Loading failed={failed} retry={retry} close={close} />;
}
