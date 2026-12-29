"use client";

import Link from "next/link";
import { TriangleAlert, Wrench } from "lucide-react";
import { type CSSProperties, useEffect, useState, useSyncExternalStore } from "react";
import type { NodeView } from "@/lib/contract";
import { isCore, PILLAR_IDS } from "@/lib/pillars";
import { bgNumber } from "@/lib/numbers";
import { factoryView } from "@/lib/coding";
import { FactoryCaption } from "./factory-caption";
import { receivers } from "@/lib/flow";
import { NARROW, type Placed, type Plan, WIDE, place } from "@/lib/layout";
import {
  ACTIVE_LABEL, STATE_LABEL, WARNING_LABEL, ageText, blockedInsideText, countStoppedParts, descendants, dockOrder, doubtAbout, isActive, isStale, isUnit, nodeStatusText, scopeText, stateOf, stoppedInsideText,
} from "@/lib/state";
import { Building, type Peg, glazeOf } from "./miniature";
import { TrafficDots } from "./traffic-dots";
import { useLive, useLiveStore, useTree } from "./live-store";

const RANK = { blocked: 0, affected: 1, snoozed: 1, stopped: 1, unknown: 2, ok: 3, not_connected: 4 } as const;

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

/** The road from Archestra: down between the columns, then along the row to the unit. */
function road(plan: Plan, from: { x: number; y: number }, to: { x: number; y: number }): string {
  const x = plan.dock.trunk;
  const turn = plan === NARROW ? 4 : 1.6;
  const side = to.x < x ? -turn : turn;
  return `M${from.x},${from.y} Q${x},${from.y + turn * 2} ${x},${from.y + turn * 5} L${x},${to.y - turn} Q${x},${to.y} ${x + side},${to.y} L${to.x},${to.y}`;
}

