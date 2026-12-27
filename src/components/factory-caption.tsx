import type { FactoryView } from "@/lib/coding";
import { StateMark } from "./state-mark";

export function FactoryCaption({ view }: { view: FactoryView }) {
  const { working, problems, total, label } = view;
  if (view.node.factory === "unassigned") return <span className="halo mt-1 max-w-full rounded bg-white/90 text-base leading-tight font-semibold text-soft tabular-nums">
    <span className="whitespace-nowrap">{total} общо</span><span className="sr-only"> · </span><span className="block whitespace-nowrap">{view.activeCount} работят</span>
  </span>;
  return <span className={`halo mt-1 max-w-full rounded bg-white/90 text-base leading-tight font-semibold text-balance tabular-nums ${
    problems ? "text-blocked" : working ? "text-cobalt" : "text-soft"}`}>
    <StateMark state={view.mark} active={working} className={`mr-1 size-4 align-text-bottom ${view.mark === "unknown" ? "hidden sm:inline" : "inline"}`} />{label}
    {!problems && total > 0 && <span className="block font-medium text-soft">{total} {total === 1 ? "агент" : "агента"}</span>}
  </span>;
}
