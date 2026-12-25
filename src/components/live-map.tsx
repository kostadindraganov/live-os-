"use client";

import { type CSSProperties, useEffect, useState } from "react";
import type { NodeView } from "@/lib/contract";
import { NARROW, type Plan, WIDE, place } from "@/lib/layout";
import { ACTIVE_LABEL, STATE_LABEL, ageText, blockedInsideText, descendants, isActive, stateOf } from "@/lib/state";
import { Building, type Peg } from "./building";
import { useLive, useLiveStore, useTree } from "./live-store";

const RANK = { blocked: 0, unknown: 1, ok: 2, not_connected: 3 } as const;

/** White contour steps, like a relief map cast in porcelain. Decoration only. */
const contour = (cx: number, cy: number, rx: number, ry: number, seed: number) => {
  const points = Array.from({ length: 10 }, (_, i) => {
    const angle = (i / 10) * Math.PI * 2;
    const wobble = 1 + 0.13 * Math.sin(seed + i * 2.4) + 0.07 * Math.cos(seed * 2 + i * 4.1);
    return [cx + Math.cos(angle) * rx * wobble, cy + Math.sin(angle) * ry * wobble] as const;
  });
  const mid = (a: readonly [number, number], b: readonly [number, number]) =>
    `${((a[0] + b[0]) / 2).toFixed(2)},${((a[1] + b[1]) / 2).toFixed(2)}`;
  const at = (i: number) => points[i % points.length]!;
  return `M${mid(at(9), at(0))} ${points.map((p, i) => `Q${p[0].toFixed(2)},${p[1].toFixed(2)} ${mid(p, at(i + 1))}`).join(" ")}Z`;
};

function Terrain({ height }: { height: number }) {
  const steps = [0, 1, 2, 3, 4].map((i) =>
    contour(50 + i * 0.8, height * 0.47 - i * 0.6, 53 - i * 8.5, height * (0.53 - i * 0.085), 1.7 + i * 0.35),
  );
  const tones = ["#f1f4f8", "#f4f6fa", "#f7f9fc", "#fafbfd", "#ffffff"];
  return steps.map((d, i) => (
    <g key={i}>
      <path d={d} fill="#d3dbe7" transform="translate(0.25 0.55)" />
      <path d={d} fill={tones[i]} />
    </g>
  ));
}

/**
 * The snapshot whose traffic pulse is playing here, if any. The shared store records the start and
 * which map started it. So leaving halfway and coming back, as a new map, does not play it again.
 */
function usePulse(): [playing: string | null, finish: () => void] {
  const store = useLiveStore();
  const [map] = useState(() => Symbol("map"));
  const generation = useLive((s) => s.status.source.generatedAt);
  const playing = useLive((s) => (s.pulse.map === map ? s.pulse.generation : null));
  useEffect(() => {
    if (generation !== store.getState().pulse.generation) store.setState({ pulse: { generation, map } });
  }, [generation, map, store]);
  return [playing, () => store.setState({ pulse: { generation, map: null } })];
}

function Ground({ plan, ids, className, pulse, onPulseEnd }: {
  plan: Plan;
  ids: string[];
  className: string;
  pulse: string | null;
  onPulseEnd: () => void;
}) {
  const links = useLive((s) => s.status.links);
  const now = useLive((s) => s.now);
  const { byId } = useTree();
  const { rows, spots } = place(plan, ids);
  const height = rows * plan.rowRatio * 100;
  const scale = plan === NARROW ? 2.1 : 1;

  return (
    <svg className={`absolute inset-0 size-full overflow-visible ${className}`} viewBox={`0 0 100 ${height}`} aria-hidden="true">
      <Terrain height={height} />
      {links.map((link) => {
        const [a, b] = [spots.get(link.from), spots.get(link.to)];
        const [from, to] = [byId.get(link.from), byId.get(link.to)];
        if (!a || !b || !from || !to) return null;
        const [ay, by] = [(a.y / 100) * height, (b.y / 100) * height];
        // Bend sideways only when a third building stands on the straight way.
        const inTheWay = [...spots].some(([id, s]) =>
          id !== link.from && id !== link.to && Math.abs(a.x - b.x) < 5 && Math.abs(s.x - a.x) < 5 &&
          s.y > Math.min(a.y, b.y) && s.y < Math.max(a.y, b.y));
        const bend = inTheWay ? (plan === NARROW ? 34 : 14) : 0;
        const d = `M${a.x},${ay} Q${(a.x + b.x) / 2 + bend},${(ay + by) / 2} ${b.x},${by}`;
        const states = [stateOf(from, now), stateOf(to, now)];
        const stale = states.includes("unknown") || states.includes("not_connected");
        const live = link.active && !stale;
        return (
          <g key={`${link.from}>${link.to}`} data-link={live ? "active" : stale ? "stale" : "idle"}>
            <path className="path-bed" d={d} strokeWidth={1.35 * scale} transform="translate(0 0.18)" />
            <path className="path-top" d={d} strokeWidth={1.05 * scale} />
            {stale && <path className="path-stale" d={d} strokeWidth={0.22 * scale} />}
            {live && <path className="path-live" d={d} strokeWidth={0.42 * scale} />}
            {live && pulse && (
              <path
                key={pulse}
                className="path-pulse"
                d={d}
                pathLength={100}
                strokeWidth={0.42 * scale}
                onAnimationEnd={onPulseEnd}
              />
            )}
          </g>
        );
      })}
    </svg>
  );
}

