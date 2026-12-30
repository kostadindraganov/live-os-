"use client";

import { QM_SPEND_CAP_USD, QM_VERDICT_TEXT, qmVerdict, type QmStatus } from "@/lib/qm";
import { ageText } from "@/lib/state";
import { useLive } from "./live-store";

const num = (v: number | null) => (v === null ? "не се чете" : String(v));

/**
 * QM status inside the QM node panel (board #305). Values come from the
 * script-first collector on the QM machine; the age is always shown, stale
 * data is labelled stale, and missing data is "unknown", never healthy.
 */
export function QmPanel() {
  const qm = useLive((s) => s.status.qm) as QmStatus | null | undefined;
  const now = useLive((s) => s.now);
  const verdict = qmVerdict(qm, now);

  if (!qm) {
    return (
      <section aria-label="QM статус" data-testid="qm-panel" className="py-4">
        <h3 className="text-xl font-bold">{QM_VERDICT_TEXT.unknown}</h3>
        <p className="text-soft">
          {qm === undefined
            ? "Колекторът още не праща данни за QM. Това не значи, че QM работи."
            : "Данните за QM не се четат. Това не значи, че QM работи."}
        </p>
      </section>
    );
  }

  const rows: [string, string][] = [
    ["QM услуга", qm.qmService === "active" ? "работи" : qm.qmService],
    ["Control услуга", qm.controlService === "active" ? "работи" : qm.controlService],
    ["Health проверка", qm.healthzOk ? "отговаря" : "не отговаря"],
    ["Персони", num(qm.personas)],
    ["Включени cron задачи", num(qm.cronsEnabled)],
    ["Включени webhook-и", num(qm.webhooksEnabled)],
    ["Чакащи одобрения", num(qm.approvalsPending)],
    ["Работещи runs сега", num(qm.runsRunning)],
    ["Runs за 24 часа", num(qm.runsDone24h)],
    ["Грешки за 24 часа", num(qm.errors24h)],
    ["Разход днес", qm.spendTodayUsd === null ? "не се чете"
      : `$${qm.spendTodayUsd.toFixed(2)} от $${QM_SPEND_CAP_USD.toFixed(2)} лимит`],
    ["Последен run", qm.lastRunAt ? ageText(qm.lastRunAt, now) : "няма запис"],
  ];

  return (
    <section aria-label="QM статус" data-testid="qm-panel" className="py-4">
      <h3 className="text-xl font-bold">{QM_VERDICT_TEXT[verdict]}</h3>
      <p className="text-soft" data-testid="qm-age">
        {verdict === "stale"
          ? `Стари данни: събрани ${ageText(qm.generatedAt, now)}. Стойностите отдолу са оттогава, не от сега.`
          : `Данни от ${ageText(qm.generatedAt, now)}.`}
      </p>
      <dl className="mt-2 divide-y divide-edge">
        {rows.map(([label, value]) => (
          <div key={label} className="flex items-baseline justify-between gap-4 py-2">
            <dt className="text-soft">{label}</dt>
            <dd className="num font-semibold">{value}</dd>
          </div>
        ))}
      </dl>
      {qm.unreadFields.length > 0 && (
        <p className="text-soft">Не се четат: {qm.unreadFields.join(", ")}.</p>
      )}
    </section>
  );
}
