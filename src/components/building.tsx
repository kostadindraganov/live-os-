import type { CSSProperties, ReactNode } from "react";
import type { NodeState } from "@/lib/state";

/**
 * Isometric porcelain buildings drawn as plain SVG. Every pillar has its own
 * silhouette, so it can be told apart without reading or relying on colour.
 * One unit is one map millimetre; the plate is 100 x 100 around the origin.
 */
const COS = 0.866;
const R = (n: number) => Math.round(n * 100) / 100;
const P = (x: number, y: number, z: number) => `${R((x - y) * COS)},${R((x + y) * 0.5 - z)}`;
const poly = (...points: string[]) => points.join(" ");

function Box({ x, y, z = 0, w, d, h, plate }: { x: number; y: number; z?: number; w: number; d: number; h: number; plate?: boolean }) {
  const t = z + h;
  return (
    <>
      <polygon className="l" points={poly(P(x, y + d, z), P(x + w, y + d, z), P(x + w, y + d, t), P(x, y + d, t))} />
      <polygon className="r" points={poly(P(x + w, y, z), P(x + w, y + d, z), P(x + w, y + d, t), P(x + w, y, t))} />
      {!plate && <polygon className="shade" points={poly(P(x, y + d, z), P(x + w, y + d, z), P(x + w, y, z), P(x + w, y, t), P(x + w, y + d, t), P(x, y + d, t))} />}
      <polygon className={plate ? "t plate" : "t"} points={poly(P(x, y, t), P(x + w, y, t), P(x + w, y + d, t), P(x, y + d, t))} />
    </>
  );
}

function Drum({ x, y, z = 0, r, h, cap = "t" }: { x: number; y: number; z?: number; r: number; h: number; cap?: "t" | "a" }) {
  const [cx, cy] = [R((x - y) * COS), R((x + y) * 0.5 - z)];
  const [rx, ry] = [R(r * 1.2247), R(r * 0.7071)];
  const wall = `M${cx - rx},${cy - h} L${cx - rx},${cy} A${rx},${ry} 0 0 0 ${cx + rx},${cy} L${cx + rx},${cy - h} Z`;
  return (
    <>
      <path className="c" d={wall} />
      <path className="shade-round" d={wall} />
      <ellipse className={cap} cx={cx} cy={cy - h} rx={rx} ry={ry} />
    </>
  );
}

function Dome({ x, y, z = 0, r }: { x: number; y: number; z?: number; r: number }) {
  const [cx, cy] = [R((x - y) * COS), R((x + y) * 0.5 - z)];
  const [rx, ry] = [R(r * 1.2247), R(r * 0.7071)];
  const shell = `M${cx - rx},${cy} A${rx},${rx} 0 0 1 ${cx + rx},${cy} A${rx},${ry} 0 0 1 ${cx - rx},${cy} Z`;
  return (
    <>
      <path className="d" d={shell} />
      <path className="shade-dome" d={shell} />
    </>
  );
}

/** Slope that falls along x: the classic saw-tooth factory roof. */
function Tooth({ x, y, z, w, d, h }: { x: number; y: number; z: number; w: number; d: number; h: number }) {
  return (
    <>
      <polygon className="t" points={poly(P(x, y, z + h), P(x + w, y, z), P(x + w, y + d, z), P(x, y + d, z + h))} />
      <polygon className="l" points={poly(P(x, y + d, z), P(x + w, y + d, z), P(x, y + d, z + h))} />
    </>
  );
}

function Gable({ x, y, z, w, d, h }: { x: number; y: number; z: number; w: number; d: number; h: number }) {
  return (
    <>
      <polygon className="t" points={poly(P(x, y, z), P(x + w, y, z), P(x + w, y + d / 2, z + h), P(x, y + d / 2, z + h))} />
      <polygon className="t" points={poly(P(x, y + d, z), P(x + w, y + d, z), P(x + w, y + d / 2, z + h), P(x, y + d / 2, z + h))} />
      <polygon className="r" points={poly(P(x + w, y, z), P(x + w, y + d, z), P(x + w, y + d / 2, z + h))} />
    </>
  );
}

