"use client";

import { LockKeyhole, Search } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import type { NodeView, StatusView } from "@/lib/contract";
import { isCore } from "@/lib/pillars";
import { isUnit, mapAncestor, stateOf } from "@/lib/state";
import { MAP_CHANNEL, applyStatus, leaveToLogin, useLive, useLiveStore, useTree } from "./live-store";

function useChange() {
  const store = useLiveStore();
  const [state, setState] = useState<"ready" | "saving" | "failed">("ready");
  const change = async (choice: { nodeId: string; visible: boolean } | { reset: true }) => {
    setState("saving");
    try {
      const response = await fetch("/api/map-visibility", { method: "POST", signal: AbortSignal.timeout(12_000),
        headers: { "Content-Type": "application/json", "x-liveos-csrf": store.getState().csrfToken }, body: JSON.stringify(choice) });
      if (response.status === 401) return leaveToLogin();
      if (!response.ok) throw new Error("refused");
      const status: StatusView = await response.json();
      applyStatus(store, status);
      try {
        const channel = new BroadcastChannel(MAP_CHANNEL);
        channel.postMessage("refresh");
        channel.close();
      } catch { /* Other tabs still have their normal refresh. The write already succeeded. */ }
      setState("ready");
    } catch { setState("failed"); }
  };
  return { change, saving: state === "saving", notice: state !== "ready" && <p role="status" className="py-1 text-soft">
    {state === "saving" ? "Запазвам…" : "Не се запази. Опитай отново."}</p> };
}

const order = ["trueforge", "client/qm", "openmausbot", "nod", "baalda", "garage", "ninerouter", "ops-scripts",
  "factory/codeden", "factory/unassigned", "factory/marshal", "vault"];
type Choice = Pick<NodeView, "id" | "label" | "mapHidden" | "gatewayName"> & { note?: string; fresh?: boolean };

