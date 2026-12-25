"use client";

import { AlarmClock, BellRing } from "lucide-react";
import { useState } from "react";
import type { NodeView, StatusView } from "@/lib/contract";
import { MAX_SNOOZE_MS, morning, morningOf } from "@/lib/snooze";
import { stateOf } from "@/lib/state";
import { leaveToLogin, useLive, useLiveStore } from "./live-store";

const clock = new Intl.DateTimeFormat("bg-BG", { timeZone: "Europe/Sofia", weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });
const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Sofia" });
const PLAIN = "btn btn-plain !px-4 !text-base";

/** Quiet until a day he picks. There is no "for ever": the end is always there, and the alarm comes back by itself. */
export function Remind({ node }: { node: NodeView }) {
  const store = useLiveStore();
  const now = useLive((s) => s.now);
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<"idle" | "busy" | "changed" | "failed">("idle");
  const [picked, setPicked] = useState("");
  const quiet = stateOf(node, now) === "snoozed";
  if (!node.problemSince || (!quiet && stateOf(node, now) !== "blocked")) return null;

  const send = async (until: number | null) => {
    setState("busy");
    try {
      const response = await fetch("/api/snoozes", {
        method: "POST", headers: { "Content-Type": "application/json", "x-liveos-csrf": store.getState().csrfToken },
        body: JSON.stringify({ nodeId: node.id, since: node.problemSince, until }), signal: AbortSignal.timeout(15_000),
      });
      if (response.status === 401) return leaveToLogin();
      if (!response.ok) return setState(response.status === 409 ? "changed" : "failed");
      const status = (await response.json()) as StatusView;
      store.setState({ status, now: Date.parse(status.serverNow), online: true });
      setOpen(false);
      setState("idle");
    } catch {
      setState("failed");
    }
  };
  const busy = state === "busy";
  const problem = state === "changed" ? "Проблемът вече е друг или датата не става. Нищо не е записано." : state === "failed" ? "Не знаем дали е записано. Обнови и провери." : null;

  return (
    <div className="mt-4" data-remind={quiet ? "quiet" : open ? "open" : "closed"}>
      {quiet ? (
        <>
          <p className="text-lg">Заглушено до <strong>{clock.format(node.snoozedUntil)}</strong>. Проблемът още стои. Ако остане, алармата се връща сама.</p>
          <button type="button" disabled={busy} onClick={() => void send(null)} className={`${PLAIN} mt-3`}><BellRing aria-hidden="true" className="size-5" /> Върни я сега</button>
        </>
      ) : !open ? (
        <button type="button" onClick={() => setOpen(true)} className="btn btn-plain w-full"><AlarmClock aria-hidden="true" className="size-5.5" /> Знам, напомни ми</button>
      ) : (
        <fieldset disabled={busy}>
          <legend className="text-lg font-bold">Кога да напомня?</legend>
          <div className="mt-2 flex flex-wrap gap-2">
            {([["Утре", 1], ["След 3 дни", 3], ["След седмица", 7]] as const).map(([label, days]) => (
              <button key={days} type="button" onClick={() => void send(morning(now, days))} className={PLAIN}>{label}</button>
            ))}
            <label className={`${PLAIN} cursor-pointer`}>Друга дата
              <input type="date" min={day.format(now + 86_400_000)} max={day.format(now + MAX_SNOOZE_MS - 86_400_000)} className="min-h-8 rounded-md bg-hollow px-1"
                value={picked} onChange={(e) => setPicked(e.target.value)} />
            </label>
            {picked && <button type="button" onClick={() => void send(morningOf(picked))} className="btn btn-allow !px-4 !text-base">Запиши</button>}
            <button type="button" onClick={() => setOpen(false)} className={PLAIN}>Отказ</button>
          </div>
          <p className="mt-2 text-soft">В 9 сутринта. Дотогава не свети в червено тук. Съобщенията в чатовете не спират.</p>
        </fieldset>
      )}
      <p role="status" className="mt-2 font-semibold empty:hidden">{busy ? "Записвам…" : problem}</p>
    </div>
  );
}
