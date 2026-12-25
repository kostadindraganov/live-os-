"use client";

import { CircleAlert, CircleCheckBig, OctagonX } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useEffectEvent, useRef } from "react";
import type { LatestView } from "@/lib/contract";
import { MAX_EXTRA, WIDE } from "@/lib/layout";
import { ACTIVE_LABEL, STATE_LABEL, type NodeState, doubtAbout, mapAncestor, summarize, verdict } from "@/lib/state";
import { Latest } from "./latest";
import { LiveMap } from "./live-map";
import { useLive, useTree } from "./live-store";
import { NodePanel } from "./node-panel";
import { StateMark } from "./state-mark";
import { PROBLEM, Tile } from "./tile";

const LEGEND: { state: NodeState; active?: boolean; label: string }[] = [
  { state: "ok", active: true, label: ACTIVE_LABEL },
  { state: "ok", label: STATE_LABEL.ok },
  { state: "blocked", label: STATE_LABEL.blocked },
  { state: "stopped", label: STATE_LABEL.stopped },
  { state: "unknown", label: STATE_LABEL.unknown },
  { state: "not_connected", label: STATE_LABEL.not_connected },
];

export function Overview({ latest }: { latest: LatestView }) {
  const nodes = useLive((s) => s.status.nodes);
  const now = useLive((s) => s.now);
  const source = useLive((s) => s.status.source);
  const online = useLive((s) => s.online);
  const doubt = doubtAbout(source, now, online);
  const tree = useTree();
  const selectedId = useSearchParams().get("node");
  const select = (id: string | null) =>
    window.history.pushState(null, "", id ? `/?node=${encodeURIComponent(id)}` : "/");

  /** The control that opened the panel. Moving around inside the panel does not change it. */
  const opener = useRef<string | null>(null);
  const openFrom = (kind: "node" | "row") => (id: string) => {
    opener.current = `[data-${kind}="${CSS.escape(id)}"]`;
    select(id);
  };
  const openOnMapId = selectedId ? mapAncestor(tree, selectedId)?.id : undefined;
  const wasOpen = useRef<string | undefined>(undefined);
  useEffect(() => {
    const closed = wasOpen.current;
    wasOpen.current = openOnMapId;
    if (closed === undefined || openOnMapId !== undefined) return;
    const find = (selector: string | null) => {
      const element = selector ? document.querySelector<HTMLElement>(selector) : null;
      return element?.checkVisibility() ? element : null; // an MCP may have been folded away meanwhile
    };
    const heading = find("#attention-title");
    if (selectedId === null) {
      // Closed by button or by Back: go back to where it was opened, else to its building, else to the list.
      (find(opener.current) ?? find(`[data-node="${CSS.escape(closed)}"]`) ?? heading)?.focus();
      opener.current = null;
    } else if (document.activeElement === document.body) {
      // The open part was removed by a refresh and took the focus with it.
      heading?.focus();
    }
  }, [openOnMapId, selectedId]);

  // Esc closes the open panel, wherever the keyboard is.
  const close = useEffectEvent(() => { if (selectedId !== null) select(null); });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !document.querySelector("dialog[open]")) close(); }; // a card above the panel closes first
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const { unknown, notConnected, blocked } = summarize(nodes, now);
  // Green only when nothing is in doubt. Grey says "we do not know", never "fine".
  const sign = blocked.length > 0 ? [OctagonX, PROBLEM] as const
    : doubt || unknown.length > 0 || notConnected.length === nodes.length ? [CircleAlert, "#6b7a94"] as const : [CircleCheckBig, "#1f8a5b"] as const;
  const rest = [
    source.rejected > 0 && `Непрочетени записи: ${source.rejected}.`,
    blocked.length > 0 && unknown.length > 0 && `Без свежи данни: ${unknown.length}.`,
    notConnected.length > 0 && notConnected.length < nodes.length && `Още не са свързани: ${notConnected.length}.`,
  ].filter(Boolean);
  const hidden = Math.max(0, tree.top.filter((n) => !WIDE.spots[n.id]).length - MAX_EXTRA);

  /** On a phone and a tablet the open part takes the whole screen. The page itself scrolls, nothing inside it. */
  const open = openOnMapId !== undefined;
  const full = open ? "max-lg:sr-only" : "";

  return (
    <div className="lg:grid lg:grid-cols-[minmax(0,1fr)_23rem] lg:gap-x-8">
      <div className="lg:sticky lg:top-4 lg:self-start">
        <h1 className={`over-map flex items-center gap-4 text-[2.1rem] leading-[1.1] font-extrabold tracking-tight sm:text-5xl ${full}`} data-testid="verdict"><Tile Icon={sign[0]} color={sign[1]} className="size-13 sm:size-14" />{verdict(nodes, now, doubt)}</h1>
        {rest.length > 0 && <p className={`over-map mt-2 text-lg text-soft ${full}`}>{rest.join(" ")}</p>}
        {blocked.length > 0 && !open && (
          <a href="#attention-title" className="over-map btn btn-plain mt-3 lg:hidden">Виж грешките</a>
        )}
        {/* Folded, not removed: a map that is drawn again would replay its last movements. */}
        <div className={`map-stage ${open ? "max-lg:invisible max-lg:h-0 max-lg:overflow-hidden" : ""}`} data-map-folded={open}>
        <div className="mt-3 sm:mt-2">
          <LiveMap selectedId={openOnMapId} onSelect={openFrom("node")} />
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
      <aside className={`over-map ${open ? "lg:mt-4" : "mt-8 lg:mt-4"}`} aria-label="Подробности">
        <NodePanel doubt={doubt} selectedId={selectedId} onSelect={select} onOpen={openFrom("row")} />
        {/* Stays mounted behind an open part, so that it never comes back with old messages. */}
        <div hidden={open}><Latest initial={latest} /></div>
      </aside>
    </div>
  );
}
