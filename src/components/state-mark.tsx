import { BellOff, CornerDownRight, CircleCheck, CircleDashed, CircleHelp, CirclePause, OctagonX, TriangleAlert } from "lucide-react";
import type { NodeState } from "@/lib/state";

export const ICONS = { affected: CornerDownRight, snoozed: BellOff, ok: CircleCheck, blocked: OctagonX, stopped: CirclePause, unknown: CircleHelp, not_connected: CircleDashed };

/** Shape and colour together, so the state survives colour blindness and greyscale. */
export function StateMark({ state, active = false, warning = false, className = "size-5" }: { state: NodeState; active?: boolean; warning?: boolean; className?: string }) {
  const warn = state === "ok" && warning;
  const Icon = warn ? TriangleAlert : ICONS[state];
  const tone = warn ? "text-[#765500]" : state === "blocked" ? "text-blocked" : active ? "text-cobalt" : state === "ok" ? "text-ink in-[.sheet]:text-fine" : "text-soft";
  return <Icon aria-hidden="true" className={`${className} ${tone} shrink-0`} strokeWidth={2.2} />;
}

const PILL: Record<NodeState, string> = {
  ok: "bg-[#def3e7] text-[#0a4f32]", blocked: "bg-blocked-wash text-blocked-deep", stopped: "bg-hollow text-ink",
  affected: "bg-hollow text-ink", snoozed: "bg-hollow text-ink", unknown: "bg-hollow text-ink", not_connected: "bg-hollow text-ink",
};

/** The state of the open part: the first thing to read in its panel. */
export function StatePill({ state, active, children }: { state: NodeState; active: boolean; children: string }) {
  return (
    <p className={`inline-flex min-h-10 items-center gap-2 rounded-full py-1 pr-4 pl-2 text-lg font-bold ${active ? "bg-[#e3eafd] text-[#12308a]" : PILL[state]}`}>
      <StateMark state={state} active={active} className="size-6" /> {children}
    </p>
  );
}
