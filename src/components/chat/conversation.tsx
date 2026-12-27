"use client";

import { ArrowUp, MapPin, MessagesSquare, Plus, Square, X } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { leaveToLogin, useLiveStore } from "../live-store";
import type { ProblemRef, Receipt } from "@/lib/repair";
import { Tile } from "../tile";
import { repairMessage, submitRepair } from "../repair";
import { ProblemChoices } from "./problem-choices";
import { Answer } from "./answer";
import { type Topic, useChatStore } from "./chat-store";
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
/** Each completed explanation owns the server version it received, not the topic currently over the input. */
type Explanation = { topic: Topic; target: ProblemRef; repairable: boolean };
type Line = {
  id: string; who: "Ти" | "Archestra" | "Състояние"; text: string;
  again?: Topic; explanation?: Explanation; receipt?: Receipt;
};
/** `text` is what was submitted. The box may change while the answer is on its way. */
type Pending = { text: string; explain?: true; agent?: WorkersAgent; replaces?: boolean };

export function Conversation({ ready, onClose }: { ready: boolean; onClose: () => void }) {
  const store = useLiveStore();
  const chat = useChatStore();
  const thread = useRef<string | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const view = useRef<HTMLDivElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const pending = useRef<Pending | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [draft, setDraft] = useState("");
  const [topic, setTopic] = useState<Topic | null>(null);
  // Only for the typed shortcut “оправи го”. Buttons never consult this ref.
  const activeTarget = useRef<ProblemRef | null>(null);
  const [phase, setPhase] = useState<"idle" | "sending" | "receiving">("idle");
  const busy = phase !== "idle";
  useEffect(() => () => {
    pending.current?.agent?.abortRun();
    pending.current = null;
  }, []);

  // On a phone the on-screen keyboard may only resize the visual viewport, not 100dvh.
  useEffect(() => {
    const viewport = window.visualViewport;
    const dialog = view.current?.closest("dialog");
    if (!viewport || !dialog) return;
    const fit = () => {
      const keyboard = viewport.scale === 1 && viewport.height < window.innerHeight - 80;
      dialog.style.setProperty("--visible-height", keyboard ? `${viewport.height}px` : "");
      dialog.style.setProperty("--visible-top", keyboard ? `${viewport.offsetTop}px` : "");
    };
    fit();
    viewport.addEventListener("resize", fit);
    viewport.addEventListener("scroll", fit);
    return () => {
      viewport.removeEventListener("resize", fit);
      viewport.removeEventListener("scroll", fit);
    };
  }, []);

  // A new answer starts at its first line. Someone reading older replies stays there.
  useEffect(() => {
    const [area, latest] = [view.current, log.current?.lastElementChild];
    if (!area || !latest || !follow.current) return;
    const top = area.scrollTop + latest.getBoundingClientRect().top - area.getBoundingClientRect().top - 16;
    area.scrollTop = Math.min(top, area.scrollHeight);
  }, [lines]);

  const append = (who: Line["who"], text: string, extra: Pick<Line, "again" | "explanation" | "receipt"> = {}) => {
    const area = view.current;
    follow.current = who === "Ти" || !!extra.explanation || !!extra.again || !area || area.scrollHeight - area.scrollTop - area.clientHeight < 96;
    const id = crypto.randomUUID();
    setLines((list) => [...list.slice(-79), { id, who, text, ...extra }]);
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
    append("Състояние", COPY.stopped!, { again: job.explain && topic ? topic : undefined });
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
      const connect = () => new WorkersAgent(id, store.getState().csrfToken, thread.current !== null,
        (csrfToken) => store.setState({ csrfToken }), !about ? undefined
          : about.kind === "node" ? { nodeId: about.id, explain } : { problem: { kind: about.kind, id: about.id }, explain });
      const receiving = () => { if (pending.current === job) setPhase("receiving"); };
      const ask = async (tries: number): ReturnType<WorkersAgent["ask"]> => {
        job.agent = connect();
        try { return await job.agent.ask(text, receiving); } catch (error) {
          // The server takes one question at a time and may still be letting go of the talk this one replaced.
          // 429 comes before anything is sent, so asking again is safe.
          if (!job.replaces || job.agent.failure !== "429" || !tries || pending.current !== job) throw error;
          await new Promise((r) => setTimeout(r, 500));
          if (pending.current !== job) throw error;
          return ask(tries - 1);
        }
      };
      const { answer, problem } = await ask(6);
      if (pending.current !== job) return;
      thread.current = id;
      commit(job);
      const explanation = explain && about && problem && problem.kind === about.kind && problem.id === about.id
        ? { topic: about, target: { kind: problem.kind, id: problem.id, incident: problem.incident }, repairable: problem.repairable }
        : undefined;
      if (explain) activeTarget.current = explanation?.target ?? null;
      append("Archestra", answer, { explanation });
      if (!chat.getState().open) chat.setState({ unread: true });
    } catch {
      if (pending.current !== job) return;
      const reason = job.agent?.failure ?? "client";
      if (reason === "401") return leaveToLogin();
      if (!UNSENT.has(reason)) commit(job);
      append("Състояние", reason === "404" && about && about.kind !== "node" ? "Проблемът вече го няма в данните. Нищо не е изпратено." : COPY[reason] ?? COPY.interrupted!,
        { again: explain && about ? about : undefined });
    } finally {
      if (pending.current === job) {
        pending.current = null;
        setPhase("idle");
      }
    }
  };
  /** Counts the talks, so that a late reply of the board cannot land in the next one. */
  const talk = useRef(0);
  const ordering = useRef(false);
  /** "Оправи го", typed: the same as the button. */
  const order = async (text: string) => {
    const open = new URL(window.location.href).searchParams.get("node");
    const target: ProblemRef | null = activeTarget.current ?? (!topic && open ? { kind: "node", id: open } : null);
    setDraft(""); append("Ти", text);
    if (!target) return append("Състояние", "Отвори червения възел, за да знам кой проблем имаш предвид.");
    const mine = talk.current;
    ordering.current = true;
    const r = await submitRepair({ ...target, ...(target.incident && { action: "fix" as const }) }, store.getState().csrfToken);
    ordering.current = false;
    if (talk.current !== mine) return;
    // Mirror a typed order on the matching card without adding a second set of actions.
    if (r.receipt && activeTarget.current === target) setLines(list => list.map(line => line.explanation?.target === target
      ? { ...line, receipt: r.receipt } : line));
    append("Състояние", repairMessage(r), { receipt: r.receipt });
  };
  const send = () => {
    const text = draft.trim();
    if (!text || pending.current || ordering.current) return;
    if (/^оправи го[.!]?$/iu.test(text)) void order(text);
    else void run({ text }, topic);
  };
  /** Isolate upstream context and discard late answers. The local log survives until an explicit reset. */
  const resetContext = () => {
    talk.current++;
    pending.current?.agent?.abortRun();
    pending.current = null;
    thread.current = null;
    follow.current = true;
    activeTarget.current = null;
    setPhase("idle"); setTopic(null);
  };
  /** "Обясни" was pressed. Every press is a new talk about that problem alone, even for the same one. */
  const begin = () => {
    const { asked } = chat.getState();
    if (!ready || !asked) return;
    chat.setState({ asked: null });
    const replaces = pending.current !== null;
    resetContext();
    const subject = { ...asked }; // A retry gets its own topic even for the same incident.
    setTopic(subject);
    void run({ text: `Обясни ми проблема: ${subject.label}`, explain: true, replaces }, subject);
  };
  const onAsked = useEffectEvent(begin);
  useEffect(() => {
    // The code of this panel comes with the first opening, so the first question may already be waiting.
    queueMicrotask(onAsked);
    if (chat.getState().open && !window.matchMedia("(max-width: 39.99rem)").matches) box.current?.focus();
    return chat.subscribe(() => onAsked());
  }, [chat]);

  const HEAD = "grid size-12 place-items-center rounded-full hover:bg-ground disabled:opacity-60";
  return (
    <>
      <div className="flex shrink-0 items-center gap-1 border-b border-edge bg-white py-2 pr-2 pl-4 pt-[max(0.5rem,env(safe-area-inset-top))]">
        <Tile Icon={MessagesSquare} color="#a53fb8" />
        <div className="ml-2 min-w-0 flex-1">
          <h2 id="chat-title" tabIndex={-1} className="text-xl leading-tight font-bold outline-none">Чат</h2>
          <p className="text-soft">{ready ? "Действия под отговора" : "Не е свързан"}</p>
        </div>
        {lines.length > 0 && (
          <button type="button" disabled={busy} className={HEAD} title="Нов разговор"
            onClick={() => { resetContext(); setLines([]); box.current?.focus(); }}>
            <Plus aria-hidden="true" className="size-6" /><span className="sr-only">Нов разговор</span>
          </button>
        )}
        <button type="button" onClick={onClose} className={HEAD} title="Затвори">
          <X aria-hidden="true" className="size-6" /><span className="sr-only">Затвори чата</span>
        </button>
      </div>
      <div ref={view} tabIndex={0} role="region" aria-label="Разговор" className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-6 [container-type:size]">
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
        {/* Leave space after the newest explanation for delayed board feedback. Never pad older messages. */}
        <div ref={log} role="log" aria-label="Съобщения" className="space-y-4">
          {lines.map(({ id, who, text, again, explanation, receipt }) => (
            <div key={id} className={explanation ? "last:min-h-[calc(100cqh-3rem)]" : undefined}>
              <article className={who === "Ти" ? "ml-auto w-fit max-w-[88%] rounded-2xl rounded-br-md bg-ask px-4 py-2 text-white"
                : who === "Archestra" ? "rounded-2xl rounded-bl-md bg-white px-4 py-4 shadow-sheet" : "border-l-2 border-soft pl-4"}>
                <h3 className={who === "Ти" ? "sr-only" : "font-bold text-soft wrap-anywhere"}>{who}{explanation && ` · ${explanation.topic.label}`}</h3>
                <div className="text-lg leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">
                  {who === "Archestra" ? <Answer text={text} /> : receipt
                    ? <a href={receipt.url} rel="noreferrer" target="_blank" className="inline-flex min-h-11 items-center underline">{text}</a> : text}
                </div>
                {explanation && <ProblemChoices key={receipt?.id} target={explanation.target} repairable={explanation.repairable}
                  label={explanation.topic.label} historical={explanation.topic !== topic} receipt={receipt} again={() => chat.setState({ asked: explanation.topic })} />}
                {again && id === lines.at(-1)?.id && !busy && <button type="button" onClick={() => chat.setState({ asked: again })} className="btn btn-plain mt-2">Опитай пак</button>}
              </article>
            </div>
          ))}
        </div>
        <p role="status" className="mt-4 font-semibold text-soft empty:hidden">
          {busy && (phase === "receiving" ? "Получавам отговора…" : "Чакам отговор…")}
        </p>
      </div>
      {ready && (
        <form className="shrink-0 border-t border-edge bg-white px-4 pt-2 pb-[max(1rem,env(safe-area-inset-bottom))]" onSubmit={(event) => { event.preventDefault(); send(); }}>
          {topic && (
            <div data-topic={topic.id}>
              <p className="flex items-center gap-2 font-semibold">
                <MapPin aria-hidden="true" className="size-5 shrink-0" /><span className="min-w-0 flex-1 truncate">За {topic.label}</span>
                <button type="button" disabled={busy} onClick={() => { setTopic(null); activeTarget.current = null; }} className={`-mr-3 ${HEAD}`} title="Питай за друго">
                  <X aria-hidden="true" className="size-5" /><span className="sr-only">Махни темата {topic.label}</span>
                </button>
              </p>
            </div>
          )}
          <label className="sr-only" htmlFor="chat-input">Съобщение</label>
          <div className="flex items-end gap-2">
            <textarea ref={box} id="chat-input" rows={1} maxLength={4000} readOnly={busy} value={draft}
              placeholder="Напиши съобщение…" className="block max-h-[min(10rem,22cqh)] min-h-12 min-w-0 flex-1 resize-none rounded-2xl border border-edge px-4 py-2.5 text-lg [field-sizing:content] placeholder:text-soft focus-visible:border-ink focus-visible:outline-none"
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
                event.preventDefault();
                send();
              }} />
            {busy && (
              <button key="stop" type="button" onClick={stop} title="Спри изчакването" className="grid size-12 shrink-0 place-items-center rounded-full border-2 border-ink">
                <Square aria-hidden="true" className="size-4 fill-ink" /><span className="sr-only">Спри изчакването</span>
              </button>
            )}
            <button type="submit" disabled={busy || !draft.trim()} title="Изпрати" className="grid size-12 shrink-0 place-items-center rounded-full bg-ask text-white disabled:bg-edge disabled:text-soft">
              <ArrowUp aria-hidden="true" className="size-6" /><span className="sr-only">Изпрати</span>
            </button>
          </div>
          {draft.length > 3500 && <p className="num mt-2 text-soft">{draft.length} / 4000</p>}
        </form>
      )}
    </>
  );
}
