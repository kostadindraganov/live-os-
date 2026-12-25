"use client";

import { ChevronDown, ChevronRight, CircleHelp, OctagonX, TriangleAlert } from "lucide-react";
import Link from "next/link";
import type { NodeView } from "@/lib/contract";
import { type Tree, ageText, isActive, stateOf, summarize, topAncestor } from "@/lib/state";
import { useLive, useTree } from "./live-store";
import { NodeIcon, PROBLEM, Tile } from "./tile";

const where = (tree: Tree, node: NodeView) => {
  const top = topAncestor(tree, node.id);
  return top && top.id !== node.id ? `${top.label}. ` : "";
};

export const blockedNote = (tree: Tree, node: NodeView) => `${where(tree, node)}${node.blockedReason ?? "Има проблем, без посочена причина."}`;

function unknownNote(tree: Tree, node: NodeView, now: number): string {
  const fresh = node.observedAt && stateOf({ ...node, kind: "other" }, now) !== "unknown";
  return `${where(tree, node)}${fresh ? "Още няма завършено пускане." : `Последни данни ${node.observedAt ? ageText(node.observedAt, now) : ""}.`}`;
}

/** Everything that is wrong now. What is stopped is in the open, the rest is a count that opens on a tap, one at a time. */
export function TroubleGroups() {
  const nodes = useLive((s) => s.status.nodes);
  const now = useLive((s) => s.now);
  const tree = useTree();
  const { blocked, unknown, withIssues } = summarize(nodes, now);
  const rows = (list: NodeView[], note: (node: NodeView) => string) => (
    <ul className="divide-y divide-edge">
      {list.map((node) => (
        <li key={node.id}>
          <Link href={`/?node=${encodeURIComponent(node.id)}`} className="-mx-4 flex min-h-16 items-center gap-4 rounded-xl px-4 py-3 hover:bg-hollow">
            <NodeIcon node={node} state={stateOf(node, now)} active={isActive(node, now)} />
            <span className="min-w-0 flex-1 text-lg">
              <span className="block font-semibold break-words">{node.label}</span>
              <span className="block text-soft break-words">{note(node)}</span>
            </span>
            <ChevronRight aria-hidden="true" className="size-5 shrink-0 text-soft" />
          </Link>
        </li>
      ))}
    </ul>
  );
  const folded = [
    { id: "unknown", title: "Без свежи данни", Icon: CircleHelp, color: "#4a6c96", list: unknown, note: (n: NodeView) => unknownNote(tree, n, now) },
    { id: "issues", title: "С дребни грешки", Icon: TriangleAlert, color: "#5b63c9", list: withIssues, note: (n: NodeView) => `${where(tree, n)}${n.exitCode === 10 && n.about ? n.about : `Работи, но има дребни грешки: ${n.issues}.`}` },
  ];
  return (
    <div className="sheet mt-4 divide-y divide-edge px-6 py-2">
      {blocked.length > 0 && (
        <div data-trouble="blocked">
          <h3 className="flex items-center gap-3 py-3 text-xl font-bold text-blocked-deep"><Tile Icon={OctagonX} color={PROBLEM} className="size-10" /> С проблем <span className="num">{blocked.length}</span></h3>
          {rows(blocked, (n) => blockedNote(tree, n))}
        </div>
      )}
      {folded.map(({ id, title, Icon, color, list, note }) => list.length > 0 && (
        <details key={id} name="trouble" data-trouble={id} className="group">
          <summary className="flex min-h-16 list-none items-center gap-3 text-lg font-semibold [&::-webkit-details-marker]:hidden">
            <Tile Icon={Icon} color={color} className="size-10" />
            <span className="flex-1">{title} <span className="num">{list.length}</span></span>
            <ChevronDown aria-hidden="true" className="size-5 shrink-0 text-soft transition-transform group-open:rotate-180" />
          </summary>
          <div className="pb-4">{rows(list, note)}</div>
        </details>
      ))}
    </div>
  );
}