/** The first view on opening the account. These checkboxes never change the separate score strip. */
export function MapSettings() {
  const { change, saving, notice } = useChange();
  const [search, setSearch] = useState("");
  const [hiddenOnly, setHiddenOnly] = useState(false);
  const { nodes, mapExtras } = useLive((s) => s.status);
  const tree = useTree();
  const initial = new Set(useLiveStore().getInitialState().status.nodes.map((n) => n.id));
  const locked = nodes.filter((n) => isCore(n.id) && !n.mapChoice);
  const buildings: Choice[] = (mapExtras ?? []).map((n) => ({ ...n, note: n.id === "garage" ? undefined : "При свързване" }));
  const units: Choice[] = [], figures: Choice[] = [];
  for (const n of nodes) if (n.mapChoice) {
    const bucket = isUnit(n) ? units : n.parentId ? figures : buildings;
    const parent = bucket === figures && n.parentId ? tree.byId.get(n.parentId)?.label : undefined;
    const note = n.garageId ? "В гаража" : n.gatewayName && n.label !== n.gatewayName ? n.gatewayName : parent;
    bucket.push({ id: n.id, label: n.label, mapHidden: n.mapHidden, gatewayName: n.gatewayName, note, fresh: !initial.has(n.id) });
  }
  const rank = (n: Choice) => {
    const i = order.indexOf(n.label.toLowerCase() === "qm" ? "client/qm" : n.id);
    return i < 0 ? order.length : i;
  };
  const sort = (a: Choice, b: Choice) => rank(a) - rank(b) || a.label.localeCompare(b.label, "bg", { numeric: true });
  const choices = [...buildings, ...units, ...figures];
  const query = search.trim().toLocaleLowerCase("bg");
  const hidden = choices.filter(n => n.mapHidden).length;
  const matches = (n: Choice) => (!hiddenOnly || !!n.mapHidden) && [n.label, n.gatewayName].join(" ").toLocaleLowerCase("bg").includes(query);
  const group = (name: string, values: Choice[]) => {
    const options = values.filter(matches).sort(sort);
    if (!options.length) return null;
    return <fieldset className="mb-3 min-w-0" disabled={saving}>
      <legend className="mb-1 font-bold">{name}</legend>
      <div className="grid grid-cols-2 gap-1.5">
        {options.map(({ id, label, mapHidden, note, fresh }) => <label key={id} data-map-setting={id}
          className="flex min-h-11 min-w-0 cursor-pointer items-center gap-2 rounded-lg border border-edge px-2 py-1.5 leading-tight hover:bg-ground has-checked:border-transparent has-checked:bg-hollow has-focus-visible:outline-2 has-focus-visible:outline-ink">
          <input type="checkbox" className="size-5 shrink-0 cursor-pointer accent-ink" aria-describedby={note || fresh ? `map-note-${id}` : undefined} checked={!mapHidden}
            onChange={(e) => change({ nodeId: id, visible: e.currentTarget.checked })} />
          <span className="min-w-0 font-semibold wrap-anywhere">{label}
            {(note || fresh) && <span id={`map-note-${id}`} aria-hidden="true" className="block text-sm font-normal text-soft">{[fresh && "Нов", note].filter(Boolean).join(" · ")}</span>}
          </span>
        </label>)}
      </div>
    </fieldset>;
  };
  return <div className="flex min-h-0 flex-col" data-testid="map-settings">
    <div className="mx-3 my-2 flex min-h-11 shrink-0 items-center gap-2 rounded-lg border border-edge px-2 focus-within:border-ink">
      <Search className="size-5 shrink-0 text-soft" aria-hidden="true" />
      <input type="search" aria-label="Търси в настройките на картата" placeholder="Търси по име" value={search}
        onChange={(e) => { setSearch(e.target.value); setHiddenOnly(false); }} className="min-h-11 min-w-0 flex-1 outline-none placeholder:text-soft" />
      {query ? <span className="text-sm font-semibold text-soft tabular-nums">Намерени: {choices.filter(matches).length + locked.filter(matches).length}</span> :
        <button type="button" aria-pressed={hiddenOnly} onClick={() => setHiddenOnly(!hiddenOnly)}
          className="min-h-11 shrink-0 rounded-lg px-1 text-sm font-semibold text-soft tabular-nums underline aria-pressed:bg-ink aria-pressed:text-white">
          {hiddenOnly ? `Всички · скрити: ${hidden}` : `Скрити: ${hidden}`}
        </button>}
    </div>
    <div className="min-h-0 overflow-y-auto overscroll-contain px-3 pb-2" data-setting-list>
      {group("Показвай на картата", buildings)}
      {group("MCP сървъри", units)}
      {group("Фигури в сградите", figures)}
      {!choices.some(matches) && !locked.some(matches) && <p role="status">{hiddenOnly ? "Няма скрити системи." : "Няма съвпадения."}</p>}
      {locked.some(matches) && <div className="rounded-lg bg-ground p-3">
        <p className="flex items-center gap-2 font-semibold"><LockKeyhole className="size-4" aria-hidden="true" />Винаги видими</p>
        <p className="mt-1 text-soft">{locked.filter(matches).map((n) => n.label).join(", ")}</p>
      </div>}
      <p className="mt-3 text-soft">Отметките са само за картата. Скритите системи остават в списъка, в Archestra, в търсенето и в алармите.</p>
      <button type="button" className="min-h-12 font-semibold underline underline-offset-4" disabled={saving} onClick={() => change({ reset: true })}>Върни по подразбиране</button>
    </div>
    {notice && <div className="shrink-0 px-3">{notice}</div>}
  </div>;
}

/** A hidden building can still need attention even when the upstream message feed is unavailable. */
export function HiddenProblems() {
  const tree = useTree();
  const now = useLive((s) => s.now);
  const { change, saving, notice } = useChange();
  const rows = [...tree.byId.values()].flatMap((node) => {
    if (stateOf(node, now) !== "blocked") return [];
    const building = mapAncestor(tree, node.id);
    const owner = building?.mapHidden ? building : node;
    return owner.mapHidden ? [{ node, owner }] : [];
  });
  if (!rows.length) return null;
  return <section className="sheet mt-4 p-4" aria-label="Проблеми в скрити системи">
    {notice}
    {rows.map(({ node, owner }) => <div key={node.id} className="flex items-center gap-4 border-b border-edge last:border-0">
      <Link className="min-w-0 flex-1 py-2 wrap-anywhere" href={`/?node=${encodeURIComponent(node.id)}`}>
        <span className="block font-bold text-blocked-deep">{node.label} · Има проблем</span>
        {owner.label} · Скрита от картата
      </Link>
      <button type="button" className="btn btn-plain" disabled={saving} onClick={() => change({ nodeId: owner.id, visible: true })}>Покажи</button>
    </div>)}
  </section>;
}
