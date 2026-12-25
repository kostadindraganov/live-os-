"use client";

import { ChevronRight, Hourglass } from "lucide-react";
import { useChunk } from "./use-chunk";
import { judgeAll } from "@/lib/supplies";
import { useLive } from "./live-store";
import { Num } from "./num";
import { PROBLEM, Tile } from "./tile";

const load = () => import("./supplies-panel").then((m) => m.SuppliesPanel);

/** One line on the first screen: the nearest end. All the rest is behind it. */
export function SuppliesRow({ onOpen }: { onOpen: () => void }) {
  const supplies = useLive((s) => s.status.supplies);
  const now = useLive((s) => s.now);
  const { rows, missing } = judgeAll(supplies, now);
  const first = rows.find((r) => r.tone === "problem" || r.tone === "soon");
  const blind = missing.length > 0 || rows.some((r) => r.tone === "unread") || !!supplies?.rejected;
  const text = first ? `${first.supply.label}. ${first.text}` : rows.length === 0 ? "Не се чете" : blind ? "Нищо скоро. Част не се чете" : "Нищо не изтича скоро";
  return (
    <section className="sheet mt-6 px-6 py-3">
      <button type="button" id="supplies-open" data-supplies={first?.tone ?? (blind ? "unread" : "fine")} onClick={onOpen}
        className="-mx-4 flex min-h-16 w-[calc(100%+2rem)] items-center gap-4 rounded-xl px-4 py-3 text-left hover:bg-hollow">
        <Tile Icon={Hourglass} color={first?.tone === "problem" ? PROBLEM : first ? "#a53fb8" : "#4a6c96"} />
        <span className="min-w-0 flex-1">
          <span className="block font-semibold">Срокове и запаси</span>
          <span className="line-clamp-2 text-soft break-words"><Num>{text}</Num></span>
        </span>
        <ChevronRight aria-hidden="true" className="size-5 shrink-0 text-soft" />
      </button>
    </section>
  );
}

export function SuppliesPart({ close }: { close: () => void }) {
  const { part: Panel, failed, retry } = useChunk(load, true);
  if (Panel) return <Panel close={close} />;
  return <div role="status">{failed ? <button type="button" onClick={retry} className="min-h-12 underline">Зареди отново</button> : "Зареждам…"}<button type="button" onClick={close} className="ml-4 min-h-12 underline">Затвори</button></div>;
}