function MapNode({ node, narrow, wide, pressed, onSelect }: {
  node: NodeView;
  narrow: { x: number; y: number };
  wide: { x: number; y: number };
  pressed: boolean;
  onSelect: (id: string) => void;
}) {
  const now = useLive((s) => s.now);
  const tree = useTree();
  const state = stateOf(node, now);
  const below = descendants(tree, node.id);
  const pegs: Peg[] = below
    .map((n) => ({ id: n.id, state: stateOf(n, now), active: isActive(n, now) }))
    .sort((a, b) => RANK[a.state] - RANK[b.state]);
  const blocked = [node, ...below].filter((n) => stateOf(n, now) === "blocked").length;
  const issues = [node, ...below].reduce((sum, n) => sum + (stateOf(n, now) === "ok" ? n.issues : 0), 0);

  const line =
    state === "unknown" && node.observedAt ? `Няма данни ${ageText(node.observedAt, now).replace("преди ", "")}`
    : state === "ok" && blocked > 0 ? blockedInsideText(blocked)
    : isActive(node, now) ? ACTIVE_LABEL
    : STATE_LABEL[state];

  return (
    <button
      type="button"
      className="map-node flex flex-col items-center text-center"
      style={{ "--nx": `${narrow.x}%`, "--ny": `${narrow.y}%`, "--wx": `${wide.x}%`, "--wy": `${wide.y}%` } as CSSProperties}
      data-core={node.id === "archestra"}
      data-node={node.id}
      data-state={state}
      aria-pressed={pressed}
      onClick={() => onSelect(node.id)}
    >
      <span className="relative block">
        <Building id={node.id} state={state} active={isActive(node, now)} pegs={pegs} />
        {blocked > 0 ? (
          <span className="num map-badge grid size-7 place-items-center rounded-full bg-blocked text-base font-bold text-white ring-3 ring-white">
            {blocked}
            <span className="sr-only"> спрени</span>
          </span>
        ) : issues > 0 ? (
          <span className="num map-badge grid size-6 place-items-center rounded-full border-2 border-soft bg-white text-sm font-bold text-ink">
            {issues}
            <span className="sr-only"> дребни грешки</span>
          </span>
        ) : null}
      </span>
      <span className="map-label halo mt-0.5 text-[0.95rem] leading-tight font-bold sm:text-[1.05rem]">{node.label}</span>
      <span className={`map-label halo text-[0.82rem] leading-tight sm:text-[0.95rem] ${blocked > 0 ? "font-semibold text-blocked" : "text-soft"}`}>
        {line}
      </span>
    </button>
  );
}

export function LiveMap({ selectedTopId, onSelect }: { selectedTopId: string | undefined; onSelect: (id: string) => void }) {
  const { top } = useTree();
  const ids = top.map((n) => n.id);
  const [pulse, endPulse] = usePulse();
  const narrow = place(NARROW, ids);
  const wide = place(WIDE, ids);
  return (
    <div
      className="map"
      style={{ "--ratio-narrow": narrow.rows * NARROW.rowRatio, "--ratio-wide": wide.rows * WIDE.rowRatio } as CSSProperties}
    >
      <Ground plan={NARROW} ids={ids} className="map-layer-narrow" pulse={pulse} onPulseEnd={endPulse} />
      <Ground plan={WIDE} ids={ids} className="map-layer-wide" pulse={pulse} onPulseEnd={endPulse} />
      {top.map((node) => {
        const [n, w] = [narrow.spots.get(node.id), wide.spots.get(node.id)];
        if (!n || !w) return null;
        return <MapNode key={node.id} node={node} narrow={n} wide={w} pressed={node.id === selectedTopId} onSelect={onSelect} />;
      })}
    </div>
  );
}
