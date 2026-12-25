"use client";

import { ChevronDown, ChevronRight, CircleHelp, TriangleAlert } from "lucide-react";
import Link from "next/link";
import type { NodeView } from "@/lib/contract";
import { type Tree, ageText, isActive, stateOf, summarize, topAncestor } from "@/lib/state";
import { useLive, useTree } from "./live-store";
import { StateMark } from "./state-mark";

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
          <Link href={`/?node=${encodeURIComponent(node.id)}`} className="-mx-4 flex min-h-16 items-center gap-4 rounded-lg px-4 py-2 hover:bg-white">
            <StateMark state={stateOf(node, now)} active={isActive(node, now)} />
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
    { id: "unknown", title: "Без свежи данни", Icon: CircleHelp, list: unknown, note: (n: NodeView) => unknownNote(tree, n, now) },
    { id: "issues", title: "С дребни грешки", Icon: TriangleAlert, list: withIssues, note: (n: NodeView) => `${where(tree, n)}${n.exitCode === 10 && n.about ? n.about : `Работи, но има дребни грешки: ${n.issues}.`}` },
  ];
  return (
    <div className="mt-4 divide-y divide-edge">
      {blocked.length > 0 && (
        <div data-trouble="blocked">
          <h3 className="py-2 text-lg font-bold text-blocked">С проблем <span className="num">{blocked.length}</span></h3>
          {rows(blocked, (n) => blockedNote(tree, n))}
        </div>
      )}
      {folded.map(({ id, title, Icon, list, note }) => list.length > 0 && (
        <details key={id} name="trouble" data-trouble={id} className="group">
          <summary className="flex min-h-14 list-none items-center gap-4 text-lg font-semibold [&::-webkit-details-marker]:hidden">
            <Icon aria-hidden="true" className="size-5 shrink-0" strokeWidth={2.2} />
            <span className="flex-1">{title} <span className="num">{list.length}</span></span>
            <ChevronDown aria-hidden="true" className="size-5 shrink-0 text-soft transition-transform group-open:rotate-180" />
          </summary>
          <div className="pb-4">{rows(list, note)}</div>
        </details>
      ))}
    </div>
  );
}
