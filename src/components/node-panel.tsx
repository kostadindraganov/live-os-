"use client";

import { ArrowLeft, ChevronDown, ChevronRight, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef } from "react";
import type { NodeView } from "@/lib/contract";
import { untilText } from "@/lib/scripts";
import { ACTIVE_LABEL, KIND_LABEL, STATE_LABEL, ageText, descendants, isActive, scopeText, stateOf, summarize } from "@/lib/state";
import { ExplainButton } from "./chat/explain-button";
import { useLive, useTree } from "./live-store";
import { Num } from "./num";
import { StateMark } from "./state-mark";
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
        className="-mx-4 flex min-h-12 w-[calc(100%+2rem)] items-center gap-4 rounded-lg px-4 py-2 text-left hover:bg-white"
      >
        <StateMark state={state} active={active} />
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
    <section aria-labelledby="attention-title" data-critical={blocked.length}>
      <h2 id="attention-title" tabIndex={-1} className="scroll-mt-4 text-2xl font-bold outline-none">
        Критични грешки {blocked.length > 0 && <span className="num text-blocked">{blocked.length}</span>}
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
      <Link href="/channels/diagnostics" className="mt-2 inline-flex min-h-12 items-center font-semibold underline underline-offset-4">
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

  const skills = groups.get("skill")?.length;
  const troubledNow = state === "blocked" || state === "unknown" || (state === "ok" && node.issues > 0) || blockedInside > 0;

  const facts: [string, string | undefined][] = [
    ["Скилове", skills?.toString()],
    ["Последни данни", node.observedAt ? ageText(node.observedAt, now) : undefined],
    [node.kind === "script" ? "Последно пускане" : "Последно ползвано", node.lastUsedAt && ageText(node.lastUsedAt, now)],
    ["Следващо пускане", node.nextRunAt && state !== "unknown" ? untilText(node.nextRunAt, now) : undefined],
    ["Код от последното пускане", node.exitCode?.toString()],
    ["Инструменти", node.toolsCount?.toString()],
    ["Обхват", scopeText(node.scope)],
    ["Дребни грешки", node.issues > 0 ? String(node.issues) : undefined],
    ["Части вътре", inside.length > 0 ? String(inside.length) : undefined],
    ["С проблем вътре", blockedInside > 0 ? String(blockedInside) : undefined],
    ["Спрени вътре", stoppedInside > 0 ? String(stoppedInside) : undefined],
    ...(node.stats ?? []).map((stat): [string, string] => [stat.label, stat.value]),
  ];

  return (
    <section key={node.id} aria-labelledby="node-title" className="reveal" data-testid="node-panel">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <h2 id="node-title" ref={title} tabIndex={-1} className="scroll-mt-24 text-3xl leading-tight font-bold break-words outline-none">
            {node.label}
          </h2>
          <p className="text-soft">{KIND_LABEL[node.kind][0]}{parent && ` в ${parent.label}`}</p>
        </div>
        <button type="button" onClick={() => onSelect(null)} className="-mt-1 -mr-3 grid size-12 shrink-0 place-items-center rounded-lg hover:bg-white">
          <X aria-hidden="true" className="size-6" />
          <span className="sr-only">Затвори</span>
        </button>
      </div>

      <p className="mt-4 flex items-center gap-2 text-lg font-semibold">
        <StateMark state={state} active={isActive(node, now)} className="size-6" />
        {isActive(node, now) ? ACTIVE_LABEL : STATE_LABEL[state]}
      </p>
      {state === "blocked" && (
        <p className="mt-2 rounded-lg bg-blocked-wash px-4 py-4 text-lg">{node.blockedReason ?? "Системата не е посочила причина."}</p>
      )}
      {state === "unknown" && (
        <p className="mt-2 text-lg">{node.kind === "script" && !node.lastUsedAt ? "Още няма завършено пускане, затова не знаем дали работи."
          : `Може да работи, но няма свежи данни. Последно беше: ${STATE_LABEL[node.state].toLowerCase()}.`}</p>
      )}
      {state === "not_connected" && <p className="mt-2 text-lg">Още не изпраща данни към Live OS.</p>}
      {troubledNow && <ExplainButton id={node.id} label={node.label} />}
      {node.about && <p className="mt-4 text-lg">{node.about}</p>}

      <dl className="mt-6 grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-lg">
        {facts.map(([name, value]) => value && (
          <div key={name} className="contents">
            <dt className="text-soft">{name}</dt>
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
              <summary className="flex min-h-14 list-none items-center gap-4 [&::-webkit-details-marker]:hidden">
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
                <button type="button" onClick={() => onSelect(other.id)} className="flex min-h-12 items-center gap-2 rounded-lg border border-edge bg-white px-4 font-semibold hover:border-ink">
                  <StateMark state={stateOf(other, now)} active={isActive(other, now)} /> {other.label}
                  <span className="sr-only">, {STATE_LABEL[stateOf(other, now)]}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {parent && (
        <button type="button" onClick={() => onSelect(parent.id)} className="mt-6 flex min-h-12 items-center gap-2 font-semibold underline underline-offset-4">
          <ArrowLeft aria-hidden="true" className="size-5" /> Към {parent.label}
        </button>
      )}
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
