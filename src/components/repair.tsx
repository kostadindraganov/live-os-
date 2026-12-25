"use client";
import { useRef, useState } from "react";
import { REPAIR_LABEL, type Result, type Target } from "@/lib/repair";
import { leaveToLogin, useLiveStore, usePolling } from "./live-store";

export async function submitRepair(target: Target, csrf: string): Promise<Result> {
  try {
    const res = await fetch("/api/repairs", { method: "POST", headers: { "Content-Type": "application/json", "x-liveos-csrf": csrf }, body: JSON.stringify(target), signal: AbortSignal.timeout(10000) });
    if (res.status === 401) leaveToLogin();
    const reply = await res.json() as Result;
    if (reply.state) return reply;
  } catch { /* Reconcile by GET, never automatically replay the POST. */ }
  return { state: "unconfirmed" };
}
export const repairMessage = (r: Result) => r.receipt ? `${REPAIR_LABEL[r.receipt.status]} · ${r.receipt.id}`
  : r.state === "not_connected" ? "Live OS още няма достъп до борда."
  : r.state === "changed" ? "Проблемът вече не е потвърден. Обнови картата."
  : "Няма потвърждение от борда. Проверявам статуса.";

export function Repair({ kind, id, active = true }: Target & { active?: boolean }) {
  const store = useLiveStore();
  const [result, set] = useState<Result>();
  const [busy, setBusy] = useState(false);
  const posting = useRef(false);
  const route = `/api/repairs?${new URLSearchParams({ kind, id })}`;
  usePolling<Result>(busy ? null : route, (next) => {
    if (!posting.current) set(next ?? { state: "unconfirmed" });
  }, true);
  if (!result || (!active && !result.receipt)) return null;
  const send = async () => {
    if (posting.current) return;
    posting.current = true; setBusy(true);
    const reply = await submitRepair({ kind, id }, store.getState().csrfToken);
    set(reply); posting.current = false; setBusy(false);
  };
  if (result.state === "available") return (
    <button type="button" disabled={busy} className="min-h-12 rounded-full border border-edge bg-white px-5 font-bold hover:border-ink" onClick={() => void send()}>{busy ? "Проверявам…" : "Оправи"}</button>
  );
  return <p role="status" className="my-2 min-w-0 wrap-anywhere text-soft">
    {result.receipt ? <a href={result.receipt.url} rel="noreferrer" target="_blank" className="inline-flex min-h-12 items-center font-bold underline underline-offset-4">{repairMessage(result)}</a> : repairMessage(result)}
  </p>;
}
