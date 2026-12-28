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
import { catalogueNote } from "@/lib/service-notes";
import { isStorageNode } from "@/lib/storage";
import { ACTIVE_LABEL, KIND_LABEL, ageText, descendants, isActive, nodeStatusText, scopeText, stateOf } from "@/lib/state";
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
        {q && <p role="status" className="text-soft">{shown.length ? `Намерени: ${shown.length}`