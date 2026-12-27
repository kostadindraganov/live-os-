"use client";

import { CodeXml, Warehouse } from "lucide-react";
import Link from "next/link";
import { useChunk } from "./use-chunk";
const loadGarage = () => import("./garage").then((m) => m.Garage);
import { useSearchParams } from "next/navigation";
import { useEffect, useEffectEvent, useRef } from "react";
import type { Briefing } from "@/lib/briefing";
import type { LatestView } from "@/lib/contract";
import { MAX_EXTRA, WIDE, listOnly } from "@/lib/layout";
import { ACTIVE_LABEL, STATE_LABEL, type NodeState, doubtAbout, mapAncestor, summarize, verdict } from "@/lib/state";
import { BriefButton, useBriefing } from "./briefing";
import { visibleScores } from "@/lib/scores";
import { usePref } from "./prefs";
import { ScoreStrip } from "./score-strip";
import { LiveMap } from "./live-map";
import { useLive, useTree } from "./live-store";
import { BelowMap } from "./below-map";
import { Loading } from "./loading";
import { NodePanel } from "./node-panel";
import { SuppliesPart } from "./supplies";
import { StateMark } from "./state-mark";

const loadBrief = () => import("./brief-panel").then((m) => m.BriefPanel);
const loadScore = () => import("./score-panel").then((m) => m.ScorePanel);

const LEGEND: { state: NodeState; active?: boolean; label: string }[] = [
  { state: "ok", active: true, label: ACTIVE_LABEL },
  { state: "ok", label: STATE_LABEL.ok },
  { state: "blocked", label: STATE_LABEL.blocked },
  { state: "stopped", label: STATE_LABEL.stopped },
  { state: "unknown", label: STATE_LABEL.unknown },
  { state: "not_connected", label: STATE_LABEL.not_connected },
];

