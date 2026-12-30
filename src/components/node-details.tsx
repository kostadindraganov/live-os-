"use client";

import { PagedList } from "./paged-list";
import {
  ArrowLeft, ChevronDown, Clock, Hash, History, Layers, type LucideIcon, OctagonX, Timer, TriangleAlert, Users, WandSparkles, Wrench, X,
} from "lucide-react";
import { type CSSProperties, useEffect, useRef, useState } from "react";
import { bgNumber, formatMetric } from "@/lib/numbers";
import type { NodeView } from "@/lib/contract";
import { codingStatus, factoryView } from "@/lib/coding";
import { nextRunText } from "@/lib/scripts";
import { issueLabel, measurementNote, metricText, unknownReason } from "@/lib/observation";
import { partialRead } from "@/lib/service-notes";
import { isStorageNode } from "@/lib/storage";
import { ACTIVE_LABEL, KIND_LABEL, ageText, countStoppedParts, descendants, isActive, nodeStatusText, scopeText, stateOf } from "@/lib/state";
import { AgentScore } from "./score-panel";
import { PILL } from "./channel-level";
import { Building, glazeOf } from "./miniature";
import { useLive, useTree } from "./live-store";
import { Num } from "./num";
import { StateMark, StatePill } from "./state-mark";
import { KIND, Tile } from "./tile";
import { WayBack } from "./way-back";
import { Remind } from "./remind";
import { BeforeProblem } from "./before-problem";
import { CodingFacts } from "./coding-facts";
import { QmPanel } from "./qm-panel";
import { AgentWeekDetails } from "./agent-week";
import { AgentRoster, roleIcon } from "./agent-roster";
import { NodeRow } from "./node-row";
import { ProblemActions } from "./problem-actions";
import { StorageDetails, useStorageView } from "./storage-details";
import { useChunk } from "./use-chunk";

const loadLog = () => import("./archestra-log");
function Log({ agent, onSelect }: { agent?: string; onSelect: (id: string) => void }) {
  const { part, failed, retry } = useChunk(loadLog, true);
  if (part) return agent ? <part.AgentLog id={agent} /> : <part.ArchestraLog onSelect={onSelect} />;
  return failed ? (
    <p role="status" className="py-4 text-lg">Дневникът не се зареди. <button type="button" onClick={retry} className="min-h-12 font-semibold underline underline-offset-4">Опитай пак</button></p>
  ) : null;
}

type Select = (id: string | null) => void;

function Kinds({ kind, items, onSelect }: { kind: NodeView["kind"]; items: NodeView[]; onSelect: Select }) {
  const [query, setQuery] = useState("");
  const q = query.trim().toLocaleLowerCase("bg");
  const type = (n: NodeView) => n.kind === "mcp" && n.garageId && !n.mapHidden ? "В гаража" : n.id.startsWith("ninerouter/provider/") ? "Доставчик" : n.id.startsWith("ninerouter/combo/")
    ? "Комбинация" : n.id.startsWith("ninerouter/model/") ? "Модел" : "";
  const title = KIND_LABEL[kind][1];
  const shown = q ? items.filter((n) => [n.label, type(n)].join(" ").toLocaleLowerCase("bg").includes(q)) : items;
  return (
    <details name="inside" className="group">
      <summary className="flex min-h-16 list-none items-center gap-4 [&::-webkit-details-marker]:hidden">
        <Tile Icon={KIND[kind][0]} color={KIND[kind][1]} className="size-10" />
        <h3 className="flex-1 text-xl font-bold">{KIND_LABEL[kind][1]} <span className="num font-medium text-soft">{bgNumber.format(items.length)}</span></h3>
        <ChevronDown aria-hidden="true" className="size-5 shrink-0 text-soft transition-transform group-open:rotate-180" />
      </summary>
      {(items.length > 10 || query) && <>
        <input type="search" className="mb-2 min-h-12 w-full rounded-xl border border-edge px-3 text-base" value={query}
          onChange={(e) => setQuery(e.target.value)} aria-label={`Търси в ${title}`} placeholder="Име или тип" />
        {q && <p role="status" className="text-soft">{shown.length ? `Намерени: ${shown.length}` : "Няма съвпадения."}</p>}
      </>}
      <PagedList key={q} items={shown} label={title} className="divide-y divide-edge pb-2"
        render={child => <NodeRow key={child.id} node={child} onSelect={onSelect} prefix={type(child)} />} />
    </details>
  );
}

