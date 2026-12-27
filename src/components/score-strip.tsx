"use client";

import type { CSSProperties } from "react";
import { LABELS, auditDate, oldAudit, points, tone, type ScoreId } from "@/lib/scores";
import { ageText, isStale } from "@/lib/state";
import { useLive } from "./live-store";

/** Small porcelain steps echo the map buildings. The dial is an SVG, not another canvas. */
function Steps() {
  return <svg viewBox="0 0 40 40" className="score-mark" aria-hidden="true" fill="none" stroke="#283952" strokeWidth="1.2" strokeLinejoin="round">
    <path d="M2 25 20 15 38 25 20 35Z" fill="#e1e8f2" stroke="#a7b7cc" />
    <path d="M23 7 30 3 37 7 30 11Z" fill="white" />
    <path d="M23 7V25L30 29V11Z" fill="#b4c5da" /><path d="M30 11 37 7V25L30 29Z" fill="#172640" />
    <path d="M13 15 20 11 27 15 20 19Z" fill="white" />
    <path d="M13 15V28L20 32V19Z" fill="#c8d4e6" /><path d="M20 19 27 15V28L20 32Z" fill="#344963" />
    <path d="M3 23 10 19 17 23 10 27Z" fill="white" />
    <path d="M3 23V29L10 33V27Z" fill="#d9e1ed" /><path d="M10 27 17 23V29L10 33Z" fill="#536d8b" />
  </svg>;
}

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
  return <section aria-label="Скор табло" className="score-strip" data-old={old} data-testid="score-strip">
    <div className="score-heading">
      <Steps />
      <span className="font-bold">{old ? "Стар одит" : "Одит"} <span className="font-medium text-soft">· 0–10</span></span>
      <span className="score-date text-soft tabular-nums">{audit ? <time dateTime={audit.auditedAt}>{auditDate(audit.auditedAt)}
        {(age || stale) && <span className="block text-base font-bold">{stale ? "Без връзка" : age}</span>}</time> : audit === null ? "Не се чете" : "Няма данни"}</span>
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