/** Accent strips: windows and doors on the two faces we can see. */
const OnLeft = ({ x, w, y, z, h }: { x: number; w: number; y: number; z: number; h: number }) => (
  <polygon className="a" points={poly(P(x, y, z), P(x + w, y, z), P(x + w, y, z + h), P(x, y, z + h))} />
);
const OnRight = ({ y, d, x, z, h }: { y: number; d: number; x: number; z: number; h: number }) => (
  <polygon className="a" points={poly(P(x, y, z), P(x, y + d, z), P(x, y + d, z + h), P(x, y, z + h))} />
);

const SHAPES: Record<string, ReactNode> = {
  // A stepped round hall with a rotor on top: everything turns around it.
  archestra: (
    <>
      <Drum x={-4} y={-4} r={33} h={12} />
      <Drum x={-4} y={-4} z={12} r={26} h={4} cap="a" />
      <Drum x={-4} y={-4} z={16} r={24} h={12} />
      <Drum x={-4} y={-4} z={28} r={14} h={4} cap="a" />
      <Drum x={-4} y={-4} z={32} r={11} h={22} />
      <Drum x={-4} y={-4} z={54} r={5} h={10} cap="a" />
    </>
  ),
  // A domed library.
  brain: (
    <>
      <Drum x={-6} y={-6} r={28} h={12} />
      <Drum x={-6} y={-6} z={12} r={25} h={3} cap="a" />
      <Dome x={-6} y={-6} z={15} r={24} />
    </>
  ),
  // Three stacks of different height: one request, several ways out.
  ninerouter: (
    <>
      <Box x={-34} y={-30} w={58} d={48} h={16} />
      <OnLeft x={-28} w={46} y={18} z={6} h={4} />
      <Drum x={-22} y={-8} z={16} r={8} h={48} cap="a" />
      <Drum x={-3} y={-8} z={16} r={8} h={34} cap="a" />
      <Drum x={15} y={-8} z={16} r={8} h={20} cap="a" />
    </>
  ),
  // A pile of ledgers.
  register: (
    <>
      <Box x={-34} y={-28} w={56} d={46} h={10} />
      <OnLeft x={-30} w={14} y={18} z={3} h={4} />
      <Box x={-30} y={-26} z={10} w={52} d={42} h={10} />
      <OnLeft x={-20} w={14} y={16} z={13} h={4} />
      <Box x={-34} y={-28} z={20} w={54} d={44} h={10} />
      <OnLeft x={-10} w={14} y={16} z={23} h={4} />
      <Box x={-28} y={-24} z={30} w={46} d={38} h={10} />
      <OnLeft x={0} w={14} y={14} z={33} h={4} />
    </>
  ),
  // Grain silos.
  corpus: (
    <>
      <Drum x={-18} y={-22} r={15} h={44} />
      <Dome x={-18} y={-22} z={44} r={15} />
      <Drum x={14} y={-18} r={13} h={32} />
      <Dome x={14} y={-18} z={32} r={13} />
      <Drum x={-12} y={12} r={13} h={24} cap="a" />
    </>
  ),
  // Separate houses joined by bridges.
  omnigraph: (
    <>
      <Box x={-34} y={-34} w={20} d={20} h={34} />
      <Box x={-14} y={-28} z={18} w={24} d={6} h={5} />
      <Box x={10} y={-34} w={20} d={20} h={24} />
      <Box x={-28} y={-14} z={14} w={6} d={24} h={5} />
      <Box x={16} y={-14} z={9} w={6} d={24} h={5} />
      <Box x={-34} y={8} w={20} d={20} h={20} />
      <OnLeft x={-29} w={10} y={28} z={7} h={6} />
      <Box x={-14} y={15} z={6} w={24} d={6} h={5} />
      <Box x={10} y={8} w={20} d={20} h={14} />
      <OnLeft x={15} w={10} y={28} z={4} h={6} />
    </>
  ),
  // An open notebook on a desk.
  baalda: (
    <>
      <Box x={-36} y={-28} w={62} d={48} h={8} />
      <polygon className="t" points={poly(P(-30, -22, 20), P(-5, -22, 10), P(-5, 14, 10), P(-30, 14, 20))} />
      <polygon className="l" points={poly(P(-30, 14, 8), P(-5, 14, 8), P(-5, 14, 10), P(-30, 14, 20))} />
      <polygon className="t" points={poly(P(-5, -22, 10), P(20, -22, 20), P(20, 14, 20), P(-5, 14, 10))} />
      <polygon className="l" points={poly(P(-5, 14, 8), P(20, 14, 8), P(20, 14, 20), P(-5, 14, 10))} />
      <polygon className="r" points={poly(P(20, -22, 8), P(20, 14, 8), P(20, 14, 20), P(20, -22, 20))} />
      {[-15, -6, 3].map((y) => (
        <polygon key={y} className="a" points={poly(P(-26, y, 18.4), P(-10, y, 12), P(-10, y + 3, 12), P(-26, y + 3, 18.4))} />
      ))}
    </>
  ),
  // A forge: gabled hall and one tall chimney.
  trueforge: (
    <>
      <Box x={-32} y={-34} w={12} d={12} h={50} />
      <Box x={-32} y={-20} w={56} d={40} h={18} />
      <Gable x={-32} y={-20} z={18} w={56} d={40} h={20} />
      <OnRight y={-8} d={16} x={24} z={0} h={13} />
      <OnLeft x={-26} w={34} y={20} z={7} h={5} />
    </>
  ),
  // A watchtower that waits.
  nod: (
    <>
      <Drum x={-4} y={-4} r={22} h={7} />
      <Drum x={-4} y={-4} z={7} r={12} h={46} />
      <Drum x={-4} y={-4} z={53} r={17} h={4} />
      <Drum x={-4} y={-4} z={57} r={13} h={9} cap="a" />
      <Dome x={-4} y={-4} z={66} r={12} />
    </>
  ),
  // Two cabins on one deck: BOSS and DevOps.
  openmausbot: (
    <>
      <Box x={-36} y={-26} w={62} d={44} h={7} />
      <Box x={-32} y={-20} z={7} w={24} d={32} h={34} />
      <OnLeft x={-28} w={16} y={12} z={26} h={8} />
      <Box x={-2} y={-20} z={7} w={24} d={32} h={20} />
      <OnLeft x={2} w={16} y={12} z={14} h={7} />
    </>
  ),
  // Saw-tooth workshop.
  "ops-scripts": (
    <>
      <Box x={-36} y={-26} w={60} d={44} h={18} />
      <OnLeft x={-32} w={52} y={18} z={6} h={5} />
      <Tooth x={-36} y={-26} z={18} w={20} d={44} h={18} />
      <Tooth x={-16} y={-26} z={18} w={20} d={44} h={18} />
      <Tooth x={4} y={-26} z={18} w={20} d={44} h={18} />
    </>
  ),
  // Shipping containers.
  coolify: (
    <>
      <Box x={-34} y={-30} w={58} d={20} h={15} />
      <Box x={-30} y={-28} z={15} w={46} d={18} h={15} />
      <OnRight y={-25} d={12} x={16} z={18} h={9} />
      <Box x={-34} y={-4} w={58} d={20} h={15} />
      <OnRight y={-1} d={14} x={24} z={3} h={9} />
      <Box x={-34} y={-4} z={15} w={30} d={20} h={15} />
      <OnRight y={-1} d={14} x={-4} z={18} h={9} />
    </>
  ),
  // Two server towers: amd and lenovoto.
  proxmox: (
    <>
      <Box x={-32} y={-26} w={24} d={40} h={58} />
      {[10, 22, 34, 46].map((z) => <OnLeft key={z} x={-28} w={16} y={14} z={z} h={4} />)}
      <Box x={2} y={-26} w={24} d={40} h={42} />
      {[10, 22, 33].map((z) => <OnLeft key={z} x={6} w={16} y={14} z={z} h={4} />)}
    </>
  ),
  // Thick walls, one round door.
  vault: (
    <>
      <Box x={-34} y={-30} w={56} d={50} h={36} />
      <Box x={-28} y={-24} z={36} w={44} d={38} h={6} />
      <g transform={`matrix(${COS} 0.5 0 1 ${P(-6, 20, 18).replace(",", " ")})`}>
        <circle className="t" r={13} />
        <circle className="a" r={7} />
        <circle className="t" r={2.4} />
      </g>
    </>
  ),
  // A plug: something connected to Archestra.
  mcp: (
    <>
      <Box x={-30} y={-28} w={54} d={50} h={20} />
      <OnLeft x={-22} w={38} y={22} z={7} h={6} />
      <Box x={-20} y={-18} z={20} w={34} d={30} h={12} />
      <Drum x={-12} y={-3} z={32} r={5} h={26} cap="a" />
      <Drum x={6} y={-3} z={32} r={5} h={26} cap="a" />
    </>
  ),
  // Anything newly discovered.
  other: (
    <>
      <Box x={-28} y={-26} w={48} d={42} h={26} />
      <OnLeft x={-22} w={36} y={16} z={11} h={6} />
      <Box x={-16} y={-16} z={26} w={26} d={24} h={14} />
    </>
  ),
};

