"use client";

import { Wrench } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { Problem, ProblemRef, Receipt, RepairAction } from "@/lib/repair";
import { Status, repairMessage, useRepair } from "../repair";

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
export function ProblemChoices({ target, repairable, label, historical, receipt: initial, again }: {
  target: ProblemRef; repairable: boolean; label: string; historical: boolean; receipt?: Receipt; again: () => void;
}) {
  // Keeping old explanations must not turn every historical card into another background poller.
  const group = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => setVisible(!!entry?.isIntersecting));
    observer.observe(group.current!);
    return () => observer.disconnect();
  }, []);
  const { result, pressed, asked, send } = useRepair(target, !visible, false, initial);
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
    <div ref={group} role="group" aria-label={`Действия за ${label}`} data-choices={`${target.kind}:${target.id}`}
      className="mt-3 grid min-w-0 grid-cols-2 gap-2 border-t border-edge pt-3">
      {historical && <p className="col-span-2 font-semibold text-soft wrap-anywhere">Действия за {label}</p>}
      {fix && button("fix", "Оправи", "Проверявам…", "btn-ask col-span-2")}
      {fix && !receipt && button("later", "Остави за по-късно", "Записвам…", "btn-plain")}
      {fix && !receipt && button("task", "Направи таск", "Записвам…", "btn-plain")}
      {(message || result && (receipt || unsure)) && <div className="col-span-2"><Status result={result ?? { state: "unconfirmed" }}>{message}</Status></div>}
      {changed && !receipt && <button type="button" onClick={again} className="btn btn-plain col-span-2 !min-h-12 !text-base">Обясни пак</button>}
    </div>
  );
}
