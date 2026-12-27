"use client";

import { createContext, useContext, type CSSProperties, type ReactNode } from "react";
import type { NodeState } from "@/lib/state";

/** Static porcelain artwork comes from the server once. Only colour, selection and pins change on a poll. */
const Art = createContext<Record<string, ReactNode>>({});
export function BuildingArt({ forms, children }: { forms: Record<string, ReactNode>; children: ReactNode }) {
  return <Art value={forms}>{children}</Art>;
}

export interface Peg { id: string; state: NodeState; active: boolean }
export const MAX_PEGS = 12;

/** One peg per child along the front edges. Stopped ones come first so they are never cut off. */
function Pegs({ pegs }: { pegs: Peg[] }) {
  const R = (n: number) => Math.round(n * 100) / 100;
  return pegs.slice(0, MAX_PEGS).map((peg, i) => {
    const [x, y] = i < 6 ? [-40 + i * 13, 40] : [40, 27 - (i - 6) * 13];
    const [cx, cy] = [R((x - y) * 0.866), R((x + y) * 0.5)];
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
  "ops-scripts": "#279c80", coolify: "#9a78d4", proxmox: "#5f7ea6", vault: "#77839a", garage: "#7790aa",
  "factory/codeden": "#0ba99c", "factory/marshal": "#a669ce", "factory/unassigned": "#468aae",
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
  const forms = useContext(Art);
  return (
    <svg className="bld" style={{ "--glaze": glazeOf(id) } as CSSProperties} data-state={state} data-active={active} viewBox="-90 -110 180 170" aria-hidden="true" focusable="false">
      {forms.plate}
      {Object.hasOwn(forms, shape) ? forms[shape] : forms.other}
      <Pegs pegs={pegs} />
    </svg>
  );
}