function Ground({ plan, placed, units, className, pulse, onPulseEnd }: {
  plan: Plan;
  placed: Placed;
  units: NodeView[];
  className: string;
  pulse: string | null;
  onPulseEnd: () => void;
}) {
  const links = useLive((s) => s.status.links);
  const now = useLive((s) => s.now);
  const { byId } = useTree();
  const fresh = useLive(({ status: { source }, now, online }) => source.state === "ok" && !!source.generatedAt && !doubtAbout(source, now, online));
  const { rows, spots } = placed;
  const height = rows * plan.rowRatio * 100;
  const scale = plan === NARROW ? 2.1 : 1;

  const core = spots.get("archestra");
  const roads = !core ? [] : units.flatMap((unit) => {
    const at = spots.get(unit.id);
    if (!at) return [];
    const d = road(plan, { x: core.x, y: (core.y / 100) * height }, { x: at.x, y: (at.y / 100) * height });
    return [{ id: unit.id, d, live: isActive(unit, now), failed: unit.failed }];
  });
  const all = roads.map((r) => r.d).join(" ");
  const systems = links.flatMap((link) => {
    const [a, b] = [spots.get(link.from), spots.get(link.to)];
    const [from, to] = [byId.get(link.from), byId.get(link.to)];
    if (!a || !b || !from || !to) return [];
    const [ay, by] = [(a.y / 100) * height, (b.y / 100) * height];
    // Bend sideways only when a third building stands on the straight way.
    const inTheWay = [...spots].some(([id, s]) =>
      id !== link.from && id !== link.to && Math.abs(a.x - b.x) < 5 && Math.abs(s.x - a.x) < 5 &&
      s.y > Math.min(a.y, b.y) && s.y < Math.max(a.y, b.y));
    const bend = inTheWay ? (plan === NARROW ? 34 : 14) : 0;
    const id = `${link.from}>${link.to}`;
    const outward = link.from === "archestra";
    // A dedicated lane between Corpus above and ops-scripts below, in both directions.
    const lane = height / rows;
    const via = plan === WIDE && /^(archestra>omnigraph|omnigraph>archestra)$/.test(id)
      ? `Q${outward ? 54 : 86},${lane} ${outward ? 61 : 81},${lane} H${outward ? 81 : 61} Q${outward ? 86 : 54},${lane}`
      : `Q${(a.x + b.x) / 2 + bend},${(ay + by) / 2}`;
    const states = [stateOf(from, now), stateOf(to, now)];
    const stale = states.includes("stopped") || states.includes("unknown") || states.includes("not_connected");
    return [{
      id, d: `M${a.x},${ay} ${via} ${b.x},${by}`,
      stale, live: link.active && !stale, failed: link.failed,
    }];
  });
  const streams = fresh ? [...roads, ...systems].filter((r) => r.live) : [];

  // On a small map the rows are taller than drawn. The ground stretches with them, so the roads still end at the buildings.
  return (
    <>
    <svg className={`absolute inset-0 size-full overflow-visible ${className}`} viewBox={`0 0 100 ${height}`} preserveAspectRatio="none" aria-hidden="true">
      <use href="#map-relief" width="100%" height="100%" />
      {roads.length > 0 && (
        <g data-roads={roads.length}>
          <path className="path-bed" d={all} strokeWidth={0.95 * scale} transform="translate(0 0.18)" />
          <path className="path-top" d={all} strokeWidth={0.7 * scale} />
          {roads.filter((r) => r.live).map((r) => (
            <g key={r.id} data-road={r.id}>
              <path className="path-live" d={r.d} strokeWidth={0.32 * scale} />
            </g>
          ))}
        </g>
      )}
      {systems.map(({ id, d, live, stale }) => (
        <g key={id} data-link-id={id} data-link={live ? "active" : stale ? "stale" : "idle"}>
          <path className="path-bed" d={d} strokeWidth={1.35 * scale} transform="translate(0 0.18)" />
          <path className="path-top" d={d} strokeWidth={1.05 * scale} />
          {stale && <path className="path-stale" d={d} strokeWidth={0.22 * scale} />}
          {live && <path className="path-live" d={d} strokeWidth={0.42 * scale} />}
        </g>
      ))}
    </svg>
    {streams.length > 0 && (
      <svg className={`absolute inset-0 size-full ${className}`} viewBox={`0 0 100 ${height}`} preserveAspectRatio="none" aria-hidden="true">
        <TrafficDots tracks={streams} size={0.88 * scale} />
      </svg>
    )}
    {pulse && streams.length > 0 && (
      <svg key={pulse} data-streams={streams.length} className={`flow-layer absolute inset-0 size-full overflow-visible ${className}`} viewBox={`0 0 100 ${height}`} preserveAspectRatio="none" aria-hidden="true"
        onAnimationEnd={onPulseEnd}>
        {streams.map(({ id, d, failed }) => (
          <g key={id} className="flow" data-stream={id} data-failed={failed === true}>
            <path className="flow-tail flow-glow" d={d} pathLength={100} strokeWidth={1.7 * scale} />
            <path className="flow-tail" d={d} pathLength={100} strokeWidth={0.5 * scale} />
            <path className="flow-body" d={d} pathLength={100} strokeWidth={0.95 * scale} />
            <path className="flow-head" d={d} pathLength={100} strokeWidth={0.5 * scale} />
          </g>
        ))}
      </svg>
    )}
    </>
  );
}

/** What a healthy MCP shows under its name: how many tools it gives, and to whom. */
function UnitFacts({ toolsCount, warning }: { toolsCount?: number; warning: boolean }) {
  return (
    <span className="flex flex-wrap items-center justify-center gap-x-1">
      <span className="whitespace-nowrap">MCP {!warning && <span aria-hidden="true">✓</span>}<span className="sr-only">: {warning ? WARNING_LABEL : STATE_LABEL.ok}. </span></span>
      {toolsCount !== undefined && (
        <span className="inline-flex items-center gap-0.5" data-tools={toolsCount}>
          <Wrench aria-hidden="true" className="size-4" />
          <span className="num">{bgNumber.format(toolsCount)}</span>
          <span className="sr-only"> инструмента. </span>
        </span>
      )}
    </span>
  );
}

const WAVE = { affected: "#78869d", snoozed: "#78869d", blocked: "var(--color-blocked)", stopped: "#78869d", unknown: "#78869d", not_connected: "#78869d" } as const;

