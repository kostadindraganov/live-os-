"use client";
import { useEffect, useRef } from "react";
import { X } from "lucide-react";
import type { NodeView } from "@/lib/contract";
import { KIND_LABEL, stateOf } from "@/lib/state";
import { NodeRow } from "./node-row";
import { factoryView } from "@/lib/coding";
import { useLive, useTree } from "./live-store";

const format = new Intl.DateTimeFormat("bg-BG", { timeZone: "Europe/Sofia", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
export function Garage({ rows, select, close }: { rows: NodeView[]; select: (id: string) => void; close: () => void }) {
  const heading = useRef<HTMLHeadingElement>(null);
  const now = useLive((s) => s.now);
  const tree = useTree();
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
    if (matchMedia("(max-width: 63.99rem)").matches) window.scrollTo(0, 0);
  }, []);
  return <section className="sheet reveal p-4 sm:p-5" aria-labelledby="garage-title" data-testid="garage">
    <div className="sticky top-0 z-10 flex items-center justify-between gap-2 bg-white py-1">
      <h2 ref={heading} tabIndex={-1} id="garage-title" className="flex items-baseline gap-2 text-2xl font-bold outline-none">Гараж <span className="num">{rows.length}</span></h2>
      <button className="grid size-12 place-items-center rounded-full hover:bg-white" type="button" aria-label="Затвори" onClick={close}><X aria-hidden="true" /></button>
    </div>
    <p className="text-soft">{rows.length ? "Броят е за паркирани машини, не за грешки. Часът е от потвърждаването на спирането, не от последната проверка. Часовете са за София." : "Няма потвърдени спрени възли."}</p>
    <ul className="mt-4 divide-y divide-edge">{rows.toSorted((a, b) => (b.stoppedSince ?? "").localeCompare(a.stoppedSince ?? "")).map((n) => {
      const factory = factoryView(tree, n, now);
      const name = stateOf(n, now) === "unknown" ? "Неизвестно · последно спряно"
        : factory ? `Спряна · Агенти: ${factory.total}` : KIND_LABEL[n.kind][0];
      return <NodeRow key={n.id} node={n} onSelect={select}
        note={`${name} · ${n.stoppedSince ? `от ${format.format(Date.parse(n.stoppedSince))}` : "началото не се чете"}`} />;
    })}</ul>
  </section>;
}
