"use client";

import {
  ArrowLeft, ChevronDown, ChevronRight, Clock, History, Boxes, type LucideIcon, OctagonX, SquareTerminal, Timer, TriangleAlert, Users, WandSparkles, Wrench, X,
} from "lucide-react";
import Link from "next/link";
import { type CSSProperties, useEffect, useRef } from "react";
import type { NodeView } from "@/lib/contract";
import { untilText } from "@/lib/scripts";
import { ACTIVE_LABEL, KIND_LABEL, STATE_LABEL, ageText, descendants, isActive, scopeText, stateOf, summarize } from "@/lib/state";
import { Building, glazeOf } from "./building";
import { ExplainButton } from "./chat/explain-button";
import { useLive, useTree } from "./live-store";
import { Num } from "./num";
import { StateMark, StatePill } from "./state-mark";
import { KIND, NodeIcon, Tile } from "./tile";
import { blockedNote } from "./trouble";
import { useChunk } from "./use-chunk";

const loadLog = () => import("./archestra-log").then((m) => m.ArchestraLog);

function Log({ onSelect }: { onSelect: (id: string) => void }) {
  const { part: ArchestraLog, failed, retry } = useChunk(loadLog, true);
  if (ArchestraLog) return <ArchestraLog onSelect={onSelect} />;
  return failed ? (
    <p role="status" className="py-4 text-lg">Дневникът не се зареди. <button type="button" onClick={retry} className="min-h-12 font-semibold underline underline-offset-4">Опитай пак</button></p>
  ) : null;
}

type Select = (id: string | null) => void;

function NodeRow({ node, note, opener, onSelect }: { node: NodeView; note?: string; opener?: boolean; onSelect: (id: string) => void }) {
  const now = useLive((s) => s.now);
  const state = stateOf(node, now);
  const active = isActive(node, now);
  return (
    <li>
      <button
        type="button"
        data-row={opener ? node.id : undefined}
        onClick={() => onSelect(node.id)}
        className="-mx-4 flex min-h-12 w-[calc(100%+2rem)] items-center gap-4 rounded-xl px-4 py-3 text-left hover:bg-hollow"
      >
        <NodeIcon node={node} state={state} active={active} />
        <span className="min-w-0 flex-1">
          <span className="block font-semibold break-words">{node.label}</span>
          <span className="block text-soft">{note ?? (active ? ACTIVE_LABEL : STATE_LABEL[state])}</span>
        </span>
        <ChevronRight aria-hidden="true" className="size-5 shrink-0 text-soft" />
      </button>
    </li>
  );
}

const SHOWN = 6;

/** Only what is stopped. Everything else that is not perfect waits in Диагностика. */
function Critical({ doubt, onOpen }: { doubt: string | null; onOpen: (id: string) => void }) {
  const nodes = useLive((s) => s.status.nodes);
  const now = useLive((s) => s.now);
  const tree = useTree();
  const { blocked, unknown, withIssues, notConnected } = summarize(nodes, now);
  const rest = unknown.length + withIssues.length;

  return (
    <section aria-labelledby="attention-title" data-critical={blocked.length} className="sheet p-6">
      <h2 id="attention-title" tabIndex={-1} className="flex scroll-mt-4 items-center gap-3 text-2xl font-bold outline-none">
        <span>Критични грешки {blocked.length > 0 && <span className="num ml-1 inline-grid min-w-8 place-items-center rounded-full bg-blocked px-2 text-white">{blocked.length}</span>}</span>
      </h2>
      {blocked.length === 0 ? (
        <p className="mt-4 text-lg text-soft">
          {doubt ? `${doubt}. Не знаем дали нещо чака.`
            : notConnected.length === nodes.length ? "Няма откъде да знаем. Никоя система още не изпраща данни."
            : unknown.length > 0 ? "Няма критични грешки. За част от системите обаче няма свежи данни."
            : "Нищо не чака. Докосни сграда, за да видиш какво има вътре."}
        </p>
      ) : (
        <ul className="mt-2 divide-y divide-edge">
          {blocked.slice(0, SHOWN).map((n) => <NodeRow key={n.id} node={n} opener onSelect={onOpen} note={blockedNote(tree, n)} />)}
        </ul>
      )}
      <Link href="/channels/diagnostics" className="btn btn-plain mt-4 w-full">
        {blocked.length > SHOWN ? `Виж всички ${blocked.length} в Диагностика` : rest > 0 ? `Още ${rest} за преглед в Диагностика` : "Виж Диагностика"}
      </Link>
    </section>
  );
}

