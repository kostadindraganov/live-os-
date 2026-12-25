import gsap from "gsap/gsap-core";
import { useEffect, useId, useRef } from "react";
import { useLive, useLiveStore } from "../live-store";
import { watchFrameRate } from "./frame-rate";
import type { Plan3D, Road } from "./plan";

// A shared bus to the dock, individual conduits between systems. Leave vertical aisles around neighbours.
function route({ from, to }: Road, { narrow, trunk, dockTrunk, ground, sites }: Plan3D) {
  const start = `M${from.x},${from.y}`;
  if (from.unit !== to.unit) {
    const a = from.unit ? dockTrunk : trunk;
    const b = to.unit ? dockTrunk : trunk;
    const dy = Math.sign(to.y - from.y) * 14;
    const elbow = (x: number, bus: number) => bus + Math.sign(x - bus) * Math.min(14, Math.abs(x - bus) / 2);
    return `${start} H${elbow(from.x, a)} Q${a},${from.y} ${a},${from.y + dy} ` +
      `V${ground + 28 - dy * 2} C${a},${ground + 28} ${b},${ground + 28} ${b},${ground + 28 + dy * 2} ` +
      `V${to.y - dy} Q${b},${to.y} ${elbow(to.x, b)},${to.y} H${to.x}`;
  }
  const dx = to.x - from.x, dy = to.y - from.y;
  const obstructed = Math.abs(dx) < 8 && sites.some(({ x, y }) =>
    Math.abs(x - to.x) < 8 && y > Math.min(from.y, to.y) && y < Math.max(from.y, to.y));
  const bend = obstructed ? (narrow ? 0.58 : 0.94) * from.diameter : 0;
  return `${start} C${from.x + dx * 0.44 + bend},${from.y + dy * 0.14} ` +
    `${to.x - dx * 0.44 + bend},${to.y - dy * 0.14} ${to.x},${to.y}`;
}

/** Claim a generation in the same store as 2D. Switching views, resizing or paging is not traffic. */
function useTraffic(fresh: boolean, page: number, width: number, onSlow: () => void) {
  const store = useLiveStore();
  const generation = useLive((s) => s.status.source.generatedAt);
  const lights = useRef<SVGGElement>(null);
  useEffect(() => {
    const last = store.getState().pulse.generation;
    if (!generation || (last && Date.parse(generation) <= Date.parse(last))) return;
    store.setState({ pulse: { generation, map: null } });
    const layer = lights.current;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    if (!fresh || !last || !layer?.childElementCount || reduced.matches || document.hidden) return;

    // A single tween in projection space: the GPU scene can sleep throughout the pass.
    const stopMeasuring = watchFrameRate(onSlow);
    const offset = { value: 10 };
    const listeners = new AbortController();
    const reset = () => {
      if (listeners.signal.aborted) return;
      listeners.abort();
      stopMeasuring?.();
      layer.setAttribute("opacity", "0");
    };
    layer.setAttribute("stroke-dashoffset", "10");
    layer.setAttribute("opacity", "1");
    const tween = gsap.to(offset, {
      value: -101, duration: 1.8, ease: "sine.inOut",
      onUpdate: () => layer.setAttribute("stroke-dashoffset", String(offset.value)),
      onComplete: reset,
    });
    const stop = () => { tween.kill(); reset(); };
    const hide = () => { if (document.hidden) stop(); };
    reduced.addEventListener("change", stop, { signal: listeners.signal });
    document.addEventListener("visibilitychange", hide, { signal: listeners.signal });
    return stop;
  }, [fresh, generation, store, page, width, onSlow]);
  return lights;
}

const TERRACE = "M1 18 Q0 9 9 6 C24 1 30 6 46 2 S68 2 85 4 Q99 7 99 17 C99 32 91 37 96 54 S102 87 91 92 Q84 96 66 95 C48 93 40 101 25 98 S-2 89 2 73 Q7 55 4 41 Z";

export function Ground({ plan, fresh, onSlow }: { plan: Plan3D; fresh: boolean; onSlow: () => void }) {
  const lights = useTraffic(fresh, plan.index, plan.width, onSlow);
  const shadow = useId();
  const tracks = plan.roads.map((road) => ({ ...road, d: route(road, plan), key: `${road.from.node.id}>${road.to.node.id}` }))
    .sort((a, b) => Number(a.active) - Number(b.active));
  const bed = tracks.map(({ d }) => d).join(" ");
  const line = plan.narrow ? 3 : 4;
  return (
    <svg aria-hidden="true" className="pointer-events-none absolute inset-0 size-full" viewBox={`0 0 ${plan.width} ${plan.height}`}>
      <defs>
        <radialGradient id={shadow}>
          <stop stopColor="#445b83" stopOpacity=".42" />
          <stop offset=".68" stopColor="#46658c" stopOpacity=".17" />
          <stop offset="1" stopColor="#6f84a1" stopOpacity="0" />
        </radialGradient>
      </defs>
      <g transform={`translate(${plan.width / 2},${plan.ground / 2}) scale(${plan.width / 100},${plan.ground / 100})`}>
        {["#f1f4f8", "#f5f8fc", "#fafbfd", "#ffffff"].map((tone, i) => (
          <g key={tone} transform={`scale(${0.995 - i * 0.123}) translate(-50,-50)`}>
            <path d={TERRACE} fill="#d4deeb" transform="translate(.18 .48)" />
            <path d={TERRACE} fill={tone} stroke="white" strokeWidth={0.2} />
          </g>
        ))}
      </g>
      <g fill="none" strokeLinecap="round" strokeLinejoin="round">
        <path d={bed} stroke="#c5d3e4" strokeWidth={line + 6} transform="translate(0 1)" />
        <path d={bed} stroke="white" strokeWidth={line + 3} />
        {tracks.map(({ key, d, active, stale }) => (
          <path key={key} d={d} data-link={active ? "active" : stale ? "stale" : "idle"}
            stroke={active ? "#0047ab" : stale ? "#8b9bb4" : "#dbe4f1"}
            strokeDasharray={stale ? "3 5" : undefined} strokeWidth={active ? line : 2} />
        ))}
        <g ref={lights} data-traffic="" opacity="0" strokeDasharray="9 200" strokeWidth={line}>
          {tracks.filter((t) => t.active).map(({ key, d }) => <path key={key} d={d} pathLength={100} stroke="white" />)}
          {plan.sites.filter((s) => s.active).map(({ node, x, y, diameter }) => (
            <ellipse key={node.id} cx={x} cy={y} rx={diameter * 0.53} ry={diameter * 0.34} pathLength={100} stroke="#0047ab" />
          ))}
        </g>
      </g>
      {plan.sites.map(({ x, y, node, diameter }) => (
        <ellipse key={node.id} cx={x + diameter * 0.06} cy={y + diameter * 0.12} rx={diameter * 0.55} ry={diameter * 0.32} fill={`url(#${shadow})`} />
      ))}
    </svg>
  );
}