export function Overview({ latest, briefing }: { latest: LatestView; briefing: Briefing | null }) {
  const { report, offline } = useBriefing(briefing);
  const nodes = useLive((s) => s.status.nodes);
  const now = useLive((s) => s.now);
  const source = useLive((s) => s.status.source);
  const online = useLive((s) => s.online);
  const doubt = doubtAbout(source, now, online);
  const tree = useTree();
  const params = useSearchParams();
  const selectedId = params.get("node");
  const away = !!report && !selectedId && params.get("view") === "brief";
  const select = (id: string | null) =>
    window.history.pushState(null, "", id ? `/?node=${encodeURIComponent(id)}` : "/");

  /** The control that opened the panel. Moving around inside the panel does not change it. */
  const opener = useRef<string | null>(null);
  const openFrom = (kind: "node" | "row") => (id: string) => {
    opener.current = `[data-${kind}="${CSS.escape(id)}"]`;
    select(id);
  };
  const openOnMapId = selectedId ? mapAncestor(tree, selectedId)?.id : undefined;
  const parking = !selectedId && params.get("view") === "garage";
  const coding = !selectedId && params.get("view") === "coding";
  const { part: Garage, failed: garageFailed, retry: retryGarage } = useChunk(loadGarage, parking);
  const stock = !selectedId && params.get("view") === "supplies";
  const scores = visibleScores(usePref("bots"));
  const score = !selectedId && !away && !parking && !stock && !coding ? scores.find((id) => id === params.get("score")) : undefined;
  const { part: ScorePanel, failed: scoreFailed, retry: retryScore } = useChunk(loadScore, !!score);
  const { part: BriefPanel, failed: briefFailed, retry: retryBrief } = useChunk(loadBrief, away);
  const panelKey = score ? `@${score}` : stock ? "@supplies" : parking ? "@garage" : coding ? "@coding" : away ? "@brief" : openOnMapId;
  const wasOpen = useRef<string | undefined>(undefined);
  useEffect(() => {
    const closed = wasOpen.current;
    wasOpen.current = panelKey;
    if (closed === undefined || panelKey !== undefined) return;
    const find = (selector: string | null) => {
      const element = selector ? document.querySelector<HTMLElement>(selector) : null;
      return element?.checkVisibility() ? element : null; // an MCP may have been folded away meanwhile
    };
    const heading = find("#attention-title");
    if (selectedId === null) {
      // Closed by button or by Back: go back to where it was opened, else to its building, else to the list.
      (find(opener.current) ?? (closed === "@brief" ? find("#brief-open") : null) ?? find(`[data-node="${CSS.escape(closed)}"]`) ?? heading)?.focus();
      opener.current = null;
    } else if (document.activeElement === document.body) {
      // The open part was removed by a refresh and took the focus with it.
      heading?.focus();
    }
  }, [panelKey, selectedId]);

  // Esc closes the open panel, wherever the keyboard is.
  const close = useEffectEvent(() => { if (selectedId !== null || away || parking || stock || score || coding) select(null); });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !document.querySelector("dialog[open]")) close(); }; // a card above the panel closes first
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const { unknown, notConnected, blocked, stopped: allStopped } = summarize(nodes, now);
  // Workers stay inside their building, including when the whole factory is parked.
  const stopped = allStopped.filter((n) => !n.factory || n.kind !== "agent");
  const rest = [
    source.rejected > 0 && `Непрочетени записи: ${source.rejected}.`,
    blocked.length > 0 && unknown.length > 0 && `Без свежи данни: ${unknown.length}.`,
    notConnected.length > 0 && notConnected.length < nodes.length && `Още не са свързани: ${notConnected.length}.`,
  ].filter(Boolean);
  const hidden = Math.max(0, tree.top.filter((n) => !WIDE.spots[n.id] && !n.factory && !listOnly(n.id) && !stopped.includes(n)).length - MAX_EXTRA);

  /** On a phone and a tablet the open part takes the whole screen. The page itself scrolls, nothing inside it. */
  const open = panelKey !== undefined;

  return (
    <div className="lg:grid lg:grid-cols-[minmax(0,1fr)_23rem] lg:gap-x-8">
      <div className="lg:sticky lg:top-4 lg:self-start">
        {/* Said to a screen reader. On the screen the sign in the header says it. */}
        <h1 className="sr-only" data-testid="verdict">{verdict(nodes, now, doubt)}</h1>
        {rest.length > 0 && <p className="sr-only">{rest.join(" ")}</p>}
        <div className={open ? "max-lg:hidden" : ""}>
          <ScoreStrip ids={scores} selected={score} open={(id) => {
            if (score === id) return select(null);
            opener.current = `#score-${id}`;
            window.history.pushState(null, "", `/?score=${id}`);
          }} />
        </div>
        {report && <BriefButton report={report} offline={offline} open={open} onOpen={() => {
          if (away) return select(null);
          opener.current = "#brief-open";
          window.history.pushState(null, "", "/?view=brief");
        }} />}
        {/* Folded, not removed: a map that is drawn again would replay its last movements. */}
        <div className={`map-stage ${open ? "max-lg:invisible max-lg:h-0 max-lg:overflow-hidden" : ""}`} data-map-folded={open} data-coding={coding}>
        <div className="mt-2">
          <div className="over-map mb-2 flex flex-wrap items-center justify-end gap-2 empty:hidden sm:gap-4">
          {stopped.length > 0 && (
            <button type="button" id="garage-open" aria-expanded={parking} title="Гараж" className="btn btn-plain mr-auto px-3"
              onClick={() => {
                if (parking) return select(null);
                opener.current = "#garage-open";
                window.history.pushState(null, "", "/?view=garage");
              }}>
              <Warehouse aria-hidden="true" className="size-5 text-soft" /><span className="sr-only">Гараж, спрени: </span>
              <span key={stopped.length} className="num reveal font-bold">{stopped.length}</span>
            </button>
          )}
          {tree.top.some((n) => n.factory) && <button type="button" id="coding-open" aria-pressed={coding}
            className="btn btn-plain px-3 !text-base tracking-tight aria-pressed:bg-ink! aria-pressed:text-white!" onClick={() => {
              if (coding) return select(null);
              opener.current = "#coding-open";
              window.history.pushState(null, "", "/?view=coding");
            }}><CodeXml className="size-5" aria-hidden="true" />Кодиращи агенти</button>}
          </div>
          <LiveMap selectedId={openOnMapId} onSelect={openFrom("node")} coding={coding} />
        </div>
        {hidden > 0 && (
          <p className="over-map mt-4">
            <Link href="/systems" className="inline-flex min-h-12 items-center font-semibold underline underline-offset-4">
              Още {hidden} нови системи са в списъка
            </Link>
          </p>
        )}
        <ul aria-label="Какво означават знаците" className="over-map mt-12 flex flex-wrap gap-x-6 gap-y-2 text-soft">
          {LEGEND.map((item) => (
            <li key={item.label} className="flex items-center gap-2"><StateMark {...item} /> {item.label}</li>
          ))}
        </ul>
        </div>
      </div>
      <aside className={`over-map ${open ? "" : "max-lg:mt-8"}`} aria-label="Подробности">
        {score ? ScorePanel ? <ScorePanel id={score} close={() => select(null)} />
          : <Loading failed={scoreFailed} retry={retryScore} close={() => select(null)} />
          : stock ? <SuppliesPart close={() => select(null)} />
          : parking ? Garage ? <Garage rows={stopped} select={select} close={() => select(null)} />
          : <Loading failed={garageFailed} retry={retryGarage} close={() => select(null)} />
          : away && report ? BriefPanel ? <BriefPanel report={report} offline={offline} select={select} close={() => select(null)} />
          : <Loading failed={briefFailed} retry={retryBrief} close={() => select(null)} />
          : <NodePanel doubt={doubt} selectedId={selectedId} coding={coding} onSelect={select} onOpen={openFrom("row")} />}
        {/* Stays mounted behind an open part, so that it never comes back with old messages. */}
        <div hidden={open}><BelowMap latest={latest} report={report} offline={offline} onSupplies={() => {
          opener.current = "#supplies-open";
          window.history.pushState(null, "", "/?view=supplies");
        }} /></div>
      </aside>
    </div>
  );
}
