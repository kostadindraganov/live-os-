import { ChevronDown, ExternalLink, LockKeyhole } from "lucide-react";
import { daysBefore, graphDay, GRAPH_STALE, type GraphPoint, type GraphRow, type GraphWrites } from "@/lib/omnigraph";
import { oldWrite } from "@/lib/service-notes";
import { ageText } from "@/lib/state";
import { bgNumber as number } from "@/lib/numbers";
import type { StorageView } from "@/lib/storage";

const delta = new Intl.NumberFormat("bg-BG", { signDisplay: "exceptZero", useGrouping: "always" });
const clock = new Intl.DateTimeFormat("bg-BG", { timeZone: "Europe/Sofia", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const dayLabel = (day: string) => day.slice(5).split("-").reverse().join(".");
const missing = "Не се чете";
const total = (logs: GraphWrites[], expected: number, period: "today" | "week") => {
  const n = logs.reduce((sum, r) => sum + r[period], 0);
  const partial = logs.length !== expected || logs.some((r) => period === "today" ? r.partialToday : r.partialWeek);
  return partial && !n ? missing : `${partial ? "≥ " : ""}${number.format(n)}`;
};

/** A dot is one measured day. Never draw across a missing day or pad the series with zeroes. */
function Growth({ days }: { days: GraphPoint[] }) {
  const first = days[0], last = days.at(-1);
  if (!first || !last) return null;
  const prior = days.find((p) => p.day === daysBefore(last.day, 7));
  const span = Date.parse(last.day) - Date.parse(first.day);
  const max = Math.max(1, ...days.flatMap((d) => [d.nodes, d.edges]));
  const x = (p: GraphPoint) => 6 + (span ? (Date.parse(p.day) - Date.parse(first.day)) / span * 244 : 0);
  const y = (n: number) => 64 - 56 * n / max;
  return <div data-growth className="mt-3 border-t border-edge pt-3">
    <p className="font-bold">Промяна за 7 дни</p>
    <div className="mt-1 flex flex-wrap gap-x-4 font-semibold tabular-nums">
      <span className="text-fine">● Възли {prior && delta.format(last.nodes - prior.nodes)}</span>
      <span className="text-ask">◆ Връзки {prior && delta.format(last.edges - prior.edges)}</span>
    </div>
    {!prior && <p className="mt-1 text-soft">Още няма измерване отпреди 7 дни.</p>}
    <svg viewBox="0 0 256 74" className="mt-2 w-full" aria-hidden="true">
      <path d="M6 68H250 M6 37H250" fill="none" stroke="var(--color-edge)" strokeDasharray="3 4" />
      {(["nodes", "edges"] as const).map((key) => <g key={key} className={key === "nodes" ? "text-fine" : "text-ask"} fill="currentColor">
        {days.map((p, i) => {
          const prev = days[i - 1];
          return <g key={p.day}>
            {prev?.day === daysBefore(p.day, 1) && <line x1={x(prev)} y1={y(prev[key])} x2={x(p)} y2={y(p[key])} stroke="currentColor" strokeWidth={2} />}
            {key === "nodes" ? <circle cx={x(p)} cy={y(p.nodes)} r={3.5} /> : <path transform={`translate(${x(p)},${y(p.edges)})`} d="M0 -4L4 0 0 4 -4 0Z" />}
          </g>;
        })}
      </g>)}
    </svg>
    <div className="flex justify-between text-sm text-soft"><span>{dayLabel(first.day)}</span>{span > 0 && <span>{dayLabel(last.day)}</span>}</div>
    <p className="mt-1 text-sm text-soft">{days.length === 1 ? "Първо измерване. Графиката започва оттук." : "Последно измерване за всеки отчетен ден."}</p>
    <ul className="sr-only">{days.map((p) => <li key={p.day}>{p.day}: {p.nodes} възли, {p.edges} връзки</li>)}</ul>
  </div>;
}

function Breakdown({ graph }: { graph: GraphRow }) {
  return <div className="mb-3 rounded-xl bg-hollow p-3" data-breakdown>
    {graph.writes?.last && <p className="text-soft">Последен запис: {clock.format(Date.parse(graph.writes.last.at))}
      {graph.writes.last.by && <span className="block wrap-anywhere">Автор: {graph.writes.last.by}</span>}</p>}
    {graph.writes && <p className="mt-1 tabular-nums">Днес: {total([graph.writes], 1, "today")} · 7 дни: {total([graph.writes], 1, "week")}</p>}
    {(["node", "edge"] as const).map((kind) => {
      const types = graph.types?.filter((t) => t.kind === kind) ?? [];
      const avail = kind === "node" ? graph.counts?.nodes : graph.counts?.edges;
      if (!avail && !types.length) return null;
      return <div className="mt-3" key={kind}>
        <h4 className="font-bold">{kind === "node" ? "Типове възли" : "Типове връзки"}</h4>
        <dl>{types.map((t) => <div className="flex justify-between gap-2 py-0.5" key={t.name}>
          <dt className="min-w-0 wrap-anywhere">{t.name}</dt><dd className="font-semibold tabular-nums">{number.format(t.count)}</dd>
        </div>)}</dl>
        {types.reduce((n, r) => n + r.count, 0) !== avail && <p className="text-soft">Няма пълна разбивка по типове.</p>}
      </div>;
    })}
    <Growth days={graph.days ?? []} />
  </div>;
}

function Graph({ graph, now }: { graph: GraphRow; now: number }) {
  const { id, counts, writes } = graph;
  const last = writes?.last?.at;
  const old = oldWrite(graph, now);
  const detail = !!counts && id !== "brain";
  const line = <span className="min-w-0 flex-1">
    <span className="flex flex-wrap items-center gap-2 font-bold">{id}
      {old && <span className="rounded bg-amber-100 px-2 text-base text-amber-950">{id === "archive" ? "Стар запис" : "Остарял"}</span>}
      {counts && !counts.edges && <span className="text-base text-amber-950">{counts.nodes ? "Без връзки" : "Празен граф"}</span>}
      {id === "brain" && <span className="inline-flex items-center gap-1 text-sm font-normal text-soft"><LockKeyhole aria-hidden="true" className="size-4" />Само бройки</span>}
    </span>
    {counts ? <span className="mt-0.5 flex flex-wrap gap-x-3 tabular-nums">
      <span>{number.format(counts.nodes)} {counts.nodes === 1 ? "възел" : "възли"}</span>
      <span className={counts.edges ? "" : "font-bold"}>{number.format(counts.edges)} {counts.edges === 1 ? "връзка" : "връзки"}</span>
    </span> : <span className="text-soft">{missing}</span>}
    {detail && <span className="block text-soft">{last ? `Последно ${ageText(last, now)}` : writes ? "Няма записвания" : "Дневникът не се чете"}</span>}
  </span>;
  return <li data-graph={id}>{detail ? <details name="omni-graph" className="group/graph">
    <summary className="flex min-h-12 list-none items-center gap-2 py-3 [&::-webkit-details-marker]:hidden">{line}
      <ChevronDown aria-hidden="true" className="size-5 shrink-0 text-soft group-open/graph:rotate-180" />
    </summary>
    <Breakdown graph={graph} />
  </details> : <div className="flex py-3">{line}</div>}</li>;
}

export function OmniGraphDetails({ view, now, offline }: { view: StorageView | null; now: number; offline: boolean }) {
  const data = view?.graphStats;
  const current = data && !offline && now - Date.parse(data.checkedAt) <= GRAPH_STALE;
  const graphs = current ? data.graphs : [];
  const visible = graphs.filter((g) => g.counts);
  const readable = visible.length > 0;
  const logged = graphs.filter((g) => g.id !== "brain");
  const logs = logged.flatMap((g) => g.writes ?? []);
  const partialHistory = logs.some((r) => r.partialWeek);
  const latest = logged.filter((r) => r.writes?.last).sort((a, b) => b.writes!.last!.at.localeCompare(a.writes!.last!.at))[0];
  const last = latest?.writes?.last;
  const connected = visible.filter((g) => g.counts!.edges > 0).length;
  const partial = readable && (visible.length < graphs.length || logs.length < logged.length);
  const status = !readable ? "unreadable" : partial ? "partial" : "ok";
  return <section className="mt-4" data-testid="omni-panel" data-omni="" data-storage={status} aria-label="Статистика на OmniGraph">
    <h3 className="text-xl font-bold">Графове</h3>
    {view?.mode === "mock" && <p>Примерни данни, не живо измерване.</p>}
    {current && readable ? <>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-x-2 font-semibold">
        <span className={partial ? "text-amber-950" : "text-fine"}>{partial ? "Чете се частично" : "Данните се четат"}</span><span className="tabular-nums">{number.format(data.responseMs)} мс</span>
      </div>
      <p className="text-soft">През Archestra · {ageText(data.checkedAt, now)}</p>
      {partial && view?.summary.reason && <p className="mt-2 wrap-anywhere text-soft">{view.summary.reason}</p>}
      {graphs.length > 1 && <p className="mt-1">С връзки: {connected} от {visible.length} прочетени графа</p>}
      {!!logged.length && <>
        {last ? <p className="mt-3 wrap-anywhere"><strong>Последен видим запис</strong><br />{clock.format(Date.parse(last.at))} · {latest.id}
          {last.by && <span className="block">Автор: {last.by}</span>}</p>
          : <p className="mt-3">{logs.length === logged.length ? "Няма записвания." : "Последен запис: не се чете."}</p>}
        <dl className="mt-3 grid grid-cols-2 gap-2">{(["today", "week"] as const).map((key) => <div key={key} className="rounded-xl bg-hollow px-3 py-2">
          <dt className="text-soft">{key === "today" ? "Днес" : "За 7 дни"}</dt>
          <dd className="text-lg font-bold tabular-nums">{graphDay(now) === graphDay(Date.parse(data.checkedAt)) ? total(logs, logged.length, key) : missing}</dd>
        </div>)}</dl>
        <p className="mt-1 text-sm text-soft">Записвания{graphs.length > 1 && " без brain"} · софийско време</p>
        {(partial || partialHistory) && <p className="mt-1 text-sm text-soft">{partialHistory
          ? "Непълни данни: историята на записванията е по-дълга от прочетеното, затова бройката е само долна граница. Знакът ≥ означава „поне“."
          : "Непълни данни: част от графовете или дневниците им не се четат. Знакът ≥ означава „поне“."}</p>}
      </>}
      <ul className="mt-4 divide-y divide-edge border-y border-edge">{graphs.map((g) => <Graph key={g.id} graph={g} now={now} />)}</ul>
    </> : <div className="mt-2 rounded-xl bg-hollow p-3"><strong>Не се чете</strong><p className="mt-1 wrap-anywhere text-soft">{(!offline && !data && view?.summary.reason) || "Няма актуален отговор за графовете през Archestra."}</p></div>}
    {view?.boardUrl && <a className="mt-3 inline-flex min-h-12 items-center gap-2 font-semibold underline underline-offset-4" href={view.boardUrl}
      target="_blank" rel="noopener noreferrer">Към борда в Kaneo<ExternalLink aria-hidden="true" className="size-4" /></a>}
  </section>;
}
