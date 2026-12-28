"use client";

import type { CSSProperties } from "react";
import { LABELS, auditDate, oldAudit, points, tone, type ScoreId } from "@/lib/scores";
import { ageText, isStale } from "@/lib/state";
import { useLive } from "./live-store";

/** The colour comes only from the published number. Without a number there is no tone, so it stays grey. */
export function Dial({ score }: { score?: number }) {
  return <span className="score-dial" data-empty={score === undefined} data-tone={score === undefined ? undefined : tone(score)} style={{ "--score": score } as CSSProperties}>
    <svg aria-hidden="true" viewBox="0 0 60 60" fill="none" strokeWidth="4.5" className="absolute inset-0 size-full -rotate-90">
      <circle cx="30" cy="30" r={score === undefined ? 28 : 25} strokeWidth={score === undefined ? 2 : 4.5} stroke="#d2dae5" strokeDasharray={score === undefined ? "3 3.55" : undefined} />
      {score !== undefined && score > 0 && <circle cx="30" cy="30" r="25" pathLength="10" stroke="currentColor" strokeLinecap="round" strokeDasharray={`${score} 10`} />}
    </svg>
    <span>{score === undefined ? <>Няма <br />скор</> : points(score)}</span>
  </span>;
}

export function useAudit() {
  const audit = useLive((s) => s.status.audit);
  const stale = useLive((s) => !s.online || s.status.source.state !== "ok" || !!(s.status.source.generatedAt && isStale(s.status.source.generatedAt, s.now)));
  const old = useLive((s) => oldAudit(s.status.audit, s.now));
  const age = useLive((s) => audit && s.now - Date.parse(audit.auditedAt) >= 86_400_000 ? ageText(audit.auditedAt, s.now) : null);
  return { audit, stale, old, age };
}

export function ScoreStrip({ ids, selected, open }: { ids: ScoreId[]; selected?: ScoreId; open: (id: ScoreId) => void }) {
  const { audit, stale, old, age } = useAudit();
  return <section aria-label="Скор табло" className="score-strip" data-old={old} data-historical={!!age} data-testid="score-strip">
    <div className="score-heading">
      <svg className="score-mark" aria-hidden="true" viewBox="0 0 40 40"><use href="#score-mark" /></svg>
      <span className="font-bold">{old ? "Стар одит" : "Одит"} <span className="font-medium text-soft">· 0–10</span></span>
      <span className="score-date text-soft tabular-nums">{audit ? <time dateTime={audit.auditedAt}>{auditDate(audit.auditedAt)}
        {age && <strong className="block text-base text-amber-950">{age} · не е текущ статус</strong>}
        {stale && <strong className="block text-base">Без връзка</strong>}</time> : audit === null ? "Не се чете" : "Няма данни"}</span>
    </div>
    <div className="score-list">
      {ids.map((id) => {
        const n = audit?.scores[id]?.score;
        const label = id === "jarvis" ? "Muse / Jarvis" : LABELS[id];
        const value = n === undefined ? "няма скор" : `${points(n)} от 10${old ? ", стар одит" : ""}`;
        return <button key={id} type="button" id={`score-${id}`} data-score={id} aria-expanded={selected === id} onClick={() => open(id)}
          title={`${label} · ${value}`}>
          <Dial score={n} />
          <span>{id === "jarvis" && <span className="max-sm:hidden">Muse / </span>}{LABELS[id]}</span>
          <span className="sr-only">{n === undefined ? "" : old ? ", от 10, стар одит" : ", от 10"}</span>
        </button>;
      })}
    </div>
  </section>;
}
