import { useSyncExternalStore } from "react";

const reduced = "(prefers-reduced-motion: reduce)";
function subscribe(update: () => void) {
  const media = matchMedia(reduced);
  media.addEventListener("change", update);
  document.addEventListener("visibilitychange", update);
  return () => {
    media.removeEventListener("change", update);
    document.removeEventListener("visibilitychange", update);
  };
}

/** The collector reports activity, not individual request/response times. Sweep four dots
 * back and forth on the exact road, independently of the once-per-snapshot arrival pulse. */
export function TrafficDots({ tracks, size }: {
  tracks: { id: string; d: string; failed?: boolean }[];
  size: number;
}) {
  const moving = useSyncExternalStore(subscribe, () => !document.hidden && !matchMedia(reduced).matches, () => false);
  if (!moving) return null;
  return tracks.map(({ id, d, failed }) => (
    <g key={id} data-line-flow={id} fill="none" strokeLinecap="round" strokeDasharray="0 25">
      <animate attributeName="stroke-dashoffset" values="0;100;0" dur="6s" repeatCount="indefinite" />
      <path d={d} pathLength={100} stroke={failed ? "var(--color-blocked)" : "var(--color-cobalt)"} strokeWidth={size} />
      <path d={d} pathLength={100} stroke="white" strokeWidth={size * 0.55} />
    </g>
  ));
}
