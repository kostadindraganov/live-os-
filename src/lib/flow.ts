/**
 * One stream: three packets that leave the start of a road and run to its end, once. The road counts as 100 long.
 * 2D (globals.css, .flow) and 3D (map3d/ground.tsx) draw the same numbers. A snapshot with real traffic plays it one time.
 */
export const FLOW_MS = 3200;
/** Dash offset of the tails at the beginning and at the end. The body and the head sit at the front of the tail. */
export const FLOW_FROM = 74;
export const FLOW_TO = -100;
export const BODY_SHIFT = -7;
export const HEAD_SHIFT = -12;
export const TAIL_DASH = "14 16 14 16 14 400";
export const BODY_DASH = "7 23 7 23 7 400";
export const HEAD_DASH = "2 28 2 28 2 400";
/** The share of the time after which the first packet is there. Only then does the other end answer. */
export const ARRIVES = 100 / (FLOW_FROM - FLOW_TO);

/** Who gets something. */
export function receivers(roads: { to: string; live: boolean }[]): ReadonlySet<string> {
  return new Set(roads.filter((r) => r.live).map((r) => r.to));
}
