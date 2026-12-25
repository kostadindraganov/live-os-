"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef } from "react";
import { MAX_EXTRA, WIDE } from "@/lib/layout";
import { ACTIVE_LABEL, STATE_LABEL, type NodeState, doubtAbout, mapAncestor, summarize, verdict } from "@/lib/state";
import { LiveMap } from "./live-map";
import { useLive, useTree } from "./live-store";
import { NodePanel } from "./node-panel";
import { StateMark } from "./state-mark";

const LEGEND: { state: NodeState; active?: boolean; label: string }[] = [
  { state: "ok", active: true, label: ACTIVE_LABEL },
  { state: "ok", label: STATE_LABEL.ok },
  { state: "blocked", label: STATE_LABEL.blocked },
  { state: "stopped", label: STATE_LABEL.stopped },
  { state: "unknown", label: STATE_LABEL.unknown },
  { state: "not_connected", label: STATE_LABEL.not_connected },
];

export function Overview() {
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

  const { unknown, notConnected, blocked } = summarize(nodes, now);
  const rest = [
    source.rejected > 0 && `Непрочетени записи: ${source.rejected}.`,
    blocked.length > 0 && unknown.length > 0 && `Без свежи данни: ${unknown.length}.`,
    notConnected.length > 0 && notConnected.length < nodes.length && `Още не са свързани: ${notConnected.length}.`,
  ].filter(Boolean);
  const hidden = Math.max(0, tree.top.filter((n) => !WIDE.spots[n.id]).length - MAX_EXTRA);

  return (
    <div className="lg:grid lg:grid-cols-[minmax(0,1fr)_21rem] lg:gap-x-12">
      <div className="lg:sticky lg:top-4 lg:self-start">
        <h1 className="relative z-10 text-[2.1rem] leading-[1.1] font-extrabold tracking-tight sm:text-5xl" data-testid="verdict">{verdict(nodes, now, doubt)}</h1>
        {rest.length > 0 && <p className="relative z-10 mt-2 text-lg text-soft">{rest.join(" ")}</p>}
        <div className="mt-6 sm:mt-2">
          <LiveMap selectedId={openOnMapId} onSelect={openFrom("node")} />
        </div>
        {hidden > 0 && (
          <p className="mt-3">
            <Link href="/systems" className="inline-flex min-h-12 items-center font-semibold text-cobalt underline underline-offset-4">
              Още {hidden} нови системи са в списъка
            </Link>
          </p>
        )}
        <ul aria-label="Какво означават знаците" className="mt-12 flex flex-wrap gap-x-6 gap-y-2 text-soft">
          {LEGEND.map((item) => (
            <li key={item.label} className="flex items-center gap-2"><StateMark {...item} /> {item.label}</li>
          ))}
        </ul>
      </div>
      <aside className="mt-10 lg:mt-3" aria-label="Подробности">
        <NodePanel doubt={doubt} selectedId={selectedId} onSelect={select} onOpen={openFrom("row")} />
      </aside>
    </div>
  );
}