function Details({ node, onSelect }: { node: NodeView; onSelect: Select }) {
  const now = useLive((s) => s.now);
  const links = useLive((s) => s.status.links);
  const tree = useTree();
  const title = useRef<HTMLHeadingElement>(null);
  const state = stateOf(node, now);
  const parent = node.parentId ? tree.byId.get(node.parentId) : undefined;
  // What has a problem is in the open. In the lists the stopped parts come after the rest that works.
  const children = tree.children.get(node.id) ?? [];
  const troubled = children.filter((c) => stateOf(c, now) === "blocked");
  const groups = Map.groupBy(
    children.toSorted((a, b) => Number(b.kind === "skill") - Number(a.kind === "skill")
      || Number(stateOf(a, now) === "stopped") - Number(stateOf(b, now) === "stopped")).filter((c) => c.kind !== "host"),
    (c) => c.kind,
  );
  // The physical machines are few and are what this system is about, so they are not folded.
  const hosts = children.filter((c) => c.kind === "host");
  const inside = descendants(tree, node.id);
  const blockedInside = inside.filter((n) => stateOf(n, now) === "blocked").length;
  const stoppedInside = inside.filter((n) => stateOf(n, now) === "stopped").length;
  const linked = links
    .filter((l) => l.from === node.id || l.to === node.id)
    .flatMap((l) => tree.byId.get(l.from === node.id ? l.to : l.from) ?? []);

  useEffect(() => {
    title.current?.focus({ preventScroll: true });
    // On a phone the panel takes the place of the map, so start at its top.
    if (window.matchMedia("(max-width: 63.99rem)").matches) window.scrollTo(0, 0);
  }, [node.id]);

  const onMap = node.parentId === null || node.kind === "mcp";
  const [KindMark, kindColor] = KIND[node.kind];
  const tint = onMap ? glazeOf(node.id) : kindColor;
  const skills = groups.get("skill")?.length;
  const troubledNow = state === "blocked" || state === "unknown" || (state === "ok" && node.issues > 0) || blockedInside > 0;

  const facts: [string, string | undefined, LucideIcon?][] = [
    ["Скилове", skills?.toString(), WandSparkles],
    ["Последни данни", node.observedAt ? ageText(node.observedAt, now) : undefined, Clock],
    [node.kind === "script" ? "Последно пускане" : "Последно ползвано", node.lastUsedAt && ageText(node.lastUsedAt, now), History],
    ["Следващо пускане", node.nextRunAt && state !== "unknown" ? untilText(node.nextRunAt, now) : undefined, Timer],
    ["Код от последното пускане", node.exitCode?.toString(), SquareTerminal],
    ["Инструменти", node.toolsCount?.toString(), Wrench],
    ["Обхват", scopeText(node.scope), Users],
    ["Дребни грешки", node.issues > 0 ? String(node.issues) : undefined, TriangleAlert],
    ["Части вътре", inside.length > 0 ? String(inside.length) : undefined, Boxes],
    ["С проблем вътре", blockedInside > 0 ? String(blockedInside) : undefined, OctagonX],
    ["Спрени вътре", stoppedInside > 0 ? String(stoppedInside) : undefined],
    ...(node.stats ?? []).map((stat): [string, string] => [stat.label, stat.value]),
  ];

  return (
    <section key={node.id} aria-labelledby="node-title" className="reveal sheet" style={{ "--glaze": tint } as CSSProperties} data-testid="node-panel">
      {/* The same building or sign as on the map, on a wash of its own colour. */}
      <div className="rounded-t-[1.25rem] bg-[linear-gradient(color-mix(in_oklab,var(--glaze)_30%,#fff),#fff)] px-6 pt-4">
        <div className="flex items-start justify-between">
          {onMap ? <div className="-ml-2 w-28 [&_.bld]:h-auto [&_.bld]:w-full"><Building id={node.id} shape={node.kind === "mcp" ? "mcp" : node.id} state={state} active={isActive(node, now)} /></div>
            : <Tile Icon={KindMark} color={kindColor} className="mt-2 size-16" />}
          <button type="button" onClick={() => onSelect(null)} className="-mr-2 grid size-12 shrink-0 place-items-center rounded-full bg-white shadow-sm hover:bg-hollow">
            <X aria-hidden="true" className="size-6" />
            <span className="sr-only">Затвори</span>
          </button>
        </div>
        <div className="mt-2">
          <h2 id="node-title" ref={title} tabIndex={-1} className="scroll-mt-24 text-3xl leading-tight font-bold break-words outline-none">
            {node.label}
          </h2>
          <p className="text-soft">{KIND_LABEL[node.kind][0]}{parent && ` в ${parent.label}`}</p>
        </div>
      </div>

      <div className="px-6 pt-4 pb-6">
      <StatePill state={state} active={isActive(node, now)}>{isActive(node, now) ? ACTIVE_LABEL : STATE_LABEL[state]}</StatePill>
      {state === "blocked" && (
        <p className="mt-4 rounded-xl border-l-4 border-blocked bg-blocked-wash px-4 py-4 text-lg">{node.blockedReason ?? "Системата не е посочила причина."}</p>
      )}
      {state === "unknown" && (
        <p className="mt-2 text-lg">{node.kind === "script" && !node.lastUsedAt ? "Още няма завършено пускане, затова не знаем дали работи."
          : `Може да работи, но няма свежи данни. Последно беше: ${STATE_LABEL[node.state].toLowerCase()}.`}</p>
      )}
      {state === "not_connected" && <p className="mt-2 text-lg">Още не изпраща данни към Live OS.</p>}
      {troubledNow && <ExplainButton id={node.id} label={node.label} />}
      {node.about && <p className="mt-4 text-lg">{node.about}</p>}

      <dl className="mt-6 grid grid-cols-[minmax(0,1fr)_fit-content(62%)] gap-x-4 gap-y-3 text-lg">
        {facts.map(([name, value, Icon]) => value && (
          <div key={name} className="contents">
            <dt className="flex items-center gap-3 text-soft">{Icon && <Icon aria-hidden="true" className="size-5 shrink-0 text-[color-mix(in_oklab,var(--glaze)_62%,#121a2c)]" />}{name}</dt>
            <dd className="text-right font-semibold"><Num>{value}</Num></dd>
          </div>
        ))}
      </dl>

      {troubled.length > 0 && (
        <div className="mt-8">
          <h3 className="text-xl font-bold">С проблем вътре</h3>
          <ul className="mt-2 divide-y divide-edge">
            {troubled.map((child) => <NodeRow key={child.id} node={child} onSelect={onSelect} note={child.blockedReason} />)}
          </ul>
        </div>
      )}

      {hosts.length > 0 && (
        <div className="mt-8">
          <h3 className="text-xl font-bold">{KIND_LABEL.host[1]} <span className="num font-medium text-soft">{hosts.length}</span></h3>
          <ul className="mt-2 divide-y divide-edge">
            {hosts.map((host) => <NodeRow key={host.id} node={host} onSelect={onSelect} note={host.stats?.map((s) => `${s.label}: ${s.value}`).join(". ")} />)}
          </ul>
        </div>
      )}

      {(groups.size > 0 || node.id === "archestra") && (
        <div className="mt-8 divide-y divide-edge border-y border-edge">
          {[...groups].map(([kind, items]) => (
            <details key={kind} name="inside" className="group">
              <summary className="flex min-h-16 list-none items-center gap-4 [&::-webkit-details-marker]:hidden">
                <Tile Icon={KIND[kind][0]} color={KIND[kind][1]} className="size-10" />
                <h3 className="flex-1 text-xl font-bold">{KIND_LABEL[kind][1]} <span className="num font-medium text-soft">{items.length}</span></h3>
                <ChevronDown aria-hidden="true" className="size-5 shrink-0 text-soft transition-transform group-open:rotate-180" />
              </summary>
              <ul className="divide-y divide-edge pb-2">
                {items.map((child) => <NodeRow key={child.id} node={child} onSelect={onSelect} />)}
              </ul>
            </details>
          ))}
          {node.id === "archestra" && <Log onSelect={onSelect} />}
        </div>
      )}

      {linked.length > 0 && (
        <div className="mt-8">
          <h3 className="text-xl font-bold">Свързано с</h3>
          <ul className="mt-2 flex flex-wrap gap-2">
            {linked.map((other) => (
              <li key={other.id}>
                <button type="button" onClick={() => onSelect(other.id)} className="btn btn-plain !px-3 !text-base">
                  <StateMark state={stateOf(other, now)} active={isActive(other, now)} /> {other.label}
                  <span className="sr-only">, {STATE_LABEL[stateOf(other, now)]}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {parent && (
        <button type="button" onClick={() => onSelect(parent.id)} className="btn btn-plain mt-6">
          <ArrowLeft aria-hidden="true" className="size-5" /> Към {parent.label}
        </button>
      )}
      </div>
    </section>
  );
}

export function NodePanel({ doubt, selectedId, onSelect, onOpen }: {
  doubt: string | null;
  selectedId: string | null;
  onSelect: Select;
  onOpen: (id: string) => void;
}) {
  const tree = useTree();
  const node = selectedId ? tree.byId.get(selectedId) : undefined;
  if (node) return <Details node={node} onSelect={onSelect} />;
  return (
    <>
      {selectedId && <p role="status" className="mb-6 rounded-lg bg-white px-4 py-4 text-lg">Тази част вече не е на картата.</p>}
      <Critical doubt={doubt} onOpen={onOpen} />
    </>
  );
}
