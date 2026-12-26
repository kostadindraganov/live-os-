import type { FactoryView } from "@/lib/coding";
import { StateMark } from "./state-mark";

export function FactoryCaption({ view }: { view: FactoryView }) {
  const { state, working, problems, total, label } = view;
  return <span className={`halo mt-1 max-w-full rounded bg-white/90 text-base leading-tight font-semibold text-balance tabular-nums ${
    problems ? "text-blocked" : working ? "text-cobalt" : "text-soft"}`}>
    <StateMark state={view.mark} active={working} className="mr-1 inline size-4 align-text-bottom" />{label}
    {!problems && <span className="block font-medium text-soft">{total} {total === 1 ? "агент" : "агента"}{state === "ok" && " · 0 грешки"}</span>}
  </span>;
}
