"use client";

import { ArrowLeft, LockKeyhole } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import type { StatusView } from "@/lib/contract";
import { isCore } from "@/lib/pillars";
import { mapAncestor, stateOf } from "@/lib/state";
import { leaveToLogin, useLive, useLiveStore, useTree } from "./live-store";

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
      store.setState({ status, now: Date.parse(status.serverNow), online: true });
      setState("ready");
    } catch { setState("failed"); }
  };
  return { change, saving: state === "saving", notice: state !== "ready" && <p role="status" className="py-1 text-soft">
    {state === "saving" ? "Запазвам…" : "Не се запази. Опитай отново."}</p> };
}

export function MapSettings({ back }: { back: () => void }) {
  const { change, saving, notice } = useChange();
  const nodes = useLive((s) => s.status.nodes);
  const initial = new Set(useLiveStore().getInitialState().status.nodes.map((n) => n.id));
  const choices = nodes.filter((n) => n.mapChoice);
  const locked = nodes.filter((n) => isCore(n.id) && !n.mapChoice);
  return <div className="px-4 pb-4" data-testid="map-settings">
    <button autoFocus type="button" onClick={back} className="flex min-h-12 items-center gap-2 font-semibold"><ArrowLeft className="size-5" aria-hidden="true" />Назад</button>
    <h2 className="text-xl font-bold">Какво се вижда на картата</h2>
    <p className="mb-2 text-soft">Скриването не спира системата и не заглушава алармите.</p>
    <div className="flex min-h-11 flex-wrap items-center justify-between gap-2 font-semibold">Скрити: {choices.filter((n) => n.mapHidden).length}{notice}</div>
    <fieldset disabled={saving} className="divide-y divide-edge">
      <legend className="sr-only">По твой избор</legend>
      {choices.map((node) => <label key={node.id} className="flex min-h-12 cursor-pointer items-center justify-between gap-3 py-2 font-semibold">
        <span className="min-w-0 wrap-anywhere">{node.label}{!initial.has(node.id) && <span className="ml-2 text-sm text-soft">Нова</span>}</span>
        <input type="checkbox" role="switch" checked={!node.mapHidden} onChange={(e) => change({ nodeId: node.id, visible: e.currentTarget.checked })}
          className="h-6 w-11 shrink-0 cursor-pointer appearance-none rounded-full bg-soft p-1 before:block before:size-4 before:rounded-full before:bg-white checked:bg-ink checked:before:translate-x-5" />
      </label>)}
    </fieldset>
    <button type="button" className="min-h-12 font-semibold underline underline-offset-4" disabled={saving} onClick={() => change({ reset: true })}>Върни по подразбиране</button>
    <p className="mt-2 flex items-center gap-2 font-semibold"><LockKeyhole className="size-4" aria-hidden="true" />Винаги видими</p>
    <p className="mt-1 text-soft">{locked.map((n) => n.label).join(", ")}</p>
  </div>;
}

/** A hidden building can still need attention even when the upstream message feed is unavailable. */
export function HiddenProblems() {
  const tree = useTree();
  const now = useLive((s) => s.now);
  const { change, saving, notice } = useChange();
  const rows = [...tree.byId.values()].flatMap((node) => {
    if (stateOf(node, now) !== "blocked") return [];
    const owner = mapAncestor(tree, node.id);
    return owner?.mapHidden ? [{ node, owner }] : [];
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
