"use client";

import { useState } from "react";
import type { LinkState } from "@/lib/approval-buttons";
import { SURFACES } from "@/lib/inbox";
import { useLive, useLiveStore } from "./live-store";

export function ApprovalLinks({ initial }: { initial: LinkState[] }) {
  const live = useLiveStore();
  const now = useLive((s) => s.now);
  const [links, setLinks] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  if (!initial.length) return null;
  async function change(surface: LinkState["surface"], enabled: boolean) {
    setBusy(true); setNotice("");
    try {
      const r = await fetch(`/api/approval-links/${surface}`, { method: "POST",
        headers: { "content-type": "application/json", "x-liveos-csrf": live.getState().csrfToken },
        body: JSON.stringify({ enabled }), signal: AbortSignal.timeout(10_000) });
      if (!r.ok) throw Error();
      const state = await r.json() as LinkState;
      setLinks((rows) => rows.map((i) => i.surface === surface ? state : i));
      setNotice(`${SURFACES[surface]}: ${enabled ? "включено за този вход, до 24 часа" : "изключено"}.`);
    } catch { setNotice("Промяната не е потвърдена. Презареди и провери."); }
    finally { setBusy(false); }
  }
  return <details className="mt-4 border-y border-edge pb-1">
    <summary className="min-h-12 cursor-pointer py-3 font-bold">Бутони в личните чатове</summary>
    <p className="text-soft">Включи решенията от личния чат за до 24 часа. Всяка заявка се решава отделно. Изходът от тази сесия ги изключва.</p>
    {links.map(({ surface, expiresAt }) => {
      const on = expiresAt !== null && now < expiresAt;
      return <div key={surface} className="flex flex-col justify-between gap-2 py-2 sm:flex-row sm:items-center">
        <span>{SURFACES[surface]} · {on ? `до ${new Date(expiresAt).toLocaleString("bg-BG", { timeZone: "Europe/Sofia", dateStyle: "short", timeStyle: "short" })}` : "Изключено"}</span>
        <button type="button" disabled={busy} className="min-h-12 rounded-xl bg-white px-4 font-bold shadow-sm disabled:opacity-60"
          onClick={() => change(surface, !on)}>{on ? "Изключи" : "Включи"} {SURFACES[surface]}</button>
      </div>;
    })}
    <p role="status" className="py-1 text-soft">{notice}</p>
  </details>;
}