export interface Peg { id: string; state: NodeState; active: boolean }
export const MAX_PEGS = 12;

/** One peg per child along the front edges. Stopped ones come first so they are never cut off. */
function Pegs({ pegs }: { pegs: Peg[] }) {
  return pegs.slice(0, MAX_PEGS).map((peg, i) => {
    const [x, y] = i < 6 ? [-40 + i * 13, 40] : [40, 27 - (i - 6) * 13];
    const [cx, cy] = [R((x - y) * COS), R((x + y) * 0.5)];
    return (
      <g key={peg.id} className="peg" data-state={peg.state} data-active={peg.active}>
        <path className="ps" d={`M${cx - 5},${cy - 6} L${cx - 5},${cy} A5,2.9 0 0 0 ${cx + 5},${cy} L${cx + 5},${cy - 6} Z`} />
        <ellipse className="pt" cx={cx} cy={cy - 6} rx={5} ry={2.9} />
      </g>
    );
  });
}

/** A glaze of its own for every connected system. No reds: red means stopped. No cobalt: that means working now. No brown or amber. */
const GLAZE: Record<string, string> = {
  archestra: "#c05bd0", brain: "#8b66d8", register: "#43a35f", corpus: "#17a2b8", omnigraph: "#8fae2b",
  ninerouter: "#4ba3dd", baalda: "#e07fb8", trueforge: "#64b98f", nod: "#4f94a3", openmausbot: "#7b83cf",
  "ops-scripts": "#279c80", coolify: "#9a78d4", proxmox: "#5f7ea6", vault: "#77839a",
};
const SPARE = ["#2fa9a0", "#7f6fd6", "#5aa845", "#c77ad8", "#a95fc4", "#3b93b5", "#5f8fc4", "#6d9a7f"];
/** The same name always gets the same colour. */
export const glazeOf = (id: string) =>
  GLAZE[id] ?? SPARE[[...id].reduce((sum, c) => (sum * 31 + c.charCodeAt(0)) >>> 0, 7) % SPARE.length]!;