function MapNode({ node, narrow, wide, pressed, coding, pulse, receives, isNew, onSelect }: {
  node: NodeView;
  narrow: { x: number; y: number } | undefined;
  wide: { x: number; y: number } | undefined;
  pressed: boolean;
  coding?: boolean;
  /** A stream ends here, so it moves when the first packet arrives. */
  receives: boolean;
  /** The snapshot whose traffic is being shown right now, if any. */
  pulse: string | null;
  /** It was not there when the map was opened. */
  isNew: boolean;
  onSelect: (id: string) => void;
}) {
  const now = useLive((s) => s.now);
  const tree = useTree();
  const factory = factoryView(tree, node, now, true);
  const actual = factory?.state ?? stateOf(node, now);
  // Grouping or snoozing an alarm does not recolour a failed CORE building.
  const state = isCore(node.id) && (actual === "affected" || actual === "snoozed") ? "blocked" : actual;
  const unit = isUnit(node);
  const active = isActive(node, now);
  const moving = pulse !== null && (active || receives) && state === "ok";
  const late = receives ? "on-arrival" : "";
  // A change of state is an event too. It is noticed here once and shown once.
  const [shown, setShown] = useState({ state, changes: 0 });
  if (shown.state !== state) setShown({ state, changes: shown.changes + 1 });
  const [arriving, setArriving] = useState(isNew);
  const inside = factory || state === "stopped" ? [] : descendants(tree, node.id);
  // MCP servers stand on the map themselves, so Archestra does not count their faults a second time.
  const below = inside.filter((n) => !n.mapHidden && !isUnit(n) && stateOf(n, now) !== "stopped");
  const hubStopped = node.id === "archestra" ? countStoppedParts(inside, now) : 0;
  const pegs: Peg[] = factory ? (pressed || coding ? factory.members : [])
    .map((m) => ({ id: m.node.id, state: m.state, active: m.working })) : below
    .map((n) => ({ id: n.id, state: stateOf(n, now), active: isActive(n, now) }))
    .sort((a, b) => RANK[a.state] - RANK[b.state]);
  const blocked = factory?.problems ?? [node, ...below].filter((n) => stateOf(n, now) === "blocked").length;
  const issues = [node, ...below].reduce((sum, n) => sum + (stateOf(n, now) === "ok" ? n.issues : 0), 0);

  const line =
    state === "unknown" && node.observedAt && isStale(node.observedAt, now) ? `Няма данни ${ageText(node.observedAt, now).replace("преди ", "")}`
    : state === "ok" && blocked > 0 && node.id !== "coolify" ? blockedInsideText(blocked)
    : unit ? state === "ok" ? <UnitFacts toolsCount={node.toolsCount} warning={!!(node.issues || node.advisory)} /> : `MCP: ${STATE_LABEL[state]}`
    : node.id === "coolify" ? `Система: ${nodeStatusText(node, now)}`
    : state === "ok" && node.advisory ? node.id === "brain" || node.id === "omnigraph" ? "Частични данни" : "За преглед"
    : state === "ok" && hubStopped > 0 ? <>{stoppedInsideText(hubStopped)}<span className="sr-only">. Услуга: {nodeStatusText(node, now)}.</span></>
    : state === "ok" && (node.id === "brain" || node.id === "register") ? "Отговаря"
    : active ? ACTIVE_LABEL
    : state === actual ? nodeStatusText(node, now) : STATE_LABEL[state];

  const scope = scopeText(node.scope);
  return (
    <button
      type="button"
      className={`map-node flex flex-col items-center text-center ${unit ? "map-unit" : ""} ${narrow ? "" : "only-wide"} ${wide ? "" : "only-narrow"}`}
      style={{ "--nx": `${narrow?.x}%`, "--ny": `${narrow?.y}%`, "--wx": `${wide?.x}%`, "--wy": `${wide?.y}%` } as CSSProperties}
      data-core={node.id === "archestra"}
      data-factory={node.factory}
      data-node={node.id}
      title={unit ? node.label : undefined}
      data-state={state}
      data-root={state === "affected" ? node.cause?.root : undefined}
      aria-pressed={pressed}
      onClick={() => onSelect(node.id)}
    >
      <span className={`relative block ${arriving ? "arrive" : ""}`} onAnimationEnd={(e) => e.animationName === "arrive" && setArriving(false)}>
        {shown.changes > 0 && (
          <span key={`change ${shown.changes}`} className="wave" data-event="state" style={{ "--wave": state === "ok" ? glazeOf(node.id) : WAVE[state] } as CSSProperties} />
        )}
        {moving && <span key={`wave ${pulse}`} className={`wave ${late}`} data-event="traffic" style={{ "--wave": "var(--color-cobalt)" } as CSSProperties} />}
        <span key={moving ? pulse : "still"} className={`block ${moving ? `hop ${late}` : ""}`}>
          <Building id={node.id} shape={unit ? "mcp" : node.id} state={state} active={active} pegs={pegs} />
        </span>
        {!unit && blocked > 0 && (node.id !== "coolify" || state === "blocked") ? (
          <span className="num map-badge grid size-7 place-items-center rounded-full bg-blocked text-base font-bold text-white ring-3 ring-white">
            {blocked}
            <span className="sr-only font-sans"> с проблем</span>
          </span>
        ) : state === "ok" && (issues > 0 || node.advisory) ? (
          <span className="map-warning grid size-7 place-items-center rounded-full bg-[#fff1b8] text-[#5e4300] shadow-sm" data-map-warning>
            <TriangleAlert aria-hidden="true" className="size-5" />
            <span className="sr-only">Предупреждение{issues > 0 ? `: ${issues}` : ""}</span>
          </span>
        ) : null}
      </span>
      <span className={`map-label halo mt-0.5 leading-tight font-bold ${unit ? "mcp-name text-base" : "text-base sm:text-[1.05rem]"}`}>{node.label}</span>
      {factory ? <FactoryCaption view={factory} /> : <span className={`map-label halo leading-tight text-base ${blocked > 0 ? "font-semibold text-blocked" : "text-soft"}`}>
        {line}
      </span>}
      <span data-scope={node.scope ?? ""} className={scope ? "map-label halo text-base leading-tight text-soft" : "sr-only"}>
        <span className="sr-only">Обхват: {scope ?? ((PILLAR_IDS as readonly string[]).includes(node.id) ? "не се отчита за тази система" : "няма данни")}</span>
        {scope && <span aria-hidden="true">{node.scope === "org" ? "Фабрика" : scope}</span>}
      </span>
    </button>
  );
}

