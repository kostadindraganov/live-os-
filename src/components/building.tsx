import type { ReactNode } from "react";
import { BuildingArt } from "./miniature";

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

// The drawing is static. The SVG viewport stretches with the measured map height.
function Terrain() {
  const height = 100;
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
  // A low double bay and two ribbed shutters. Like the other landmarks, sent as static artwork.
  garage: <>
    <Box x={-35} y={-31} w={66} d={62} h={30} />
    <Gable x={-35} y={-31} z={30} w={66} d={62} h={16} />
    {[-26, 2].map((y) => <g key={y}>
      <OnRight y={y} d={24} x={31} z={0} h={24} />
      {[6, 12, 18].map((z) => <path key={z} stroke="white" strokeWidth={1.6} d={`M${P(31, y, z)} L${P(31, y + 24, z)}`} />)}
    </g>)}
    <OnLeft x={-29} y={31} w={53} z={15} h={8} />
  </>,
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
  // Two terminals sharing a single workstation, regardless of the number of coding gateways.
  "factory/unassigned": <>
    <Box x={-37} y={-28} w={65} d={52} h={6} />
    <Box x={-30} y={-14} z={6} w={56} d={7} h={42} />
    <OnLeft x={-25} y={-7} z={15} w={46} h={28} />
    <path d={`M${P(-18, -7, 36)} L${P(-9, -7, 29)} L${P(-18, -7, 22)} M${P(-3, -7, 22)} L${P(11, -7, 22)}`} stroke="white" strokeWidth={4} fill="none" />
    <Box x={-19} y={4} z={6} w={36} d={12} h={3} />
    <Box x={-36} y={-23} z={6} w={12} d={37} h={32} />
    <OnLeft x={-34} y={14} w={8} z={28} h={4} />
  </>,
  "factory/codeden": [-1, 0, 1].map((i) => {
    const x = 23 * i - 11, h = 32 - 8 * i;
    return <g key={i}>
      <Box x={x} y={-29} w={22} d={58} h={h} />
      <Box x={x + 1} y={-26} z={h} w={19} d={52} h={5} />
      <OnLeft x={x + 4} w={14} y={29} z={7} h={h - 14} />
      {[-24, -6, 12].map((y) => <OnRight key={y} y={y} d={12} x={x + 22} z={h - 10} h={6} />)}
    </g>;
  }),
  "factory/marshal": <>
    <Drum x={-16} y={-16} r={16} h={51} />
    <Drum x={-16} y={-16} z={51} r={21} h={9} />
    {[-33, 1].map((x) => <g key={x}>
      <Box x={x} y={-11} w={32} d={40} h={24} />
      <Gable x={x} y={-11} z={24} w={32} d={40} h={14} />
      <OnLeft x={x + 7} w={18} y={29} z={0} h={16} />
    </g>)}
  </>,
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

const plate = (
  <>
    <polygon className="ground-shadow" points={poly(P(-46, -40, -14), P(60, -40, -14), P(60, 62, -14), P(-46, 62, -14))} />
    <g className="base"><Box x={-50} y={-50} z={-9} w={100} d={100} h={9} plate /></g>
  </>
);

/** Keep the fixed geometry out of the map's JS. The sign-in screen only needs the central hall. */
export function BuildingDefs({ children, login = false }: { children: ReactNode; login?: boolean }) {
  const forms = login ? { plate, archestra: SHAPES.archestra } : { plate, ...SHAPES };
  return <>
    <svg width="0" height="0" className="absolute" aria-hidden="true" focusable="false">
      <defs>
        {!login && <symbol id="map-relief" viewBox="0 0 100 100" preserveAspectRatio="none" overflow="visible"><Terrain /></symbol>}
        {!login && <symbol id="score-mark" viewBox="0 0 40 40" fill="none" stroke="#283952" strokeWidth="1.2" strokeLinejoin="round">
          <path d="M2 25 20 15 38 25 20 35Z" fill="#e1e8f2" stroke="#a7b7cc" />
          <path d="M23 7 30 3 37 7 30 11Z" fill="white" />
          <path d="M23 7V25L30 29V11Z" fill="#b4c5da" /><path d="M30 11 37 7V25L30 29Z" fill="#172640" />
          <path d="M13 15 20 11 27 15 20 19Z" fill="white" />
          <path d="M13 15V28L20 32V19Z" fill="#c8d4e6" /><path d="M20 19 27 15V28L20 32Z" fill="#344963" />
          <path d="M3 23 10 19 17 23 10 27Z" fill="white" />
          <path d="M3 23V29L10 33V27Z" fill="#d9e1ed" /><path d="M10 27 17 23V29L10 33Z" fill="#536d8b" />
        </symbol>}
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
    <BuildingArt forms={forms}>{children}</BuildingArt>
  </>;
}
