"use client";

import { PagedList } from "./paged-list";
import { X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { LABELS, auditDate, points, tone, type Audit, type Rating, type ScoreId } from "@/lib/scores";
import { useLive } from "./live-store";
import { Dial, useAudit } from "./score-strip";

/** Every number of the breakdown carries the colour of its own value, the same as the dials. */
function Value({ score }: { score: number }) {
  return <span className="score-value" data-tone={tone(score)}>{points(score)} / 10</span>;
}

function Basis({ value }: { value: Rating }) {
  return <>
    {value.scriptScore !== undefined && <p className="mt-2">По скрипт: <Value score={value.scriptScore} /></p>}
    {value.ceiling !== undefined && <p className="mt-1">Таван: <Value score={value.ceiling} /></p>}
    <p className="mt-2 text-lg wrap-anywhere">{value.basis ?? (!value.factors?.length ? "В одита няма разбивка за този скор." : null)}</p>
    {!!value.factors?.length && <dl className="mt-3 divide-y divide-edge">{value.factors.map(({ label, score }, i) => (
      <div className="flex justify-between gap-3 py-2" key={i}>
        <dt className="wrap-anywhere">{label}</dt><dd className="shrink-0"><Value score={score} /></dd>
      </div>
    ))}</dl>}
  </>;
}

function Agents({ audit }: { audit?: Audit | null }) {
  const nodes = useLive((s) => s.status.nodes);
  const [filter, setFilter] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const byId = new Map(audit?.agents.map((a) => [a.nodeId, a]));
  const agents = nodes.filter((n) => n.kind === "agent").map(({ id, label }) => ({ id, label, value: byId.get(id) }))
    .sort((a, b) => (a.value?.score ?? Infinity) - (b.value?.score ?? Infinity) || a.label.localeCompare(b.label, "bg", { numeric: true }));
  const covered = agents.filter((n) => n.value).length;
  const q = filter.trim().toLocaleLowerCase("bg");
  const first = agents.slice(0, Math.min(3, covered));
  const rest = q ? agents.filter((n) => n.label.toLocaleLowerCase("bg").includes(q)) : agents.slice(first.length);
  const render = ({ id, label, value }: (typeof agents)[number]) => {
    const details = !!value && (value.basis || value.factors?.length || value.scriptScore !== undefined || value.ceiling !== undefined);
    const line = <span className="flex min-h-12 min-w-0 flex-1 items-center gap-3 py-1.5">
      <Dial score={value?.score} />{value && <span className="sr-only"> / 10</span>}
      <span className="min-w-0 font-medium wrap-anywhere">
        {value && <span className="block text-base text-soft">{details ? "Разбивка" : "Без разбивка"}</span>}{label}
      </span>
    </span>;
    return <li key={id}>{value && details
      ? <details className="open:pb-4"><summary className="cursor-pointer underline-offset-4 hover:underline">{line}</summary><Basis value={value} /></details> : line}</li>;
  };
  return <section className="mt-5" data-testid="score-agents">
    {!agents.length ? <p className="mt-2">Списъкът с агенти не се чете.</p> : <>
      <p className="font-semibold">Със скор: {covered} от {agents.length} агенти в текущия списък</p>
      {!q && !!first.length && <>
        <h3 className="mt-4 text-xl font-bold">Най-ниски оценки</h3>
        <ul data-lowest className="mt-2 divide-y divide-edge rounded-xl bg-hollow px-3">{first.map(render)}</ul>
      </>}
      {(agents.length > 12 || filter) && <div className="mt-4 flex items-center gap-2">
        <input ref={input} value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Потърси агент" placeholder="Потърси агент"
          className="min-h-12 min-w-0 flex-1 rounded-xl border border-edge bg-white px-3 text-base placeholder:text-soft" />
        {!!filter && <button type="button" className="size-12 p-3" aria-label="Изчисти търсенето" onClick={() => { setFilter(""); input.current?.focus(); }}>
          <X aria-hidden="true" /></button>}
      </div>}
      {q && !rest.length && <p className="mt-3" role="status">Няма съвпадения.</p>}
      {!!rest.length && <>
        <h3 className="mt-4 text-xl font-bold">{q ? "Съвпадения" : first.length ? "Останали агенти" : "Всички агенти"}</h3>
        <PagedList key={q} label="Оценки на агенти" items={rest} render={render} />
      </>}
      {byId.size > covered && <p className="mt-1 text-soft">В одита има и оценки за агенти извън текущия списък: {byId.size - covered}. Не влизат в броя.</p>}
    </>}
  </section>;
}

/** The score of one agent, in its own details. */
export function AgentScore({ id }: { id: string }) {
  const { audit, old, age } = useAudit();
  const value = audit?.agents.find((a) => a.nodeId === id);
  return <p className="mt-4 flex items-center gap-3" data-old={old} data-testid="agent-score">
    <Dial score={value?.score} />
    <span><span className="block font-semibold">{old ? "Оценка от стар одит" : "Оценка от одита"}</span>
      <span className="text-soft">{audit ? `${auditDate(audit.auditedAt)}${age ? ` · ${age}` : ""}` : audit === null ? "Не се чете" : "Няма данни"}</span></span>
  </p>;
}

export function ScorePanel({ id, close }: { id: ScoreId; close: () => void }) {
  const title = useRef<HTMLHeadingElement>(null);
  const { audit, stale, old, age } = useAudit();
  const value = audit?.scores[id];
  useEffect(() => {
    title.current?.focus({ preventScroll: true });
    if (matchMedia("(max-width: 63.99rem)").matches) window.scrollTo(0, 0);
    else if ((title.current?.getBoundingClientRect().top ?? 0) < 0) title.current?.scrollIntoView({ block: "nearest" });
  }, [id]);
  return <section className="reveal sheet p-5 sm:p-6" aria-labelledby="score-title" data-old={old} data-testid="score-panel">
    <div className="sticky top-0 z-10 flex items-start justify-between gap-3 bg-white py-1">
      <h2 ref={title} tabIndex={-1} id="score-title" className="scroll-mt-16 text-3xl leading-tight font-bold outline-none">{id === "jarvis" ? "Muse / Jarvis" : LABELS[id]}</h2>
      <button type="button" onClick={close} className="-mt-2 -mr-2 grid size-12 shrink-0 place-items-center rounded-lg hover:bg-hollow" aria-label="Затвори"><X className="size-6" aria-hidden="true" /></button>
    </div>
    <p className="mt-2 text-soft">{old ? "Стар одит" : "Дата на одита"}: {audit ? <time dateTime={audit.auditedAt}>{auditDate(audit.auditedAt)}{age && ` · ${age}`}</time> : "няма данни"}</p>
    {audit && stale && <p className="mt-2" role="status">Последно прочетен одит. Връзката не е потвърдена.</p>}
    {audit?.partial && <p className="mt-2 text-soft">Част от оценките не се четат.</p>}
    {value ? <p className="score-big mt-4 flex items-center gap-3"><Dial score={value.score} /><span className="text-xl font-medium text-soft">/ 10</span></p>
      : <><p className="mt-4 text-2xl font-bold">Няма скор</p>
        <p className="mt-2 text-soft">{audit ? "В този одит няма потвърдена оценка." : audit === null ? "Последният одит не се чете." : "Register още не е свързан с таблото."}</p></>}
    {id === "agents" && <Agents audit={audit} />}
    {value && <><h3 className="mt-6 text-xl font-bold">Как се формира скорът</h3><Basis value={value} /></>}
    <p className="mt-5 border-t border-edge pt-4 text-soft">{value?.factors?.length
      ? "Register · скрипт на ops-scripts смята факторите и тавана от измерими данни. Audit Agent може само да намали оценката, с доказателство."
      : "Register · Audit Agent оценява по рубрика. Разбивка със скрипт още няма за този скор."}</p>
    {audit && <p className="mt-2 text-soft">Праг за стар одит: {audit.staleAfterHours} ч.{!audit.cadenceVerified && " Периодичността още не е потвърдена."}</p>}
  </section>;
}
