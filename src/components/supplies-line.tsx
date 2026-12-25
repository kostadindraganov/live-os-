"use client";

import { Hourglass } from "lucide-react";
import { judgeAll } from "@/lib/supplies";
import { useLive } from "./live-store";
import { Num } from "./num";
import { PROBLEM, Tile } from "./tile";

/** The nearest end. */
export function SuppliesLine() {
  const supplies = useLive((s) => s.status.supplies);
  const now = useLive((s) => s.now);
  const { rows, missing } = judgeAll(supplies, now);
  const first = rows.find((r) => r.tone === "problem" || r.tone === "soon");
  const blind = missing.length > 0 || rows.some((r) => r.tone === "unread") || !!supplies?.rejected;
  const text = first ? `${first.supply.label}. ${first.text}` : rows.length === 0 ? "Не се чете" : blind ? "Нищо скоро. Част не се чете" : "Нищо не изтича скоро";
  return <>
    <Tile Icon={Hourglass} color={first?.tone === "problem" ? PROBLEM : first ? "#a53fb8" : "#4a6c96"} />
    <span className="min-w-0 flex-1" data-supplies={first?.tone ?? (blind ? "unread" : "fine")}>
      <span className="block font-semibold">Срокове и запаси</span>
      <span className="line-clamp-2 text-soft break-words"><Num>{text}</Num></span>
    </span>
  </>;
}