export function Details({ node, onSelect }: { node: NodeView; onSelect: Select }) {
  const now = useLive((s) => s.now);
  const links = useLive((s) => s.status.links);
  const tree = useTree();
  const title = useRef<HTMLHeadingElement>(null);
  const state = stateOf(node, now);
  const note = node.id === "brain" && state === "ok" ? undefined : measurementNote(node);
  const impacted = [...tree.byId.values()].filter((n) => n.cause?.root === node.id && stateOf(n, now) === "affected");
  const cause = state === "affected" && node.cause ? tree.byId.get(node.cause.root) : undefined;
  const parent = node.parentId ? tree.byId.get(node.parentId) : undefined;
  // What has a problem is in the open. In the lists the stopped parts come after the rest that works.
  const children = tree.children.get(node.id) ?? [];
  const hub = node.id === "archestra";
  const agent = node.kind === "agent";
  const coding = agent && node.factory ? codingStatus(node, now) : undefined;
  const scored = useLive((s) => s.status.audit?.agents.some((a) => a.nodeId === node.id));
  const agents = hub ? children.filter((c) => c.kind === "agent") : [];
  const troubled = children.filter((c) => stateOf(c, now) === "blocked" && !(hub && c.kind === "agent"));
  const groups = Map.groupBy(
    children.filter((n) => !troubled.includes(n)).toSorted((a, b) => Number(b.kind === "skill") - Number(a.kind === "skill")
      || Number(stateOf(a, now) === "stopped") - Number(stateOf(b, now) === "stopped")).filter((c) => c.kind !== "host" && !(hub && c.kind === "agent")),
    (c) => c.kind,
  );
  // A place that holds something tells itself what is inside, so its plain list is only for when that cannot be read.
  const stored = isStorageNode(node.id);
  const view = useStorageView(stored ? node.id : null);
  const serviceOnly = ["brain", "register", "corpus", "coolify", "omnigraph"].includes(node.id);
  const advisory = state === "ok" && (serviceOnly ? partialRead(node.id, view, now, node.stats) ?? (node.id === "coolify" || view === undefined ? node.advisory : undefined) : node.advisory);
  const warning = advisory || (state === "ok" && (node.id === "ninerouter" || node.id === "coolify") && node.issues > 0 && `${issueLabel(node)}: ${node.issues}.`);
  const stores = stored ? groups.get("store") : undefined;
  if (stores) groups.delete("store");
  // The physical machines are few and are what this system is about, so they are not folded.
  const hosts = children.filter((c) => c.kind === "host" && !troubled.includes(c));
  const inside = descendants(tree, node.id);
  const blockedInside = inside.filter((n) => stateOf(n, now) === "blocked").length;
  const stoppedInside = countStoppedParts(inside, now);
  const linked = [...new Set(links.filter((l) => l.from === node.id || l.to === node.id)
    .map((l) => l.from === node.id ? l.to : l.from))].flatMap((id) => tree.byId.get(id) ?? []);

  useEffect(() => {
    title.current?.focus({ preventScroll: true });
    // On a phone the panel takes the place of the map, so start at its top.
    if (window.matchMedia("(max-width: 63.99rem)").matches) window.scrollTo(0, 0);
  }, [node.id]);

  const onMap = node.parentId === null || node.kind === "mcp";
  const [DefaultMark, kindColor] = KIND[node.kind];
  const KindMark = agent ? roleIcon(node.role ?? "") : DefaultMark;
  const tint = onMap ? glazeOf(node.id) : kindColor;
  const skills = groups.get("skill")?.length;
  const troubledNow = state === "blocked" || state === "snoozed" || state === "unknown" || (state === "ok" && node.issues > 0) || blockedInside > 0;

  const facts: [string, string | undefined, LucideIcon?][] = [
    ["Скилове", skills?.toString(), WandSparkles],
    ["Роля", agent ? node.role : undefined, Users],
    ["Модел / combo", agent ? node.modelName ?? (coding ? undefined : "Не се чете") : undefined, Layers],
    ["Проба за отговор", (agent && (!coding || node.answerCheck)) || node.kind === "model" ? state === "stopped" ? "Спряно" : !node.answerCheck ? "Без проба"
      : node.answerCheck.outcome === "pending" ? "Чака проба" : state === "unknown" ? "Не се потвърждава"
      : node.answerCheck.outcome === "answered" ? "Отговаря" : "Без потвърден отговор" : undefined, Clock],
    ["Последна проба", node.answerCheck?.at && ageText(node.answerCheck.at, now), History],
    ["Последни данни", !stored && node.observedAt ? ageText(node.observedAt, now) : undefined, Clock],
    [agent ? "Последна активност" : node.kind === "script" ? "Последно пускане" : "Последно ползвано", coding ? undefined : node.lastUsedAt ? ageText(node.lastUsedAt, now) : agent ? "Няма запис" : undefined, History],
    ["Следващо пускане", nextRunText(node, now), Timer],
    ["Код от последното пускане", node.exitCode?.toString(), Hash],
    ["Инструменти", coding ? undefined : node.toolsCount !== undefined ? metricText(String(node.toolsCount)) : agent ? "Не се чете" : undefined, Wrench],
    ["Обхват", (node.id === "client/qm" || (node.kind === "client" && node.label.trim().toUpperCase() === "QM"))
      ? node.scope ? `${scopeText(node.scope)} · настройка на gateway, не проверка на права` : "Не е потвърден"
      : scopeText(node.scope), Users],
    [issueLabel(node), node.issues > 0 ? metricText(String(node.issues)) : undefined, TriangleAlert],
    ["Части вътре", !stored && inside.length > 0 ? String(inside.length) : undefined, Layers],
    ["С проблем вътре", blockedInside > 0 ? String(blockedInside) : undefined, OctagonX],
    ["Спрени вътре", stoppedInside > 0 ? String(stoppedInside) : undefined],
    ...(node.id === "omnigraph" || node.id === "vault" ? [] : node.stats ?? []).filter((s) => node.id !== "corpus" || s.label !== "Таблици").map((stat): [string, string] => [stat.label, metricText(stat.value)]),
  ];

  return (
    <section key={node.id} aria-labelledby="node-title" className={coding ? "coding-screen reveal sheet" : "reveal sheet"} style={{ "--glaze": tint } as CSSProperties} data-testid="node-panel">
      {coding && <button type="button" className="coding-back flex min-h-11 items-center gap-2 px-6 font-semibold lg:hidden"
        onClick={() => window.history.state?.fromRoster ? window.history.back() : onSelect(parent?.id ?? null)}>
        <ArrowLeft aria-hidden="true" className="size-5" />Назад
      </button>}
      {/* The same building or sign as on the map, on a wash of its own colour. */}
      <div className="rounded-t-[1.25rem] bg-[linear-gradient(color-mix(in_oklab,var(--glaze)_30%,#fff),#fff)] px-6 pt-4">
        {onMap ? <div className="-ml-2 w-28 [&_.bld]:h-auto [&_.bld]:w-full"><Building id={node.id} shape={node.kind === "mcp" ? "mcp" : node.id} state={state} active={isActive(node, now)} /></div>
          : <Tile Icon={KindMark} color={kindColor} className="mt-2 size-16" />}
      </div>
      <div className={`flex items-center justify-between gap-2 bg-white px-6 py-2 ${coding ? "lg:sticky" : "sticky"} top-0 z-10`}>
        <h2 id="node-title" ref={title} tabIndex={-1} className="min-w-0 scroll-mt-24 text-3xl leading-tight font-bold wrap-anywhere outline-none">
          {node.label}
        </h2>
        <button type="button" onClick={() => onSelect(null)} className="-mr-2 grid size-12 shrink-0 place-items-center rounded-full bg-white shadow-sm hover:bg-hollow">
          <X aria-hidden="true" className="size-6" />
          <span className="sr-only">Затвори</span>
        </button>
      </div>
      <div className="px-6">
        <p className="text-soft wrap-anywhere">{coding ? `${parent?.label ?? "Кодери по машини"} · ${node.codingType ?? "Други"}` :
          <>{KIND_LABEL[node.kind][0]}{parent && ` в ${parent.label}`}</>}</p>
        {agent && (!coding || scored) && <AgentScore id={node.id} />}
      </div>

      <div className="px-6 pt-4 pb-6">
      {node.kind === "mcp" ? <span className="mr-2 text-soft">MCP:</span> :
        (stored || hub || node.id === "ninerouter" || node.id === "ops-scripts") && node.kind === "system" && <span className="mr-2 text-soft">Услуга:</span>}
      {warning ? <div data-advisory className={`mt-1 rounded-xl px-3 py-2 ${PILL.yellow}`}>
        <p className="flex items-center gap-2 font-bold"><TriangleAlert aria-hidden="true" className="size-5 shrink-0" />
          {serviceOnly && node.id !== "coolify" ? "Частични данни" : nodeStatusText(node, now)}</p>
        <p className="mt-1 wrap-anywhere">{warning}</p>
      </div> : coding ? <StatePill state={coding.state} active={coding.working}>{coding.label}</StatePill> :
        <StatePill state={agent && state === "ok" && node.catalogOnly && !isActive(node, now) ? "not_connected" : state} active={isActive(node, now)}>{serviceOnly && node.id !== "coolify" && state === "ok" ? "Отговаря" : isActive(node, now) ? ACTIVE_LABEL : agent && state === "ok" && node.catalogOnly ? "Наличен" : nodeStatusText(node, now)}</StatePill>}
      {hub && stoppedInside > 0 && <p className="mt-2 text-soft" data-hub-stops>Спрени части: <Num>{String(stoppedInside)}</Num>. Броим и архивираните агенти.</p>}
      {state === "blocked" && (
        <p className="mt-4 rounded-xl border-l-4 border-blocked bg-blocked-wash px-4 py-4 text-lg">{node.blockedReason ?? "Системата не е посочила причина."}</p>
      )}
      {state === "blocked" && node.reminder && <p className="mt-4 text-lg font-bold">Напомняне: алармата беше заглушена. {node.reminder === "changed" ? "Причината вече е друга." : "Проблемът още стои."}</p>}
      {state === "snoozed" && <p className="mt-4 rounded-xl border-l-4 border-edge bg-hollow px-4 py-4 text-lg">{node.blockedReason ?? "Системата не е посочила причина."}</p>}
      {(state === "blocked" || state === "affected" || state === "snoozed") && <BeforeProblem key={node.id} node={node} onSelect={onSelect} />}
      {state === "unknown" && <p className="mt-2 text-lg">{unknownReason(node, now)}</p>}
      {state === "not_connected" && <p className="mt-2 text-lg">Още не изпраща данни към Live OS.</p>}
      {note && <p className="mt-2 text-soft">{note}</p>}
      {coding && <CodingFacts node={node} now={now} />}
      {(node.id === "client/qm" || (node.kind === "client" && node.label.trim().toUpperCase() === "QM")) && <QmPanel />}
      <div className="empty:hidden">
        <ProblemActions key={node.id} kind="node" id={node.id} label={node.label} explain={troubledNow} fix={!cause} active={state === "blocked"} />
      </div>
      <Remind key={`remind ${node.id}`} node={node} />
      {agent && node.about && node.about.length > 180 ? <details className="mt-3">
        <summary className="min-h-12 py-3 text-lg font-semibold">Описание на агента</summary>
        <p className="text-lg wrap-anywhere">{node.about}</p>
        {node.about.endsWith("…") && <p className="mt-1 text-soft">Полученото описание е съкратено.</p>}
      </details> : (node.about || (agent && !coding)) && <p className="mt-4 text-lg wrap-anywhere">{node.about ?? "Описанието не се чете."}</p>}
      {hub && <AgentRoster agents={agents} now={now} onSelect={onSelect} />}
      {cause && <button type="button" data-cause={cause.id} onClick={() => onSelect(cause.id)}
        className="mt-2 flex min-h-12 w-full items-center gap-2 rounded-xl border border-edge bg-white px-4 py-3 text-left font-semibold hover:border-ink">
        <ArrowLeft className="size-5 shrink-0" aria-hidden="true" /> Причина: {cause.label}
      </button>}
      {impacted.length > 0 && <section className="mt-4" data-cascade={node.id}>
        <h3 className="text-lg font-bold">Засегнати възли <span className="num">{bgNumber.format(impacted.length)}</span></h3>
        <ul className="divide-y divide-edge">{impacted.map((n) => (
          <NodeRow key={n.id} node={n} onSelect={onSelect} note={n.cause?.via === node.id ? "Следствие" : `През ${tree.byId.get(n.cause!.via)?.label}`} />
        ))}</ul>
      </section>}

      {stored && <StorageDetails key={`store ${node.id}`} id={node.id} view={view} onSelect={onSelect} rest={stores && <div className="mt-6 divide-y divide-edge border-y border-edge"><Kinds kind="store" items={stores} onSelect={onSelect} /></div>} />}

      <dl className="mt-6 empty:hidden grid grid-cols-[minmax(0,1fr)_fit-content(55%)] gap-x-4 [&_dd]:wrap-anywhere gap-y-3 text-lg">
        {facts.map(([name, value, Icon]) => value && (
          <div key={name} className="contents">
            <dt className="flex items-center gap-3 text-soft">{Icon && <Icon aria-hidden="true" className="size-5 shrink-0 text-[color-mix(in_oklab,var(--glaze)_62%,#121a2c)]" />}{name}</dt>
            <dd className="text-right font-semibold"><Num>{["Роля", "Модел / combo", "Обхват"].includes(name) ? value : formatMetric(value)}</Num></dd>
          </div>
        ))}
      </dl>

      {agent && <AgentWeekDetails id={node.id} coding={!!coding} />}
      {agent && <Log key={node.id} agent={node.id} onSelect={onSelect} />}
      {troubled.length > 0 && (
        <div className="mt-8">
          <h3 className="text-xl font-bold">С проблем вътре</h3>
          <ul className="mt-2 divide-y divide-edge">
            {troubled.map((child) => <NodeRow key={child.id} node={child} onSelect={onSelect} note={child.blockedReason} />)}
          </ul>
        </div>
      )}

      {node.kind === "system" && <WayBack key={`back ${node.id}`} id={node.id} />}
      {hosts.length > 0 && (
        <div className="mt-8">
          <h3 className="text-xl font-bold">{KIND_LABEL.host[1]} <span className="num font-medium text-soft">{hosts.length}</span></h3>
          <ul className="mt-2 divide-y divide-edge">
            {hosts.map((host) => <NodeRow key={host.id} node={host} onSelect={onSelect} note={host.stats?.map((s) => `${s.label}: ${metricText(s.value)}`).join(". ")} />)}
          </ul>
        </div>
      )}

      {(groups.size > 0 || node.id === "archestra") && (
        <div className="mt-8 divide-y divide-edge border-y border-edge">
          {[...groups].map(([kind, items]) => <Kinds key={kind} kind={kind} items={items} onSelect={onSelect} />)}
          {node.id === "archestra" && <Log onSelect={onSelect} />}
        </div>
      )}

      {linked.length > 0 && (
        <div className="mt-8">
          <h3 className="text-xl font-bold">Свързано с</h3>
          <ul className="mt-2 flex flex-wrap gap-2">
            {linked.map((other) => {
              const view = factoryView(tree, other, now);
              const state = view?.mark ?? stateOf(other, now);
              const partial = !view && state === "ok" && !!other.advisory && (other.id === "brain" || other.id === "omnigraph");
              return <li key={other.id}>
                <button type="button" onClick={() => onSelect(other.id)} className="btn btn-plain !px-3 !text-base">
                  <StateMark state={state} active={view?.working ?? isActive(other, now)} warning={partial} /> {other.label}
                  <span className={view || partial ? "text-soft" : "sr-only"}>, {partial ? "Частични данни" : view?.label ?? nodeStatusText(other, now)}</span>
                  {other.mapHidden && <span className="text-soft">· скрито от картата</span>}
                </button>
              </li>;
            })}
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
