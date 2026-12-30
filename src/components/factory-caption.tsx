import type { FactoryView } from "@/lib/coding";
import { StateMark } from "./state-mark";

export function FactoryCaption({ view }: { view: FactoryView }) {
  const { working, problems, total, label } = view;
  if (view.node.factory === "unassigned") return <span className="halo mt-1 max-w-full rounded bg-white/90 text-base leading-tight font-semibold text-soft tabular-nums">
    {!total && view.state === "ok" ? label : total ? <><span className="block text-base">Без фабрика</span>
      <span className="whitespace-nowrap">{total} общо</span><span className="sr-only"> · </span><span className="block whitespace-nowrap">{view.activeCount} работят</span>
    </> : <>Извън <span className="block">фабрики: 0</span></>}
  </span>;
  return <span className={`halo mt-1 max-w-full rounded bg-white/90 text-base leading-tight font-semibold text-balance tabular-nums ${
    problems ? "text-blocked" : working ? "text-cobalt" : "text-soft"}`}>
    {label !== "В покой" && <StateMark state={view.mark} active={working} className={`mr-1 size-4 align-text-bottom ${view.mark === "unknown" ? "hidden sm:inline" : "inline"}`} />}{label}
    {!problems && total > 0 && <span className="mt-0.5 block whitespace-nowrap font-medium text-soft">{total} {total === 1 ? "агент" : "агента"}</span>}
  </span>;
}
