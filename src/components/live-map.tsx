"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode, type WheelEvent } from "react";
import { AlertTriangle, ArrowUpRight, ChevronDown, Wrench } from "lucide-react";
import type { NodeView } from "@/lib/contract";
import { factoryView, codingStatus } from "@/lib/coding";
import { NARROW, WIDE, place, listOnly } from "@/lib/layout";
import { isActive, isUnit, nodeStatusText, scopeText, stateOf, type NodeState, type Tree } from "@/lib/state";
import { isStale } from "@/lib/state";
import { useLive, useTree } from "./live-store";
import { usePref } from "./prefs";
import { NodeIcon, StateTile } from "./tile";
import { ProblemActions } from "./problem-actions";
import { Num } from "./num";

const STATE_STROKE: Record<NodeState, string> = {
  ok: "#16a34a", blocked: "#c0261a", affected: "#2563eb", snoozed: "#7c3aed", unknown: "#6b7280", stopped: "#6b7280", not_connected: "#6b7280",
};

const LABEL: Record<NodeState, string> = {
  ok: "Изправен", blocked: "Проблем", affected: "Засегнат", snoozed: "Заглушен", unknown: "Неизвестно", stopped: "Спрян", not_connected: "Не е свързан",
};

/** The map's own status word for a unit, system or agent: it may differ from the raw state. */
function unitLabel(node: NodeView, now: number): string {
  const s = stateOf(node, now);
  if (node.garageId) return "В гаража";
  if (node.factory && node.kind === "agent") return codingStatus(node, now).label;
  if (s === "ok") return node.issues || node.advisory ? "С предупреждения" : nodeStatusText(node, now);
  return LABEL[s];
}

/** Small caption facts for a unit: scope and tool count, never the raw state again. */
function UnitFacts({ node, now, count }: { node: NodeView; now: number; count?: number }) {
  const s = stateOf(node, now);
  const stale = s === "unknown" && node.observedAt && isStale(node.observedAt, now);
  const scope = scopeText(node.scope);
  return (
    <>
      {scope && <span>{scope}</span>}
      {node.gatewayName && <span className="opacity-80">{node.gatewayName}</span>}
      {count !== undefined && (
        <span data-tools={count} className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap">
          <Wrench aria-hidden="true" className="size-3 shrink-0" />
          <span className="num whitespace-nowrap">{count}</span>
        </span>
      )}
      {node.mapHidden && <span>Скрита от картата</span>}
      {stale && <span>стари данни</span>}
    </>
  );
}

function UnitTile({ node, onSelect, now }: { node: NodeView; onSelect: (id: string) => void; now: number }) {
  const s = stateOf(node, now);
  const active = isActive(node, now);
  const label = node.mapHidden && s === "unknown" ? "Скрито от картата" : unitLabel(node, now);
  return (
    <button
      type="button"
      data-node={node.id}
      onClick={() => onSelect(node.id)}
      aria-label={`${node.label}: ${label}`}
      className="map-unit text-left"
      style={{ "--w": "min(11rem, 30vw)" } as CSSProperties}
    >
      <span className="flex items-start gap-1.5">
        <span className="mt-0.5 size-2 shrink-0 rounded-full" style={{ background: STATE_STROKE[s] }} aria-hidden="true" />
        <span className="min-w-0 flex-1">
          <span className="map-name block">{node.label}</span>
          <span className="map-unit-facts map-meta mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
            <UnitFacts node={node} now={now} count={node.toolsCount} />
          </span>
        </span>
      </span>
    </button>
  );
}

/** A system on the map: its tile, a live state, and any problem inside it. */
function SystemNode({ node, onSelect, now, tree }: { node: NodeView; onSelect: (id: string) => void; now: number; tree: Tree }) {
  const factory = factoryView(tree, node, now, true);
  const s = factory?.state ?? stateOf(node, now);
  const active = factory?.working ?? isActive(node, now);
  const label = factory?.label ?? unitLabel(node, now);
  const blocked = factory ? factory.problems : 0;
  return (
    <div data-node={node.id} className="map-block" style={{ "--w": "min(12rem, 32vw)" } as CSSProperties}>
      <button type="button" onClick={() => onSelect(node.id)} className="flex w-full flex-col items-center gap-1 rounded-xl px-2 py-2 text-center" aria-label={`${node.label}: ${label}`}>
        <NodeIcon node={node} state={s} active={active} />
        <span className="map-name">{node.label}</span>
        <span className="map-meta flex items-center gap-1">
          {blocked > 0 && <AlertTriangle aria-hidden="true" className="size-3" style={{ color: STATE_STROKE.blocked }} />}
          {label}
        </span>
      </button>
      {blocked > 0 && (
        <span className="sr-only">{blocked} от {factory?.total} с грешка</span>
      )}
    </div>
  );
}

