"use client";

import { CircleAlert, CircleCheckBig, OctagonX, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { doubtAbout, headline, verdict } from "@/lib/state";
import { useLive } from "./live-store";

const TONE = {
  problem: { Icon: OctagonX, look: "bg-blocked-wash text-blocked-deep hover:bg-[#fbd9dd]" },
  warning: { Icon: TriangleAlert, look: "bg-[#fff1b8] text-[#5e4300] hover:bg-hollow" },
  doubt: { Icon: CircleAlert, look: "bg-white text-ink hover:bg-hollow" },
  fine: { Icon: CircleCheckBig, look: "bg-[#def3e7] text-[#0a4f32] hover:bg-[#cbebd9]" },
};

/** Is anything wrong, on every page. It leads to the list of what is wrong. */
export function ProblemChip() {
  const nodes = useLive((s) => s.status.nodes);
  const source = useLive((s) => s.status.source);
  const online = useLive((s) => s.online);
  const now = useLive((s) => s.now);
  const doubt = doubtAbout(source, now, online);
  const { tone, count, text } = headline(nodes, now, doubt);
  const { Icon, look } = TONE[tone];
  const label = tone === "problem" ? `Проблеми: ${count}. Отделно виж спрени и непотвърдени в Диагностика.` : verdict(nodes, now, doubt);
  return (
    <Link href="/channels/diagnostics" data-problems={tone} aria-description={label} title={label}
      className={`flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-full px-3 font-bold whitespace-nowrap ${look}`}>
      <Icon aria-hidden="true" className="size-5 shrink-0" strokeWidth={2.4} />
      {count !== null && <span className="num">{count}</span>}
      {/* The narrowest phones keep the sign and the number. */}
      <span className="max-[22.4rem]:sr-only">{text}</span>
    </Link>
  );
}
