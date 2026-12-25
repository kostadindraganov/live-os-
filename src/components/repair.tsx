"use client";
import { Clock3, Wrench } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { REPAIR_LABEL, type ProblemRef, type RepairAction, type RepairRequest, type Result } from "@/lib/repair";
import { leaveToLogin, useLiveStore, usePolling } from "./live-store";

export async function submitRepair(target: RepairRequest, csrf: string): Promise<Result> {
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

/** A list may hold hundreds of rows. Only a row that was really on the screen asks the server. */
function useSeen(at: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState(at);
  useEffect(() => {
    if (seen || !ref.current) return;
    const watch = new IntersectionObserver((all) => { if (all.some((e) => e.isIntersecting)) setSeen(true); });
    watch.observe(ref.current);
    return () => watch.disconnect();
  }, [seen]);
  return { ref, seen };
}
const MOVING = new Set(["created", "working", "awaiting_approval"]);

/**
 * "Оправи", and in the chat also "Остави за по-късно". The server decides who gets the task and whether it needs an approval.
 * `row`: one of many. It asks once and says nothing until he presses. `incident` comes from the explanation he read.
 */
export function Repair({ kind, id, incident, active = true, row = false, later = false, name }: ProblemRef & {
  active?: boolean; row?: boolean; later?: boolean; name?: string;
}) {
  const store = useLiveStore();
  const { ref, seen } = useSeen(!row);
  const [result, set] = useState<Result>();
  const [pressed, setPressed] = useState<RepairAction | null>(null);
  const [asked, setAsked] = useState(false);
  const posting = useRef(false);
  const follow = !row || !result || result.state === "changed" || result.state === "unconfirmed" && asked || !!result.receipt && MOVING.has(result.receipt.status);
  const route = `/api/repairs?${new URLSearchParams({ kind, id, ...(incident && { incident }) })}`;
  usePolling<Result>(!pressed && seen && follow ? route : null, (next) => {
    if (!posting.current) set(next ?? { state: "unconfirmed" });
  }, true);
  const send = async (action: RepairAction) => {
    if (posting.current) return;
    posting.current = true; setPressed(action); setAsked(true);
    const version = incident ?? result?.problem?.incident;
    // A server without versions of a problem knows only the first, short request.
    set(await submitRepair(version ? { kind, id, incident: version, action } : { kind, id }, store.getState().csrfToken));
    posting.current = false; setPressed(null);
  };
  const receipt = result?.receipt;
  const can = result?.state === "available" || receipt?.status === "deferred";
  const buttons = can && result?.problem?.repairable !== false && (active || !!result?.problem);
  const say = receipt || result && asked && !can || !row && active && result && !can;
  const small = row ? "!min-h-11 !px-4 !text-base" : "flex-1";
  const whose = name ? (what: string) => `${what}: ${name}` : () => undefined;
  return (
    <div ref={ref} className={row ? "flex min-h-11 min-w-px flex-wrap items-center gap-2" : buttons || say ? "flex min-w-0 flex-1 flex-wrap items-center gap-2" : "hidden"}>
      {say && <p role="status" data-repair={receipt?.status ?? result.state} className="min-w-0 wrap-anywhere text-soft">
        {receipt ? <a href={receipt.url} rel="noreferrer" target="_blank" className="inline-flex min-h-11 items-center font-bold underline underline-offset-4">{repairMessage(result)}</a> : repairMessage(result)}
      </p>}
      {buttons && <button type="button" disabled={!!pressed} aria-label={whose("Оправи")} className={`btn btn-plain ${small}`} onClick={() => void send("fix")}>
        <Wrench aria-hidden="true" className="size-5 shrink-0" /> {pressed === "fix" ? "Проверявам…" : "Оправи"}
      </button>}
      {buttons && later && result?.problem && !receipt && <button type="button" disabled={!!pressed} className={`btn btn-plain ${small}`} onClick={() => void send("later")}>
        <Clock3 aria-hidden="true" className="size-5 shrink-0" /> {pressed === "later" ? "Записвам…" : "Остави за по-късно"}
      </button>}
    </div>
  );
}
