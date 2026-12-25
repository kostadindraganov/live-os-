"use client";

import { ChevronDown, CircleHelp, TriangleAlert } from "lucide-react";
import { type ReactNode, useState } from "react";
import type { NodeView } from "@/lib/contract";
import { type Tree, ageText, summarize, topAncestor } from "@/lib/state";
import { useLive, useTree } from "./live-store";

function noteFor(tree: Tree, node: NodeView, group: Group["id"], now: number): string {
  const top = topAncestor(tree, node.id);
  const where = top && top.id !== node.id ? `${top.label}. ` : "";
  if (group === "blocked") return `${where}${node.blockedReason ?? "Спряно, без посочена причина."}`;
  if (group === "unknown") return `${where}Последни данни ${node.observedAt ? ageText(node.observedAt, now) : ""}.`;
  return `${where}${node.exitCode === 10 && node.about ? node.about : `Работи, но има дребни грешки: ${node.issues}.`}`;
}

interface Group { id: "blocked" | "unknown" | "issues"; title: string; Icon: typeof CircleHelp; nodes: NodeView[] }

/** Folded groups the reader has opened. Kept outside, so that opening a part and coming back finds them open. */
export const useOpenGroups = () => useState<ReadonlySet<string>>(new Set());

/**
 * Everything that is wrong now. What is stopped is in the open, the rest is a count that opens on a tap.
 * null when there is nothing to show.
 */
export function TroubleGroups({ limit = Infinity, groups: [open, setOpen], row, more }: {
  limit?: number;
  groups: ReturnType<typeof useOpenGroups>;
  row: (node: NodeView, note: string) => ReactNode;
  /** Shown under the stopped ones when some did not fit. */
  more?: (hidden: number) => ReactNode;
}) {
  const nodes = useLive((s) => s.status.nodes);
  const now = useLive((s) => s.now);
  const tree = useTree();
  const { blocked, unknown, withIssues } = summarize(nodes, now);
  const folded: Group[] = [
    { id: "unknown", title: "Без свежи данни", Icon: CircleHelp, nodes: unknown },
    { id: "issues", title: "С дребни грешки", Icon: TriangleAlert, nodes: withIssues },
  ];
  const toggle = (id: string, isOpen: boolean) => {
    if (open.has(id) === isOpen) return;
    const next = new Set(open);
    if (isOpen) next.add(id);
    else next.delete(id);
    setOpen(next);
  };
  return (
    <div className="mt-3 divide-y divide-edge">
      {blocked.length > 0 && (
        <div data-trouble="blocked">
          <h3 className="flex items-center gap-2 py-2 text-lg font-bold text-blocked">Спрени <span className="num">{blocked.length}</span></h3>
          <ul className="divide-y divide-edge">{blocked.slice(0, limit).map((n) => row(n, noteFor(tree, n, "blocked", now)))}</ul>
          {blocked.length > limit && more?.(blocked.length - limit)}
        </div>
      )}
      {folded.map(({ id, title, Icon, nodes: rows }) => rows.length > 0 && (
        <details key={id} data-trouble={id} className="group" open={open.has(id)} onToggle={(e) => toggle(id, e.currentTarget.open)}>
          <summary className="flex min-h-14 list-none items-center gap-3 text-lg font-semibold [&::-webkit-details-marker]:hidden">
            <Icon aria-hidden="true" className="size-5 shrink-0" strokeWidth={2.2} />
            <span className="flex-1">{title} <span className="num">{rows.length}</span></span>
            <ChevronDown aria-hidden="true" className="size-5 shrink-0 text-soft transition-transform group-open:rotate-180" />
          </summary>
          <ul className="divide-y divide-edge pb-3">{open.has(id) && rows.map((n) => row(n, noteFor(tree, n, id, now)))}</ul>
        </details>
      ))}
    </div>
  );
}
