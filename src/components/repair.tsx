"use client";
import { Wrench } from "lucide-react";
import { useRef, useState } from "react";
import { REPAIR_LABEL, type Problem, type ProblemRef, type RepairAction, type RepairRequest, type Result } from "@/lib/repair";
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
export const repairMessage = (r: Result) => r.receipt ? `${REPAIR_LABEL[r.receipt.status]} · ${r.receipt.id}`
  : r.state === "not_connected" ? "Live OS още няма достъп до борда."
  : r.state === "changed" ? "Проблемът вече не е потвърден. Обнови картата."
  : "Няма потвърждение от борда. Проверявам статуса.";

const MOVING = new Set(["created", "working", "awaiting_approval"]);

function useRepair({ kind, id, incident }: ProblemRef, wait: boolean, row: boolean) {
  const store = useLiveStore();
  const [result, set] = useState<Result>();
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

function Status({ result, children }: { result: Result; children?: string }) {
  const { receipt } = result;
  const text = children ?? repairMessage(result);
  return (
    <p role="status" data-repair={receipt?.status ?? result.state} className="min-w-0 wrap-anywhere text-soft">
      {receipt ? <a href={receipt.url} rel="noreferrer" target="_blank" className="inline-flex min-h-11 items-center font-bold underline underline-offset-4">{text}</a> : text}
    </p>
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

/** Why there is nothing to press, in plain words. Silence would look like a broken page. */
function whyNot(p: Problem | undefined): string {
  if (!p) return "Проверявам дали може да се оправи…";
  if (p.status === "success") return "Това е минало успешно. Няма какво да се оправя.";
  if (p.status !== "unknown") return "Няма свежо потвърждение, че проблемът още стои. Затова не може да се пусне за оправяне.";
  // These two reasons are our own words from the server. The text of an event is not.
  return `${p.kind === "sight" || p.kind === "node" ? p.error : "Не е ясно дали това е проблем."} Докато не се потвърди, няма какво да се оправя.`;
}

/**
 * What he can do after an explanation. The buttons are there at once and stay there when the board does not answer:
 * a press goes the real way and says what came of it. They go away only when there is a task already, or nothing to act on.
 */
export function ProblemChoices({ target, repairable, again }: { target: ProblemRef; repairable: boolean; again: () => void }) {
  const { result, pressed, asked, send } = useRepair(target, false, false);
  const receipt = result?.receipt;
  // An answer without a problem: it was solved or became another one, also when there is no board to ask.
  const changed = result?.state === "changed" || !!result && !result.problem && !receipt && result.state !== "unconfirmed";
  const known = repairable && result?.problem?.repairable !== false;
  // After a press without an answer only the status is read. The task may already be there.
  const unsure = result?.state === "unconfirmed" && asked;
  const fix = receipt ? receipt.status === "deferred" : known && !changed && !unsure;
  const message = receipt?.status === "deferred" ? `${asked === "task" ? "Задача на борда" : repairMessage(result!)}${asked === "task" ? ` · ${receipt.id}` : ""} · агент не е пуснат`
    : receipt ? undefined
    : changed ? "Проблемът вече го няма или се е променил след това обяснение."
    : !known ? whyNot(result?.problem)
    : result?.state === "not_connected" ? asked ? "Нищо не е записано: Live OS още няма достъп до борда." : "Live OS още няма достъп до борда. Засега нищо няма да се запише."
    : result?.state === "unconfirmed" && !asked ? "Бордът не отговаря в момента." : undefined;
  const button = (action: RepairAction, text: string, doing: string, look: string) => (
    <button type="button" disabled={!!pressed} className={`btn ${look} !min-h-12 !px-3 !text-base`} onClick={() => void send(action)}>
      {action === "fix" && <Wrench aria-hidden="true" className="size-5 shrink-0" />}{pressed === action ? doing : text}
    </button>
  );
  return (
    <div data-choices={`${target.kind}:${target.id}`} className="grid grid-cols-2 gap-2 pb-2">
      {(message || result && (receipt || unsure)) && <div className="col-span-2"><Status result={result ?? { state: "unconfirmed" }}>{message}</Status></div>}
      {fix && button("fix", "Оправи", "Проверявам…", "btn-ask col-span-2")}
      {fix && !receipt && button("later", "Остави за по-късно", "Записвам…", "btn-plain")}
      {fix && !receipt && button("task", "Направи таск", "Записвам…", "btn-plain")}
      {changed && !receipt && <button type="button" onClick={again} className="btn btn-plain col-span-2 !min-h-12 !text-base">Обясни пак</button>}
    </div>
  );
}
