"use client";
import { Wrench } from "lucide-react";
import { useRef, useState } from "react";
import { repairMessage, type ProblemRef, type Receipt, type RepairAction, type RepairRequest, type Result } from "@/lib/repair";
export { repairMessage };
import { leaveToLogin, useLiveStore, usePolling } from "./live-store";
import { useSeen } from "./use-seen";

export async function submitRepair(target: RepairRequest, csrf: string): Promise<Result> {
  try {
    const res = await fetch("/api/repairs", { method: "POST", headers: { "Content-Type": "application/json", "x-liveos-csrf": csrf }, body: JSON.stringify(target), signal: AbortSignal.timeout(10000) });
    if (res.status === 401) leaveToLogin();
    const reply = await res.json() as Result;
    if (reply.state) return reply;
  } catch { /* Reconcile by GET, never automatically replay the POST. */ }
  return { state: "unconfirmed" };
}

const MOVING = new Set(["created", "working", "awaiting_approval"]);

export function useRepair({ kind, id, incident }: ProblemRef, wait: boolean, row: boolean, initial?: Receipt) {
  const store = useLiveStore();
  const [result, set] = useState<Result | undefined>(initial && { state: "recorded", receipt: initial });
  const [pressed, setPressed] = useState<RepairAction | null>(null);
  const [asked, setAsked] = useState<RepairAction | null>(null);
  const posting = useRef(false);
  const follow = !row || !result || result.state === "changed" || result.state === "unconfirmed" && asked || !!result.receipt && MOVING.has(result.receipt.status);
  const route = `/api/repairs?${new URLSearchParams({ kind, id, ...(incident && { incident }) })}`;
  usePolling<Result>(!pressed && !wait && follow ? route : null, (next) => {
    if (!posting.current) set(next ?? { state: "unconfirmed" });
  }, true);
  const send = async (action: RepairAction) => {
    if (posting.current) return;
    posting.current = true; setPressed(action); setAsked(action);
    const version = incident ?? result?.problem?.incident;
    // A server without versions of a problem knows only the first, short request.
    set(await submitRepair(version ? { kind, id, incident: version, action } : { kind, id }, store.getState().csrfToken));
    posting.current = false; setPressed(null);
  };
  return { result, pressed, asked, send };
}

/** The confirmation after "Оправи" must be impossible to miss (2027-01-02: a small grey
 * line made a working button look broken). A receipt is a banner with the task and a board link. */
export function Status({ result, children }: { result: Result; children?: string }) {
  const { receipt } = result;
  const text = children ?? repairMessage(result);
  if (!receipt) {
    return <p role="status" data-repair={result.state} className="min-w-0 wrap-anywhere font-semibold text-soft">{text}</p>;
  }
  const done = receipt.status === "done";
  return (
    <div role="status" data-repair={receipt.status}
      className={`flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border px-3 py-2 ${done ? "border-edge" : "border-ask bg-ask/10"}`}>
      <span aria-hidden="true" className="text-lg">{done ? "✅" : receipt.status === "blocked" ? "⛔" : "⏳"}</span>
      <span className="min-w-0 wrap-anywhere font-bold">{text}</span>
      <a href={receipt.url} rel="noreferrer" target="_blank" className="inline-flex min-h-11 items-center font-bold underline underline-offset-4">
        Отвори на борда ↗
      </a>
    </div>
  );
}

/** "Оправи" next to a problem. The server decides who gets the task and whether it needs an approval. `row`: one of many. */
export function Repair({ active = true, row = false, name, ...target }: ProblemRef & { active?: boolean; row?: boolean; name?: string }) {
  // A list may hold hundreds of rows. Only a row that was really on the screen asks the server.
  const { ref, seen } = useSeen<HTMLDivElement>(!row);
  const { result, pressed, asked, send } = useRepair(target, !seen, row);
  const receipt = result?.receipt;
  const can = result?.state === "available" || receipt?.status === "deferred";
  const buttons = can && result?.problem?.repairable !== false && (active || !!result?.problem);
  const say = receipt || result && asked && !can || !row && active && result && !can;
  return (
    <div ref={ref} className={row ? "flex min-h-11 min-w-px flex-wrap items-center gap-2" : buttons || say ? "flex min-w-0 flex-1 flex-wrap items-center gap-2" : "hidden"}>
      {say && <Status result={result} />}
      {buttons && <button type="button" disabled={!!pressed} aria-label={name && `Оправи: ${name}`} className={`btn btn-plain ${row ? "!min-h-11 !px-4 !text-base" : "flex-1"}`} onClick={() => void send("fix")}>
        <Wrench aria-hidden="true" className="size-5 shrink-0" /> {pressed === "fix" ? "Проверявам…" : "Оправи"}
      </button>}
    </div>
  );
}
