"use client";

import type { AgentWeek, AgentWeeks } from "@/lib/agent-week";
import { useLive } from "./live-store";

const amount = new Intl.NumberFormat("bg-BG", { maximumFractionDigits: 8 });
const clock = new Intl.DateTimeFormat("bg-BG", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Sofia" });
const unknown = "Не се чете";
const count = (n: number | null) => n === null ? unknown : amount.format(n);
const price = (n: number | null) => n === null ? unknown : `${amount.format(n)} USD`;
const timely = (report: AgentWeeks, now: number) => now - Date.parse(report.asOf) <= 15 * 60_000 && Date.parse(report.asOf) <= now + 2000;

export function WeekLine({ row }: { row: AgentWeek }) {
  return <span className="mt-1 block text-base leading-snug text-soft tabular-nums wrap-anywhere">
    Задачи: {count(row.tasks)} · Успехи: {row.done} · Грешки: {row.failed}<br />
    Токени: {count(row.tokens)} · Разход: {price(row.costUsd)}
  </span>;
}
export function useWeek() {
  const status = useLive((s) => s.status);
  const now = useLive((s) => s.now);
  const online = useLive((s) => s.online);
  if (!online || status.source.state !== "ok" || !status.weekly || !timely(status.weekly, now)) return null;
  return status.weekly;
}
export function AgentWeekDetails({ id, coding }: { id: string; coding?: boolean }) {
  const week = useWeek();
  const row = week?.agents.find((a) => a.nodeId === id);
  const values = row && [
    ["Различни задачи", count(row.tasks)], ["Изпълнения", count(row.runs)], ["Успешни", count(row.done)],
    ["С грешка", count(row.failed)], ["В ход", count(row.running)], ["Блокирани", count(row.blocked)],
    ["Токени", count(row.tokens)], ["Разход", price(row.costUsd)],
  ] as const;
  return <section className="mt-6 rounded-2xl bg-hollow p-4" data-testid="agent-week">
    <h3 className="text-lg font-bold">Последните 7 дни</h3>
    {week && <p className="text-soft">Register · към {clock.format(Date.parse(week.asOf))}</p>}
    {!week || !values ? <p className="mt-2">{week?.complete ? "Няма отчетени изпълнения." : coding ? "Не се чете — липсва актуален отчет за този агент в Register." : "Отчетът не се чете."}</p> : <>
      {!week.complete && <p className="mt-2 font-semibold">Частични данни. Само отчетените изпълнения.</p>}
      <dl className="mt-3 divide-y divide-edge pr-10">
        {values.map(([label, value]) => <div key={label} className="flex flex-wrap justify-between gap-x-2 py-2">
          <dt className="text-soft">{label}</dt><dd className="font-semibold tabular-nums wrap-anywhere">{value}</dd>
        </div>)}
      </dl>
    </>}
  </section>;
}