const noSubscription = () => () => {};
export function LiveMap({ selectedId, onSelect, coding, garage }: {
  selectedId: string | undefined; onSelect: (id: string) => void; coding?: boolean;
  garage: { count: number; expanded: boolean; open: () => void };
}) {
  const tree = useTree();
  const now = useLive((s) => s.now);
  const interactive = useSyncExternalStore(noSubscription, () => true, () => false);
  const ids = tree.top.filter((n) => !n.garageId && !n.mapHidden).map((n) => n.id);
  const units = dockOrder(tree);
  const inventory = (tree.children.get("archestra") ?? []).filter(isUnit);
  const excluded = inventory.filter(n => n.garageId || n.mapHidden).map(node => ({
    node, parked: !!node.garageId && !node.mapHidden && !tree.byId.get(node.garageId)?.mapHidden,
  }));
  const unitIds = units.map((n) => n.id);
  // Count MCPs here, not machines: a garage entry may own more than one MCP.
  const parked = excluded.filter(n => n.parked).map(n => n.node);
  const hidden = excluded.length - parked.length;
  const garageNote = parked.length === 1 && parked[0]!.label.length <= 14 ? parked[0]!.label : parked.length;
  const [showAll, setShowAll] = useState(false);
  const [known] = useState(() => new Set([...ids, ...unitIds]));
  const [pulse, endPulse] = usePulse();
  const showGarage = useLive((s) => !s.status.mapExtras?.some((n) => n.id === "garage" && n.mapHidden));
  const showVault = !!tree.byId.get("vault")?.mapChoice;
  const narrow = place(NARROW, ids, unitIds, showAll, showVault);
  const wide = place(WIDE, ids, unitIds, showAll, showVault);
  const links = useLive((s) => s.status.links);
  const received = receivers([
    ...links.map((l) => { const from = tree.byId.get(l.from); return { to: l.to, live: l.active && !!from && stateOf(from, now) === "ok" }; }), ...units.map((u) => ({ to: u.id, live: isActive(u, now) })),
  ]);
  const stopped = units.filter((n) => stateOf(n, now) === "stopped").length;
  // The total is the full MCP inventory, so its problems must include hidden MCPs, just as diagnostics does.
  const blocked = new Set(inventory.filter(n => stateOf(n, now) === "blocked").map(n => n.id));
  const blockedOutside = excluded.filter(({ node }) => blocked.has(node.id)).length;
  const foldable = [
    units.length > NARROW.dock.shown || "only-wide",
    units.length > WIDE.dock.shown || "only-narrow",
  ].filter((c) => c !== true);

  return (
    <>
      <div
        className="map" aria-busy={!interactive}
        style={{ "--ratio-narrow": narrow.rows * NARROW.rowRatio, "--ratio-wide": wide.rows * WIDE.rowRatio,
          "--least-narrow": `${narrow.rows * NARROW.minRow}rem`, "--least-wide": `${wide.rows * WIDE.minRow}rem` } as CSSProperties}
      >
        <Ground plan={NARROW} placed={narrow} units={units} className="map-layer-narrow" pulse={pulse} onPulseEnd={endPulse} />
        <Ground plan={WIDE} placed={wide} units={units} className="map-layer-wide" pulse={pulse} onPulseEnd={endPulse} />
        {showGarage && <div className="garage-pin text-center font-bold"
          style={{ "--nx": `${NARROW.garage.x}%`, "--ny": `${100 * NARROW.garage.y / narrow.rows}%`,
            "--wx": `${WIDE.garage.x}%`, "--wy": `${100 * WIDE.garage.y / wide.rows}%` } as CSSProperties}>
          <button type="button" id="garage-open" className="relative flex w-full flex-col items-center"
            aria-label={`Гараж, спрени: ${garage.count}`} aria-expanded={garage.expanded} onClick={garage.open}>
            <Building id="garage" state="ok" active={false} />
            <span className="rounded-lg bg-white px-1 leading-tight shadow-sm">
              <span className="block">Гараж </span>
              <span data-garage-count className="block whitespace-nowrap text-soft">спрени: <span className="num">{garage.count}</span></span>
            </span>
          </button>

        </div>}
        {[...tree.top, ...units].map((node) => {
          const [n, w] = [narrow.spots.get(node.id), wide.spots.get(node.id)];
          if (!n && !w) return null;
          return (
            <MapNode
              key={node.id} node={node} narrow={n} wide={w} pressed={node.id === selectedId} coding={coding}
              pulse={pulse} receives={received.has(node.id)} isNew={!known.has(node.id)} onSelect={onSelect}
            />
          );
        })}
        {units.length > 0 && (
          <h2 className="map-sign rounded-lg border border-edge bg-white px-3 py-1 text-base font-bold sm:text-lg" style={{ "--ny": `${narrow.sign}%`, "--wy": `${wide.sign}%` } as CSSProperties}>
            MCP сървъри към Archestra <span className="font-medium text-soft tabular-nums">· показани: <span className="sm:hidden">{showAll ? units.length : Math.min(units.length, NARROW.dock.shown)}</span><span className="max-sm:hidden">{showAll ? units.length : Math.min(units.length, WIDE.dock.shown)}</span> · общо: {inventory.length}
              {blocked.size > 0 && ` · с проблем: ${blocked.size}`}{stopped > 0 && ` · спрени: ${stopped}`}</span>
            {!!excluded.length && <span className="font-medium text-soft tabular-nums">
              {parked.length > 0 && ` · в гаража: ${garageNote}`}{hidden > 0 && ` · скрити: ${hidden}`}
            </span>}
          </h2>
        )}
      </div>
      {inventory.length > 0 && <p data-mcp-counts className="over-map mt-2 text-soft">На картата: {units.length} от {inventory.length} MCP. „Показани“ брои само разгънатите. Ключът показва брой инструменти. Проблемите в заглавката са за цялата фабрика.</p>}
      {!!excluded.length && <details className="over-map mt-2 text-soft" data-mcp-excluded>
        <summary className="cursor-pointer py-3 font-semibold wrap-anywhere underline">Извън картата: {excluded.length} MCP{excluded.length === 1 && ` · ${excluded[0]!.node.label} (${excluded[0]!.parked ? "в гаража" : "скрит"})`}{blockedOutside > 0 && ` · с проблем: ${blockedOutside}`}</summary>
        {excluded.map(({ node, parked }) => <button key={node.id} type="button" data-excluded={node.id} onClick={() => onSelect(node.id)} className="block min-h-12 text-left wrap-anywhere hover:underline">
          {node.label} · {parked ? "в гаража" : "скрито от настройките"}{blocked.has(node.id) && " · с проблем"}</button>)}
      </details>}
      {inventory.length > 0 && <Link prefetch={false} href="/systems?filter=mcp" className="over-map mt-2 mr-4 inline-flex min-h-12 items-center font-semibold underline underline-offset-4">Пълни имена и обхват на MCP</Link>}
      {foldable.length < 2 && (
        <button
          type="button"
          aria-expanded={showAll}
          onClick={() => setShowAll(!showAll)}
          className={`over-map mt-2 inline-flex min-h-12 items-center font-semibold underline underline-offset-4 ${foldable.join(" ")}`}
        >
          {showAll ? "Покажи по-малко MCP сървъри" : `Покажи всички ${units.length} MCP сървъра`}
        </button>
      )}
    </>
  );
}
