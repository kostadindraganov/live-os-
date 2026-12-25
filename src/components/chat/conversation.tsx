"use client";

import { ArrowUp, Plus, Square } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { leaveToLogin, useLive } from "../live-store";
import type { WorkersAgent } from "./workers-agent";

const COPY: Record<string, string> = {
  "400": "Провери дължината на текста и махни пароли, ключове или адреси с данни за вход.",
  "403": "Сесията се промени. Презареди страницата.",
  "409": "Разговорът вече не е достъпен. Започни нов разговор.",
  "429": "Има друга заявка или съобщенията са твърде чести. Опитай след малко.",
  "503": "Чатът не е свързан. Съобщението не е изпратено.",
  approval: "Тази задача изисква човешка намеса. Нищо не е одобрено от чата.",
  routing: "Не успях да потвърдя Workers. Съобщението не е изпратено.",
  stopped: "Спря да чакаш. Ако задачата е започнала, тя може да продължи в Archestra.",
  interrupted: "Няма завършен отговор. Провери в Archestra, преди да повториш заявката.",
};
const QUESTIONS = ["Какво изисква вниманието ми?", "За кои системи липсват свежи данни?"];
type Line = { id: string; who: "Ти" | "Archestra" | "Състояние"; text: string };
type Pending = { agent?: WorkersAgent };

export function Conversation() {
  const csrf = useLive((s) => s.csrfToken);
  const thread = useRef<string | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const note = useRef<HTMLParagraphElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const pending = useRef<Pending | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [draft, setDraft] = useState("");
  const [phase, setPhase] = useState<"idle" | "sending" | "receiving">("idle");
  const busy = phase !== "idle";

  useEffect(() => () => {
    pending.current?.agent?.abortRun();
    pending.current = null;
  }, []);

  // Keep the composer clear of the phone navigation. Let someone reading older replies stay there.
  useEffect(() => {
    if (!lines.length || !follow.current) return;
    const latest = log.current?.lastElementChild;
    if (latest && latest.getBoundingClientRect().height > innerHeight / 2) latest.scrollIntoView({ block: "start" });
    else note.current?.scrollIntoView({ block: "nearest" });
  }, [lines]);

  const append = (who: Line["who"], text: string) => {
    follow.current = who === "Ти" || (box.current?.getBoundingClientRect().top ?? 0) < innerHeight;
    const id = crypto.randomUUID();
    setLines((list) => [...list.slice(-79), { id, who, text }]);
  };
  const stop = () => {
    pending.current?.agent?.abortRun();
    pending.current = null;
    setPhase("idle");
    append("Състояние", COPY.stopped!);
  };
  const send = async () => {
    const text = draft.trim();
    if (!text || pending.current) return;
    const job: Pending = {};
    pending.current = job;
    setPhase("sending");
    setDraft("");
    append("Ти", text);
    try {
      // No SDK, conversation, configuration or chat requests are loaded by the map.
      const { WorkersAgent } = await import("./workers-agent");
      if (pending.current !== job) return;
      const id = thread.current ?? crypto.randomUUID();
      job.agent = new WorkersAgent(id, csrf, thread.current !== null);
      const answer = await job.agent.ask(text, () => { if (pending.current === job) setPhase("receiving"); });
      if (pending.current !== job) return;
      thread.current = id;
      append("Archestra", answer);
    } catch {
      if (pending.current !== job) return;
      const reason = job.agent?.failure ?? "interrupted";
      if (reason === "401") return leaveToLogin();
      append("Състояние", COPY[reason] ?? COPY.interrupted!);
    } finally {
      if (pending.current === job) {
        pending.current = null;
        setPhase("idle");
      }
    }
  };

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-semibold text-soft">Archestra · Workers</p>
        {lines.length > 0 && (
          <button type="button" disabled={busy} className="inline-flex min-h-12 items-center gap-2 rounded-full px-4 font-bold hover:bg-white disabled:opacity-60"
            onClick={() => { thread.current = null; setLines([]); setDraft(""); box.current?.focus(); }}>
            <Plus aria-hidden="true" className="size-5" /> Нов разговор
          </button>
        )}
      </div>
      {lines.length === 0 && (
        <div className="my-8 sm:my-12">
          <h2 className="text-3xl font-bold tracking-tight">Какво да проверим?</h2>
          <div className="mt-4 flex flex-wrap gap-2">
            {QUESTIONS.map((q) => (
              <button key={q} type="button" className="min-h-12 rounded-2xl border border-edge bg-white px-4 py-2 text-left font-semibold hover:border-ink"
                onClick={() => { setDraft(q); box.current?.focus(); }}>{q}</button>
            ))}
          </div>
        </div>
      )}
      <div ref={log} role="log" aria-label="Съобщения" className="space-y-4">
        {lines.map(({ id, who, text }) => (
          <article key={id} className={who === "Ти" ? "ml-auto w-fit max-w-[90%] rounded-2xl bg-white px-4 py-4" : "py-2"}>
            <h2 className="font-bold text-soft">{who}</h2>
            <p className="mt-1 text-lg leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">{text}</p>
          </article>
        ))}
      </div>
      <p role="status" className="mt-4 font-semibold text-soft">{busy && (phase === "receiving" ? "Получавам отговора…" : "Чакам отговор…")}</p>
      <form className="mt-4 rounded-2xl border border-edge bg-white p-4 focus-within:border-ink" onSubmit={(event) => { event.preventDefault(); void send(); }}>
        <label className="sr-only" htmlFor="chat-input">Съобщение</label>
        <textarea ref={box} id="chat-input" rows={2} maxLength={4000} value={draft} aria-describedby="chat-note"
          placeholder="Напиши съобщение…" className="block min-h-14 w-full resize-none [field-sizing:content] text-lg placeholder:text-soft focus-visible:outline-none"
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            void send();
          }} />
        <div className="mt-2 flex items-center justify-between gap-4">
          <span className="font-mono text-base text-soft">{draft.length} / 4000</span>
          {busy ? (
            <button key="stop" type="button" onClick={stop} className="inline-flex min-h-12 items-center gap-2 rounded-full border border-ink px-4 font-bold">
              <Square aria-hidden="true" className="size-4 shrink-0" /> Спри изчакването
            </button>
          ) : (
            <button key="send" type="submit" disabled={!draft.trim()} className="inline-flex min-h-12 items-center gap-2 rounded-full bg-ink px-4 font-bold text-white disabled:bg-soft">
              Изпрати <ArrowUp aria-hidden="true" className="size-5" />
            </button>
          )}
        </div>
      </form>
      <p ref={note} id="chat-note" className="mt-4 scroll-mb-[calc(5rem+env(safe-area-inset-bottom))] text-soft lg:scroll-mb-4">Не изпращай пароли или ключове. Live OS не пази история след презареждане.</p>
    </>
  );
}