export function Building({ id, shape = id, state, active, pegs = [] }: {
  id: string;
  shape?: string;
  state: NodeState;
  active: boolean;
  pegs?: Peg[];
}) {
  return (
    <svg className="bld" style={{ "--glaze": glazeOf(id) } as CSSProperties} data-state={state} data-active={active} viewBox="-90 -110 180 170" aria-hidden="true" focusable="false">
      <polygon className="ground-shadow" points={poly(P(-46, -40, -14), P(60, -40, -14), P(60, 62, -14), P(-46, 62, -14))} />
      <g className="base"><Box x={-50} y={-50} z={-9} w={100} d={100} h={9} plate /></g>
      {SHAPES[shape] ?? SHAPES.other}
      <Pegs pegs={pegs} />
    </svg>
  );
}

/** Shared gradients. Rendered once per page. */
export function BuildingDefs() {
  return (
    <svg width="0" height="0" className="absolute" aria-hidden="true" focusable="false">
      <defs>
        {/* Light and shadow only, laid over the glaze. */}
        <linearGradient id="bld-face" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#ffffff" stopOpacity="0.3" />
          <stop offset="0.5" stopColor="#ffffff" stopOpacity="0" />
          <stop offset="1" stopColor="#1b2740" stopOpacity="0.16" />
        </linearGradient>
        <linearGradient id="bld-round">
          <stop offset="0" stopColor="#ffffff" stopOpacity="0.1" />
          <stop offset="0.28" stopColor="#ffffff" stopOpacity="0.6" />
          <stop offset="0.6" stopColor="#1b2740" stopOpacity="0.02" />
          <stop offset="1" stopColor="#1b2740" stopOpacity="0.32" />
        </linearGradient>
        <radialGradient id="bld-dome" cx="0.34" cy="0.24" r="0.85">
          <stop offset="0" stopColor="#ffffff" stopOpacity="0.85" />
          <stop offset="0.45" stopColor="#ffffff" stopOpacity="0.1" />
          <stop offset="1" stopColor="#1b2740" stopOpacity="0.34" />
        </radialGradient>
      </defs>
    </svg>
  );
}
