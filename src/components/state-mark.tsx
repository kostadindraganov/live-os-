import { CircleCheck, CircleDashed, CircleHelp, CirclePause, OctagonX } from "lucide-react";
import type { NodeState } from "@/lib/state";

const ICONS = { ok: CircleCheck, blocked: OctagonX, stopped: CirclePause, unknown: CircleHelp, not_connected: CircleDashed };

/** Shape and colour together, so the state survives colour blindness and greyscale. */
export function StateMark({ state, active = false, className = "size-5" }: { state: NodeState; active?: boolean; className?: string }) {
  const Icon = ICONS[state];
  const tone = state === "blocked" ? "text-blocked" : active ? "text-cobalt" : state === "ok" ? "text-ink" : "text-soft";
  return <Icon aria-hidden="true" className={`${className} ${tone} shrink-0`} strokeWidth={2.2} />;
}