function NodeIcon({ node, state, active }: { node: NodeView; state: NodeState; active: boolean }) {
  return (
    <span className={`relative flex size-9 items-center justify-center rounded-xl ${active ? "busy-pulse" : ""}`}>
      <StateTile state={state} active={active} />
    </span>
  );
}

/** A button that opens a system's details from the map. */
function SelectButton({ node, onSelect, children }: { node: NodeView; onSelect: (id: string) => void; children: ReactNode }) {
  return (
    <button type="button" data-node={node.id} onClick={() => onSelect(node.id)} className="text-left">
      {children}
    </button>
  );
}

export function LiveMap() {
  const router = useRouter();
  const params = useSearchParams();
  const tree = useTree();
  const now = useLive((s) => s.now);
  const mode = usePref("map");
  const [showAll, setShowAll] = useState(false);
  const [zoom, setZoom] = useState(1);
  const wrapRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; zoom: number } | null>(null);

  const units = useMemo(() => [...tree.byId.values()].filter(isUnit).map(n => n.id), [tree]);
  const ids = useMemo(() => [...tree.top.map(n => n.id), ...[...tree.byId.values()].filter(n => n.kind === "system").map(n => n.id)], [tree]);
  const showVault = params.get("vault") === "1";
  const hidden = ids.filter(id => {
    const n = tree.byId.get(id);
    return n && (listOnly(id, showVault) || n.mapHidden);
  });

  // Which plan: narrow screens get the taller, fewer-column layout.
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 640px)");
    const apply = () => setNarrow(mq.matches);
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, []);

  const plan = narrow ? NARROW : WIDE;
  const placed = useMemo(() => place(plan, ids, units, showAll, showVault), [plan, ids, units, showAll, showVault]);
  const aspect = placed.rows * plan.rowRatio;
  const width = `max(100%, ${(aspect * 100 / 0.72).toFixed(2)}cqw)`;

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    drag.current = { x: e.clientX, y: e.clientY, zoom };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    const dx = (e.clientX - drag.current.x) / 80;
    setZoom(Math.min(2.2, Math.max(0.7, drag.current.zoom * (1 + dx))));
  };
  const endDrag = () => { drag.current = null; };
  const onWheel = (e: WheelEvent<HTMLDivElement>) => {
    e.preventDefault();
    setZoom(z => Math.min(2.2, Math.max(0.7, z * (1 - e.deltaY / 900))));
  };

  return (
    <div className="flex flex-col gap-3">
      <div
        ref={wrapRef}
        className="map-card relative isolate overflow-hidden"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onWheel={onWheel}
        style={{ touchAction: "none" }}
      >
        <div className="map-grid absolute inset-0" aria-hidden="true" />
        <div
          className="map-world"
          style={{ transform: `scale(${zoom})` }}
        >
          <div className="relative w-full" style={{ aspectRatio: `1 / ${Math.max(aspect, 0.45)}`, containerType: "inline-size", width }}>
            {ids.filter(id => !hidden.includes(id)).map((id) => {
              const node = tree.byId.get(id);
              const spot = placed.spots.get(id);
              if (!node || !spot) return null;
              if (isUnit(node)) return null;
              const style = { left: `${spot.x}%`, top: `${spot.y}%` } as CSSProperties;
              return (
                <div key={id} style={style} className="absolute">
                  <SystemNode node={node} onSelect={(nodeId) => router.push(`/?node=${encodeURIComponent(nodeId)}`)} now={now} tree={tree} />
                </div>
              );
            })}
            {units.filter(id => !hidden.includes(id)).map((id) => {
              const node = tree.byId.get(id);
              const spot = placed.spots.get(id);
              if (!node || !spot) return null;
              const style = { left: `${spot.x}%`, top: `${spot.y}%` } as CSSProperties;
              return (
                <div key={id} style={style} className="absolute">
                  <UnitTile node={node} onSelect={(nodeId) => router.push(`/?node=${encodeURIComponent(nodeId)}`)} now={now} />
                </div>
              );
            })}
          </div>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={() => setShowAll(s => !s)} className="min-h-11 rounded-lg border border-edge bg-white px-3 text-sm font-semibold">
          {showAll ? "Покажи по-малко" : `Покажи всички (${units.length})`}
        </button>
        <button type="button" onClick={() => setZoom(1)} className="min-h-11 rounded-lg border border-edge bg-white px-3 text-sm font-semibold">
          Затвори
        </button>
      </div>
    </div>
  );
}
