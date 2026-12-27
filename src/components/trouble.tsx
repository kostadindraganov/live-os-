"use client";

import { BellOff, ChevronDown, ChevronRight, CircleHelp, CirclePause, Clock, TriangleAlert } from "lucide-react";
import Link from "next/link";
import type { NodeView } from "@/lib/contract";
import { type Tree, ageText, isStale, stateOf, summarize } from "@/lib/state";
import { blockedNote, where } from "@/lib/incident-note";
import { SIGN } from "./channel-level";
import { useLive, useTree } from "./live-store";
import { ProblemActions } from "./problem-actions";
import { StateTile } from "./tile";

const day = new Intl.DateTimeFormat("bg-BG", { timeZone: "Europe/Sofia", day: "numeric", month: "long" });

function unknownNote(tree: Tree, node: NodeView, now: number): string {
  if (node.observedAt && !isStale(node.observedAt, now)) {
    const why = node.power === "unknown" ? "Машината не е потвърдена от Proxmox." : node.catalogOnly ? "Няма потвърдена работа." :
      node.answerCheck ? "Няма потвърден отговор." : undefined;
    if (why) return `${where(tree, node)}${why} Проверка ${ageText(node.observedAt, now)}.`;
  }
  const fresh = node.observedAt && stateOf({ ...node, kind: "other" }, now) !== "unknown";
  return `${where(tree, node)}${fresh ? "Още няма завършено пускане." : `Последни данни ${node.observedAt ? ageText(node.observedAt, now) : ""}.`}`;
}

/** A live fault keeps its node actions even if it has no message ID. */
export function TroubleRows({ list, note }: { list: NodeView[]; note?: (node: NodeView) => string }) {
  const now = useLive((s) => s.now);
  const tree = useTree();
  return (
    <ul className="divide-y divide-edge">
      {list.map((node) => (
        <li key={node.id}>
          <Link href={`/?node=${encodeURIComponent(node.id)}`} className="-mx-4 flex min-h-16 items-center gap-4 rounded-lg px-4 py-2 hover:bg-hollow">
            <StateTile state={stateOf(node, now)} minor />
            <span className="min-w-0 flex-1 text-lg">
              <span className="block font-semibold break-words">{node.label}</span>
              <span className="block text-soft break-words">{note ? note(node) : blockedNote(tree, node, now)}</span>
            </span>
            <ChevronRight aria-hidden="true" className="size-5 shrink-0 text-soft" />
          </Link>
          {stateOf(node, now) !== "stopped" && <ProblemActions kind="node" id={node.id} label={node.label} row active={stateOf(node, now) === "blocked"} />}
        </li>
      ))}
    </ul>
  );
}

/** Everything that is wrong now. What is stopped is in the open, the rest is a count that opens on a tap, one at a time. */
export function TroubleGroups() {
  const nodes = useLive((s) => s.status.nodes);
  const now = useLive((s) => s.now);
  const tree = useTree();
  const { blocked, snoozed, stopped, stale, unconfirmed, withIssues } = summarize(nodes, now);
  const folded = [
    { id: "snoozed", title: "Заглушени", Icon: BellOff, list: snoozed, note: (n: NodeView) => `Напомняне на ${day.format(n.snoozedUntil)}. ${blockedNote(tree, n, now)}` },
    { id: "unknown", title: "Непотвърдено състояние", Icon: CircleHelp, list: unconfirmed, note: (n: NodeView) => unknownNote(tree, n, now) },
    { id: "stale", title: "Данни над 3 минути", Icon: Clock, list: stale, note: (n: NodeView) => unknownNote(tree, n, now) },
    { id: "stopped", title: "Спрени", Icon: CirclePause, list: stopped, note: (n: NodeView) => `${where(tree, n)}${n.stoppedSince ? `Спиране: ${ageText(n.stoppedSince, now)}.` : "Без потвърдено начало."} Проверка ${ageText(n.observedAt!, now)}.` },
    { id: "issues", title: "С дребни грешки", Icon: TriangleAlert, list: withIssues, note: (n: NodeView) => `${where(tree, n)}${n.exitCode === 10 && n.about ? n.about : `Работи, но има дребни грешки: ${n.issues}.`}` },
  ];
  return (
    <div className="sheet mt-3 divide-y divide-edge px-4 sm:px-6">
      {blocked.length > 0 && (
        <div data-trouble="blocked">
          <h3 className="pt-4 pb-2 text-lg font-bold text-blocked">С проблем <span className="num">{blocked.length}</span></h3>
          <TroubleRows list={blocked} />
        </div>
      )}
      {folded.map(({ id, title, Icon, list, note }) => list.length > 0 && (
        <details key={id} name="trouble" data-trouble={id} className="group">
          <summary className="flex min-h-14 list-none items-center gap-4 text-lg font-semibold [&::-webkit-details-marker]:hidden">
            <Icon aria-hidden="true" className="size-6 shrink-0" style={{ color: id === "issues" ? `color-mix(in oklab, ${SIGN.yellow} 80%, #121a2c)` : SIGN.grey }} strokeWidth={2.2} />
            <span className="flex-1">{title} <span className="num">{list.length}</span></span>
            <ChevronDown aria-hidden="true" className="size-5 shrink-0 text-soft transition-transform group-open:rotate-180" />
          </summary>
          <div className="pb-4"><TroubleRows list={list} note={note} /></div>
        </details>
      ))}
    </div>
  );
}
