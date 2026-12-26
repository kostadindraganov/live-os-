import { Building2, ChevronLeft, ChevronRight, User, Users, Wrench } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { ACTIVE_LABEL, STATE_LABEL, ageText, blockedInsideText, doubtAbout, scopeText } from "@/lib/state";
import { useLive, useTree } from "../live-store";
import { FactoryCaption } from "../factory-caption";
import { Num } from "../num";
import { StateMark } from "../state-mark";
import type { MapProps, PreviewProps } from "../live-map-3d";
import { Ground } from "./ground";
import { type Plan3D, type Site, plan3D } from "./plan";
import { makeRenderer } from "./renderer";

function ModelLayer({ plan, onFailure, onReady }: { plan: Plan3D } & Pick<PreviewProps, "onReady" | "onFailure">) {
  const host = useRef<HTMLDivElement>(null);
  const stage = useRef<ReturnType<typeof makeRenderer> | null>(null);
  useLayoutEffect(() => {
    try {
      stage.current = makeRenderer(host.current!, onFailure);
    } catch {
      onFailure();
    }
    return () => {
      stage.current?.dispose();
      stage.current = null;
    };
  }, [onFailure]);
  useLayoutEffect(() => {
    try {
      if (!stage.current) return;
      stage.current.draw(plan);
      onReady();
    } catch {
      onFailure();
    }
  }, [plan, onFailure, onReady]);
  return <div aria-hidden="true" className="pointer-events-none absolute inset-0" ref={host} />;
}

function Station({ site, now, selectedId, onSelect }: MapProps & { site: Site; now: number }) {
  const { node, unit, blocked, issues, active, state, width, x, top, artHeight, diameter } = site;
  const note = state === "unknown" && node.observedAt ? `Няма данни ${ageText(node.observedAt, now).replace("преди ", "")}`
    : state === "ok" && blocked ? blockedInsideText(blocked) : active ? ACTIVE_LABEL : STATE_LABEL[state];
  const facts = unit && state === "ok" && !blocked && (node.toolsCount !== undefined || node.scope);
  const Scope = node.scope === "org" ? Building2 : node.scope === "personal" ? User : Users;
  return (
    <button
      type="button" data-node={node.id} data-factory={node.factory} data-state={state} data-root={state === "affected" ? node.cause?.root : undefined} aria-pressed={node.id === selectedId}
      onClick={() => onSelect(node.id)}
      className="group absolute flex min-h-11 scroll-mb-20 flex-col items-center text-center"
      style={{ left: x - width / 2, top, width }}
    >
      <span aria-hidden="true" className="relative block" style={{ width: diameter, height: artHeight }}>
        {(blocked || issues) ? (
          <span className={`absolute top-[16%] right-[7%] grid min-h-6 min-w-6 place-items-center rounded-full px-1 font-mono text-base font-bold ring-2 ring-white ${
            blocked ? "bg-[#d92d20] text-white" : "bg-white text-ink shadow-[0_1px_5px_rgb(27_39_64/0.4)]"}`}>
            {(blocked || issues) > 99 ? "99+" : blocked || issues}
          </span>
        ) : null}
      </span>
      <span className="halo line-clamp-2 max-w-full rounded bg-white/85 text-base leading-4.5 font-bold tracking-tight wrap-anywhere underline-offset-3 group-hover:underline group-aria-pressed:text-ink group-aria-pressed:underline">
        {node.label}
      </span>
      {site.factory ? <FactoryCaption view={site.factory} /> : <span className={`halo mt-1 max-w-full rounded bg-white/90 text-base leading-4.5 font-medium tracking-tight ${
        blocked ? "text-[#d92d20]" : active ? "text-[#0047ab]" : "text-soft"}`}>
        {facts ? (
          <span className="flex items-center gap-0.5">
            <StateMark state={state} active={active} className="size-4" />
            <span className="sr-only">{note}. </span>
            {node.toolsCount !== undefined && (
              <>
                <Wrench aria-hidden="true" className="size-4" />
                <span className="font-mono tabular-nums" data-tools={node.toolsCount}>{node.toolsCount}</span>
                <span className="sr-only"> инструмента. </span>
              </>
            )}
            {node.scope && (
              <span title={`Обхват: ${scopeText(node.scope)}`} data-scope={node.scope}>
                <Scope aria-hidden="true" className="size-4" />
                <span className="sr-only">Обхват: {scopeText(node.scope)}</span>
              </span>
            )}
          </span>
        ) : <span className="line-clamp-2 wrap-anywhere"><Num>{note}</Num></span>}
      </span>}
      {blocked > 0 && state !== "ok" && <span className="sr-only">С проблем общо: {blocked}</span>}
      {!blocked && issues > 0 && <span className="sr-only">Дребни грешки: {issues}</span>}
    </button>
  );
}

