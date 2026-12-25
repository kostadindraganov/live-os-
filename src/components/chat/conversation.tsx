"use client";

import { ArrowUp, Plus, Square } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { leaveToLogin, useLiveStore } from "../live-store";
import { Answer } from "./answer";
import type { WorkersAgent } from "./workers-agent";

const COPY: Record<string, string> = {
  "400": "Съобщението не е изпратено. Провери текста и дължината му.",
  looks_like_key: "Част от текста прилича на ключ. Ако е име на агент, опиши го с други думи. Съобщението не е изпратено.",
  "403": "Сесията се промени. Съобщението не е изпратено. Опитай отново.",
  "409": "Разговорът вече не е достъпен. Избери „Нов разговор“. Написаното ще остане в полето.",
  "415": "Форматът не е приет. Съобщението не е изпратено.",
  "429": "Има друга заявка или съобщенията са твърде чести. Опитай след малко.",
  "503": "Чатът не е свързан. Съобщението не е изпратено.",
  approval: "Задачата чака човешка намеса в Archestra. Нищо не е одобрено от чата.",
  not_sent: "Връзката с Archestra не беше потвърдена. Съобщението не е изпратено.",
  client: "Чатът не се зареди. Съобщението не е изпратено. Опитай отново.",
  routing: "Не успях да потвърдя Workers. Съобщението не е изпратено.",
  stopped: "Спря да чакаш. Ако задачата е започнала, тя може да продължи в Archestra.",
  interrupted: "Няма завършен отговор. Провери в Archestra, преди да повториш заявката.",
};
const UNSENT = new Set(["400", "403", "409", "415", "429", "503", "client", "looks_like_key", "routing", "not_sent"]);
const QUESTIONS = ["Как да опиша проблем ясно?", "Как да подредя задачите си по важност?"];
type Line = { id: string; who: "Ти" | "Archestra" | "Състояние"; text: string };
/** `text` is what was submitted. The box may change while the answer is on its way. */
type Pending = { text: string; agent?: WorkersAgent };

export function Conversation() {
  const store = useLiveStore();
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
  // Keep the original draft in the field until the turn may have reached Archestra.
  // A refusal must never be recorded as a sent message, even for a new conversation.
  const commitDraft = (submitted: string) => {
    append("Ти", submitted);
    setDraft("");
  };
  const stop = () => {
    const job = pending.current;
    if (!job) return;
    job.agent?.abortRun();
    commitDraft(job.text);
    pending.current = null;
    setPhase("idle");
    append("Състояние", COPY.stopped!);
  };
  const send = async () => {
    const text = draft.trim();
    if (!text || pending.current) return;
    const job: Pending = { text };
    pending.current = job;
    setPhase("sending");
    try {
      // No SDK, conversation, configuration or chat requests are loaded by the map.
      const { WorkersAgent } = await import("./workers-agent");
      if (pending.current !== job) return;
      const id = thread.current ?? crypto.randomUUID();
      job.agent = new WorkersAgent(id, store.getState().csrfToken, thread.current !== null,
        (csrfToken) => store.setState({ csrfToken }));
      const answer = await job.agent.ask(text, () => { if (pending.current === job) setPhase("receiving"); });
      if (pending.current !== job) return;
      thread.current = id;
      commitDraft(text);
      append("Archestra", answer);
    } catch {
      if (pending.current !== job) return;
      const reason = job.agent?.failure ?? "client";
      if (reason === "401") return leaveToLogin();
      if (!UNSENT.has(reason)) commitDraft(text);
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
            onClick={() => { thread.current = null; setLines([]); box.current?.focus(); }}>
            <Plus aria-hidden="true" className="size-5" /> Нов разговор
          </button>
        )}
      </div>
      {lines.length === 0 && (
        <div className="my-8 sm:my-12">
          <h2 className="text-3xl font-bold tracking-tight">С какво да започнем?</h2>
          <div className="mt-4 flex flex-wrap gap-2">
            {QUESTIONS.map((q) => (
              <button key={q} type="button" disabled={busy} className="min-h-12 rounded-2xl border border-edge bg-white px-4 py-2 text-left font-semibold hover:border-ink disabled:opacity-60"
                onClick={() => { setDraft(q); box.current?.focus(); }}>{q}</button>
            ))}
          </div>
        </div>
      )}
      <div ref={log} role="log" aria-label="Съобщения" className="space-y-4">
        {lines.map(({ id, who, text }) => (
          <article key={id} className={who === "Ти" ? "ml-auto w-fit max-w-[90%] rounded-2xl bg-white px-4 py-4" : "py-2"}>
            <h2 className="font-bold text-soft">{who}</h2>
            <div className="mt-1 text-lg leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">
              {who === "Archestra" ? <Answer text={text} /> : text}
            </div>
          </article>
        ))}
      </div>
      <p role="status" className="mt-4 font-semibold text-soft">{busy && (phase === "receiving" ? "Получавам отговора…" : "Чакам отговор…")}</p>
      <form className="mt-4 rounded-2xl border border-edge bg-white p-4 focus-within:border-ink" onSubmit={(event) => { event.preventDefault(); void send(); }}>
        <label className="sr-only" htmlFor="chat-input">Съобщение</label>
        <textarea ref={box} id="chat-input" rows={2} maxLength={4000} readOnly={busy} value={draft} aria-describedby="chat-note"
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
      <p ref={note} id="chat-note" className="mt-4 scroll-mb-[calc(5rem+env(safe-area-inset-bottom))] text-soft lg:scroll-mb-4">Не изпращай пароли или ключове. При излизане от чата или презареждане разговорът се изчиства. Започната задача може да продължи в Archestra.</p>
    </>
  );
}
