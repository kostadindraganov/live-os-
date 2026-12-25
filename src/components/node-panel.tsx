"use client";

import { ArrowLeft, ChevronRight, X } from "lucide-react";
import { useEffect, useRef } from "react";
import type { NodeView } from "@/lib/contract";
import { ACTIVE_LABEL, KIND_LABEL, STATE_LABEL, ageText, descendants, isActive, scopeText, stateOf, summarize, topAncestor } from "@/lib/state";
import { useLive, useTree } from "./live-store";
import { Num } from "./num";
import { StateMark } from "./state-mark";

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
        className="-mx-3 flex min-h-12 w-[calc(100%+1.5rem)] items-center gap-3 rounded-lg px-3 py-2 text-left hover:bg-white"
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

function Attention({ doubt, onOpen }: { doubt: string | null; onOpen: (id: string) => void }) {
  const nodes = useLive((s) => s.status.nodes);
  const now = useLive((s) => s.now);
  const tree = useTree();
  const { blocked, unknown, withIssues, notConnected } = summarize(nodes, now);
  const parent = (node: NodeView) => {
    const top = topAncestor(tree, node.id);
    return top && top.id !== node.id ? `${top.label}. ` : "";
  };
  const empty = blocked.length + unknown.length + withIssues.length === 0;

  return (
    <section aria-labelledby="attention-title">
      <h2 id="attention-title" tabIndex={-1} className="text-2xl font-bold outline-none">Иска внимание</h2>
      {empty ? (
        <p className="mt-3 text-lg text-soft">
          {doubt
            ? `${doubt}. Не знаем дали нещо чака.`
            : notConnected.length === nodes.length
            ? "Няма откъде да знаем. Никоя система още не изпраща данни."
            : "Нищо не чака. Докосни сграда, за да видиш какво има вътре."}
        </p>
      ) : (
        <ul className="mt-3 divide-y divide-edge">
          {blocked.map((n) => (
            <NodeRow key={n.id} node={n} opener onSelect={onOpen} note={`${parent(n)}${n.blockedReason ?? "Има проблем, без посочена причина."}`} />
          ))}
          {unknown.map((n) => (
            <NodeRow key={n.id} node={n} opener onSelect={onOpen} note={`${parent(n)}Последни данни ${n.observedAt ? ageText(n.observedAt, now) : ""}.`} />
          ))}
          {withIssues.map((n) => (
            <NodeRow key={n.id} node={n} opener onSelect={onOpen} note={`${parent(n)}Работи, но има дребни грешки: ${n.issues}.`} />
          ))}
        </ul>
      )}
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
  // Stopped parts first, otherwise the order the source sent.
  const rank = (n: NodeView) => (stateOf(n, now) === "blocked" ? 0 : stateOf(n, now) === "stopped" ? 1 : 2);
  const children = (tree.children.get(node.id) ?? []).toSorted((a, b) => rank(a) - rank(b));
  const groups = Map.groupBy(children, (c) => c.kind);
  const inside = descendants(tree, node.id);
  const blockedInside = inside.filter((n) => stateOf(n, now) === "blocked").length;
  const stoppedInside = inside.filter((n) => stateOf(n, now) === "stopped").length;
  const linked = links
    .filter((l) => l.from === node.id || l.to === node.id)
    .flatMap((l) => tree.byId.get(l.from === node.id ? l.to : l.from) ?? []);

  useEffect(() => {
    title.current?.focus({ preventScroll: true });
    // On a phone the panel sits under the map, so bring it into view.
    if (window.matchMedia("(max-width: 63.99rem)").matches) {
      const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      title.current?.scrollIntoView({ block: "start", behavior: calm ? "auto" : "smooth" });
    }
  }, [node.id]);

  const facts: [string, string | undefined][] = [
    ["Последни данни", node.observedAt ? ageText(node.observedAt, now) : undefined],
    ["Последно ползвано", node.lastUsedAt && ageText(node.lastUsedAt, now)],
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
        <p className="mt-2 rounded-lg bg-blocked-wash px-4 py-3 text-lg">{node.blockedReason ?? "Системата не е посочила причина."}</p>
      )}
      {state === "unknown" && (
        <p className="mt-2 text-lg">Може да работи, но няма свежи данни. Последно беше: {STATE_LABEL[node.state].toLowerCase()}.</p>
      )}
      {state === "not_connected" && <p className="mt-2 text-lg">Още не изпраща данни към Live OS.</p>}
      {node.about && <p className="mt-3 text-lg text-soft">{node.about}</p>}

      <dl className="mt-5 grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-lg">
        {facts.map(([name, value]) => value && (
          <div key={name} className="contents">
            <dt className="text-soft">{name}</dt>
            <dd className="text-right font-semibold"><Num>{value}</Num></dd>
          </div>
        ))}
      </dl>

      {[...groups].map(([kind, items]) => (
        <div key={kind} className="mt-7">
          <h3 className="text-xl font-bold">{KIND_LABEL[kind][1]} <span className="num font-medium text-soft">{items.length}</span></h3>
          <ul className="mt-1 divide-y divide-edge">
            {items.map((child) => <NodeRow key={child.id} node={child} onSelect={onSelect} />)}
          </ul>
        </div>
      ))}

      {linked.length > 0 && (
        <div className="mt-7">
          <h3 className="text-xl font-bold">Свързано с</h3>
          <ul className="mt-2 flex flex-wrap gap-2">
            {linked.map((other) => (
              <li key={other.id}>
                <button type="button" onClick={() => onSelect(other.id)} className="flex min-h-11 items-center gap-2 rounded-lg border border-edge bg-white px-3 font-semibold hover:border-cobalt">
                  <StateMark state={stateOf(other, now)} active={isActive(other, now)} /> {other.label}
                  <span className="sr-only">, {STATE_LABEL[stateOf(other, now)]}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {parent && (
        <button type="button" onClick={() => onSelect(parent.id)} className="mt-6 flex min-h-12 items-center gap-2 font-semibold text-cobalt hover:underline">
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
      {selectedId && <p role="status" className="mb-5 rounded-lg bg-white px-4 py-3 text-lg">Тази част вече не е на картата.</p>}
      <Attention doubt={doubt} onOpen={onOpen} />
    </>
  );
}