function Dock({ plan, go }: { plan: Plan3D; go: (page: number) => void }) {
  const { index, pages, total, problems, stopped } = plan;
  return (
    <div className="absolute inset-x-0 flex items-center justify-between gap-1" style={{ top: plan.ground + 8 }}>
      <h2 className="rounded-xl bg-porcelain px-2 py-1 text-base leading-tight font-bold">
        MCP <span className="max-sm:sr-only">сървъри </span>към Archestra <span className="font-mono text-soft">{total}</span>
        {problems > 0 && <span className="text-[#d92d20]"> · С проблем: <span className="font-mono tabular-nums">{problems}</span></span>}
        {stopped > 0 && <span className="text-soft"> · Спрени: <span className="font-mono tabular-nums">{stopped}</span></span>}
      </h2>
      {pages > 1 && (
        <div className="flex shrink-0 items-center rounded-full bg-white">
          <button type="button" className="grid size-11 place-items-center rounded-full hover:bg-ground" aria-label="Предишни MCP сървъри" onClick={() => go((index + pages - 1) % pages)}><ChevronLeft aria-hidden="true" className="size-5" /></button>
          <span className="font-mono font-medium" aria-live="polite">{index + 1}/{pages}</span>
          <button type="button" className="grid size-11 place-items-center rounded-full hover:bg-ground" aria-label="Следващи MCP сървъри" onClick={() => go((index + 1) % pages)}><ChevronRight aria-hidden="true" className="size-5" /></button>
        </div>
      )}
    </div>
  );
}

export function FactoryMap({ onFailure, onReady, ...props }: PreviewProps) {
  const host = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [page, setPage] = useState(0);
  const tree = useTree();
  const { links, source } = useLive((s) => s.status);
  const now = useLive((s) => s.now);
  const online = useLive((s) => s.online);
  const at = source.generatedAt ? Date.parse(source.generatedAt) : 0;
  const [reports, setReports] = useState({ previous: 0, current: at });
  if (at > reports.current) setReports({ previous: reports.current, current: at });
  const fresh = at > 0 && at === reports.current && source.state === "ok" && !doubtAbout(source, now, online);
  const open = props.coding ? "coding" : props.selectedId;
  const plan = useMemo(() => width ? plan3D(tree, links, now, fresh, width, page, reports.previous, open) : null,
    [tree, links, now, fresh, width, page, reports.previous, open]);
  useLayoutEffect(() => {
    const container = host.current!;
    const measure = () => setWidth(container.clientWidth);
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    measure();
    return () => observer.disconnect();
  }, []);

  // The panel scrolls itself on phones. On desktop a click low in the dock can leave its title above the viewport.
  useLayoutEffect(() => {
    if (!props.selectedId || !matchMedia("(min-width: 64rem)").matches) return;
    const title = document.getElementById("node-title");
    if (title && title.getBoundingClientRect().top < 0) title.scrollIntoView({ block: "nearest" });
  }, [props.selectedId]);

  return (
    <div ref={host} className="relative isolate [&_.num]:text-base!" data-testid="map3d" style={{ height: plan?.height }}>
      {plan && (
        <>
          <Ground plan={plan} fresh={fresh} onSlow={onFailure} />
          <ModelLayer plan={plan} onFailure={onFailure} onReady={onReady} />
          {plan.sites.map((site) => <Station key={site.node.id} site={site} now={now} {...props} />)}
          {plan.total > 0 && <Dock plan={plan} go={setPage} />}
        </>
      )}
    </div>
  );
}
