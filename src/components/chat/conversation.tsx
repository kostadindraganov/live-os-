"use client";

import { ArrowUp, MapPin, MessagesSquare, Plus, Square, X } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { leaveToLogin, useLiveStore } from "../live-store";
import { Tile } from "../tile";
import { Repair, repairMessage, submitRepair } from "../repair";
import { Answer } from "./answer";
import { type Topic, useChat, useChatStore } from "./chat-store";
import type { WorkersAgent } from "./workers-agent";

const COPY: Record<string, string> = {
  "400": "Съобщението не е изпратено. Провери текста и дължината му.",
  looks_like_key: "Част от текста прилича на ключ. Ако е име на агент, опиши го с други думи. Съобщението не е изпратено.",
  "403": "Сесията се промени. Съобщението не е изпратено. Опитай отново.",
  "404": "Тази част вече не е на картата. Съобщението не е изпратено.",
  "424": "Данните за фабриката не се прочетоха. Съобщението не е изпратено. Опитай отново.",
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
const UNSENT = new Set(["400", "403", "404", "409", "424", "415", "429", "503", "client", "looks_like_key", "routing", "not_sent"]);
const QUESTIONS = ["Какво не работи в момента?", "Кое е най-важно да се оправи първо?"];
type Line = { id: string; who: "Ти" | "Archestra" | "Състояние"; text: string };
/** `text` is what was submitted. The box may change while the answer is on its way. */
type Pending = { text: string; explain?: true; agent?: WorkersAgent };

export function Conversation({ ready, onClose }: { ready: boolean; onClose: () => void }) {
  const store = useLiveStore();
  const chat = useChatStore();
  const waiting = useChat((s) => s.asked);
  const thread = useRef<string | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const view = useRef<HTMLDivElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const pending = useRef<Pending | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [draft, setDraft] = useState("");
  const [topic, setTopic] = useState<Topic | null>(null);
  const [phase, setPhase] = useState<"idle" | "sending" | "receiving">("idle");
  const busy = phase !== "idle";
  const prepared = useChat((s) => s.prepared);
  const fillPrepared = useEffectEvent(() => {
    if (!prepared || busy || draft) return;
    setTopic(null); setDraft(prepared);
    chat.setState({ prepared: undefined });
    box.current?.focus();
  });
  useEffect(() => {
    if (!prepared || busy) return;
    const frame = requestAnimationFrame(() => fillPrepared());
    return () => cancelAnimationFrame(frame);
  }, [prepared, busy]);

  useEffect(() => () => {
    pending.current?.agent?.abortRun();
    pending.current = null;
  }, []);

  // A new answer starts at its first line. Someone reading older replies stays there.
  useEffect(() => {
    const [area, latest] = [view.current, log.current?.lastElementChild];
    if (!area || !latest || !follow.current) return;
    const top = area.scrollTop + latest.getBoundingClientRect().top - area.getBoundingClientRect().top - 16;
    area.scrollTop = Math.min(top, area.scrollHeight);
  }, [lines]);

  const append = (who: Line["who"], text: string) => {
    const area = view.current;
    follow.current = who === "Ти" || !area || area.scrollHeight - area.scrollTop - area.clientHeight < 96;
    const id = crypto.randomUUID();
    setLines((list) => [...list.slice(-79), { id, who, text }]);
  };
  // Keep the original draft in the field until the turn may have reached Archestra.
  // A refusal must never be recorded as a sent message, even for a new conversation.
  const commit = (job: Pending) => {
    append("Ти", job.text);
    if (!job.explain) setDraft("");
  };
  const stop = () => {
    const job = pending.current;
    if (!job) return;
    job.agent?.abortRun();
    commit(job);
    pending.current = null;
    setPhase("idle");
    append("Състояние", COPY.stopped!);
    next();
  };
  const run = async (job: Pending, about: Topic | null) => {
    const { text, explain } = job;
    pending.current = job;
    setPhase("sending");
    try {
      // No SDK, conversation, configuration or chat requests are loaded by the map.
      const { WorkersAgent } = await import("./workers-agent");
      if (pending.current !== job) return;
      const id = thread.current ?? crypto.randomUUID();
      job.agent = new WorkersAgent(id, store.getState().csrfToken, thread.current !== null,
        (csrfToken) => store.setState({ csrfToken }), about ? { nodeId: about.id, explain } : undefined);
      const answer = await job.agent.ask(text, () => { if (pending.current === job) setPhase("receiving"); });
      if (pending.current !== job) return;
      thread.current = id;
      commit(job);
      append("Archestra", answer);
      if (!chat.getState().open) chat.setState({ unread: true });
    } catch {
      if (pending.current !== job) return;
      const reason = job.agent?.failure ?? "client";
      if (reason === "401") return leaveToLogin();
      if (!UNSENT.has(reason)) commit(job);
      else if (explain) setDraft((d) => d || text); // so that he can send it again
      append("Състояние", COPY[reason] ?? COPY.interrupted!);
    } finally {
      if (pending.current === job) {
        pending.current = null;
        setPhase("idle");
        next();
      }
    }
  };
  const [ordered, setOrdered] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const order = async (text: string) => {
    const id = topic?.id ?? new URL(window.location.href).searchParams.get("node");
    setDraft(""); append("Ти", text);
    if (!id) return append("Състояние", "Отвори червения възел, за да знам кой проблем имаш предвид.");
    setCreating(true);
    const r = await submitRepair({ kind: "node", id }, store.getState().csrfToken);
    setCreating(false); setOrdered(r.receipt ? id : null); append("Състояние", repairMessage(r));
  };
  const send = () => {
    const text = draft.trim();
    if (creating || pending.current) return;
    if (/^оправи го[.!]?$/iu.test(text)) { void order(text); return; }
    if (text && !pending.current) void run({ text }, topic);
  };
  /** "Обясни" was pressed. It begins a new talk with the agent, and what was said before stays on the screen. */
  const next = () => {
    const { asked } = chat.getState();
    if (!ready || !asked || pending.current) return;
    chat.setState({ asked: null });
    setTopic(asked);
    thread.current = null;
    void run({ text: `Обясни ми проблема: ${asked.label}`, explain: true }, asked);
  };
  const onAsked = useEffectEvent(next);
  useEffect(() => {
    // The code of this panel comes with the first opening, so the first question may already be waiting.
    onAsked();
    if (chat.getState().open && !window.matchMedia("(max-width: 39.99rem)").matches) box.current?.focus();
    return chat.subscribe(() => onAsked());
  }, [chat]);

  const HEAD = "grid size-12 place-items-center rounded-full hover:bg-ground disabled:opacity-60";
  return (
    <>
      <div className="flex items-center gap-1 border-b border-edge bg-white py-2 pr-2 pl-4 pt-[max(0.5rem,env(safe-area-inset-top))]">
        <Tile Icon={MessagesSquare} color="#a53fb8" />
        <div className="ml-2 min-w-0 flex-1">
          <h2 id="chat-title" tabIndex={-1} className="text-xl leading-tight font-bold outline-none">Чат</h2>
          <p className="text-soft">{ready ? "Само обяснява, нищо не променя" : "Не е свързан"}</p>
        </div>
        {lines.length > 0 && (
          <button type="button" disabled={busy} className={HEAD} title="Нов разговор"
            onClick={() => { thread.current = null; setLines([]); setTopic(null); box.current?.focus(); }}>
            <Plus aria-hidden="true" className="size-6" /><span className="sr-only">Нов разговор</span>
          </button>
        )}
        <button type="button" onClick={onClose} className={HEAD} title="Затвори">
          <X aria-hidden="true" className="size-6" /><span className="sr-only">Затвори чата</span>
        </button>
      </div>
      <div ref={view} tabIndex={0} role="region" aria-label="Разговор" className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-6">
        {!ready && (
          <section role="status">
            <h3 className="text-2xl font-bold">Чатът не е свързан</h3>
            <p className="mt-2 text-lg text-soft">Връзката с агента в Archestra още не е настроена на сървъра. Дотогава съобщения не се изпращат.</p>
          </section>
        )}
        {ready && lines.length === 0 && !busy && (
          <>
            <h3 className="text-2xl font-bold">С какво да помогна?</h3>
            <div className="mt-4 flex flex-col items-start gap-2">
              {QUESTIONS.map((q) => (
                <button key={q} type="button" className="btn btn-plain !justify-start text-left"
                  onClick={() => { setDraft(q); box.current?.focus(); }}>{q}</button>
              ))}
            </div>
            <p className="mt-6 text-soft">Не пиши пароли и ключове. Разговорът се изтрива, когато презаредиш страницата.</p>
          </>
        )}
        <div ref={log} role="log" aria-label="Съобщения" className="space-y-4">
          {lines.map(({ id, who, text }) => (
            <article key={id} className={who === "Ти" ? "ml-auto w-fit max-w-[88%] rounded-2xl rounded-br-md bg-ask px-4 py-2 text-white"
              : who === "Archestra" ? "rounded-2xl rounded-bl-md bg-white px-4 py-4 shadow-sheet" : "border-l-2 border-soft pl-4"}>
              <h3 className={who === "Ти" ? "sr-only" : "font-bold text-soft"}>{who}</h3>
              <div className="text-lg leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">
                {who === "Archestra" ? <Answer text={text} /> : text}
              </div>
            </article>
          ))}
        </div>
        <p role="status" className="mt-4 font-semibold text-soft empty:hidden">
          {busy && (phase === "receiving" ? "Получавам отговора…" : "Чакам отговор…")}
          {busy && waiting && ` После ще обясня: ${waiting.label}.`}
        </p>
      </div>
      {ready && (
        <form className="border-t border-edge bg-white px-4 pt-2 pb-[max(1rem,env(safe-area-inset-bottom))]" onSubmit={(event) => { event.preventDefault(); send(); }}>
          {prepared && !busy && draft && (
            <button type="button" className="min-h-12 text-left font-semibold underline" onClick={() => {
              setTopic(null); setDraft(prepared); chat.setState({ prepared: undefined }); box.current?.focus();
            }}>Замени черновата с въпроса за задачата</button>
          )}
          {topic && (
            <div data-topic={topic.id}>
              <p className="flex items-center gap-2 font-semibold">
                <MapPin aria-hidden="true" className="size-5 shrink-0" /><span className="min-w-0 flex-1 truncate">За {topic.label}</span>
                <button type="button" disabled={busy} onClick={() => setTopic(null)} className={`-mr-3 ${HEAD}`} title="Питай за друго">
                  <X aria-hidden="true" className="size-5" /><span className="sr-only">Махни темата {topic.label}</span>
                </button>
              </p>
              <Repair key={`${topic.id}-${ordered}`} kind="node" id={topic.id} />
            </div>
          )}
          {!topic && ordered && <Repair key={ordered} kind="node" id={ordered} />}
          <label className="sr-only" htmlFor="chat-input">Съобщение</label>
          <div className="flex items-end gap-2">
            <textarea ref={box} id="chat-input" rows={1} maxLength={4000} readOnly={busy} value={draft}
              placeholder="Напиши съобщение…" className="block max-h-40 min-h-12 min-w-0 flex-1 resize-none rounded-2xl border border-edge px-4 py-2.5 text-lg [field-sizing:content] placeholder:text-soft focus-visible:border-ink focus-visible:outline-none"
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
                event.preventDefault();
                send();
              }} />
            {busy ? (
              <button key="stop" type="button" onClick={stop} title="Спри изчакването" className="grid size-12 shrink-0 place-items-center rounded-full border-2 border-ink">
                <Square aria-hidden="true" className="size-4 fill-ink" /><span className="sr-only">Спри изчакването</span>
              </button>
            ) : (
              <button key="send" type="submit" disabled={!draft.trim()} title="Изпрати" className="grid size-12 shrink-0 place-items-center rounded-full bg-ask text-white disabled:bg-edge disabled:text-soft">
                <ArrowUp aria-hidden="true" className="size-6" /><span className="sr-only">Изпрати</span>
              </button>
            )}
          </div>
          {draft.length > 3500 && <p className="num mt-2 text-soft">{draft.length} / 4000</p>}
        </form>
      )}
    </>
  );
}
