import {
  TriangleAlert, Bot, Box, Boxes, BrainCircuit, Building2, Database, type LucideIcon, Plug, Server, Smartphone, SquareTerminal, WandSparkles,
} from "lucide-react";
import type { CSSProperties } from "react";
import type { NodeKind, NodeView } from "@/lib/contract";
import type { NodeState } from "@/lib/state";
import { Building } from "./miniature";
import { SIGN } from "./channel-level";
import { ICONS, StateMark } from "./state-mark";

/** A small glazed tile, lit from above like the buildings. Red is kept for problems and cobalt for what works now, so neither is a kind. */
export function Tile({ Icon, color, className = "size-11" }: { Icon: LucideIcon; color: string; className?: string }) {
  return (
    <span aria-hidden="true" className={`tile ${className}`} style={{ "--tile": color } as CSSProperties}>
      <Icon className="size-1/2" strokeWidth={2.2} />
    </span>
  );
}

/** One shape and one colour for each kind, the same everywhere. */
export const KIND: Record<NodeKind, [LucideIcon, color: string]> = {
  system: [Building2, "#5f7ea6"], agent: [Bot, "#a53fb8"], bot: [Bot, "#5b63c9"], model: [BrainCircuit, "#2485c4"], mcp: [Plug, "#12907f"],
  client: [Smartphone, "#c2559a"], script: [SquareTerminal, "#1f8a5b"], service: [Boxes, "#7c55c7"], host: [Server, "#4a6c96"],
  store: [Database, "#138da0"], skill: [WandSparkles, "#6b8f16"], other: [Box, "#6b7a94"],
};
export const PROBLEM = "#c4162a";

/** How it is, for a list where every row is of one kind. `minor`: it works, with something to look at. */
export function StateTile({ state, minor = false }: { state: NodeState; minor?: boolean }) {
  const warn = state === "ok" && minor;
  return <Tile Icon={warn ? TriangleAlert : ICONS[state]} color={warn ? SIGN.yellow : state === "blocked" ? SIGN.red : state === "ok" ? SIGN.green : SIGN.grey} className="size-10" />;
}

/** What it is and how it is, in one picture. A system shows its own building from the map. The words beside it say the same. */
export function NodeIcon({ node, state, active }: { node: Pick<NodeView, "id" | "kind" | "parentId" | "issues" | "advisory">; state: NodeState; active: boolean }) {
  const [Icon, color] = KIND[node.kind];
  return (
    <span className="relative shrink-0">
      {node.parentId === null
        ? <span className="block w-14 [&_.bld]:h-auto [&_.bld]:w-full"><Building id={node.id} state={state} active={active} /></span>
        : <Tile Icon={Icon} color={color} />}
      <span className="absolute -right-1.5 -bottom-1.5 grid size-6 place-items-center rounded-full bg-white shadow-sm"><StateMark state={state} active={active} warning={!!(node.issues || node.advisory)} /></span>
    </span>
  );
}
