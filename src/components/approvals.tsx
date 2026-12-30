"use client";

import { Check, ShieldCheck, X } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import {
  type ApprovalView, type ApprovalsView, BARRIER_TEXT, type Decision, STATUS_TEXT, accessText, isWaiting, leftText,
} from "@/lib/approvals";
import { ageText, sourceProblem } from "@/lib/state";
import { leaveToLogin, useLive, useLiveStore, usePolling } from "./live-store";
import { Num } from "./num";

interface Desk {
  view: ApprovalsView;
  offline: boolean;
  /** What came of the last answer. It outlives the card, which may be gone by then. */
  notice: string | null;
  decide: (item: ApprovalView, decision: Decision) => Promise<void>;
}
const Context = createContext<Desk | null>(null);
export function useDesk(): Desk {
  const desk = useContext(Context);
  if (!desk) throw new Error("useDesk needs ApprovalsProvider");
  return desk;
}

/** Our own server says these before it writes, so they are certain. Any other failure is not. */
const PROBLEM: Record<string, string> = {
  already_decided: "Тази заявка вече има решение. Нищо не е записано втори път.",
  expired: "Заявката изтече. Нищо не е разрешено.",
  changed: "Заявката се е променила. Нищо не е записано. Прочети я пак.",
  not_allowed: "Това не може да се разреши оттук. Нищо не е записано.",
  not_found: "Заявката вече я няма. Нищо не е записано.",
  source_unavailable: "Източникът на заявките не отговаря или данните са стари. Решението не е записано. Опитай след малко.",
  forbidden: "Сесията се промени. Нищо не е записано. Презареди страницата.",
  bad_request: "Не стана. Нищо не е записано.",
  too_large: "Не стана. Нищо не е записано.",
};

export function ApprovalsProvider({ initial, children }: { initial: ApprovalsView; children: React.ReactNode }) {
  const live = useLiveStore();
  const [view, setView] = useState(initial);
  const [offline, setOffline] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 10_000);
    return () => clearTimeout(timer);
  }, [notice]);
  // A slow answer from before a decision must not bring the card back.
  const show = (next: ApprovalsView) => setView((now) => (next.serverNow >= now.serverNow ? next : now));

  usePolling<ApprovalsView>("/api/approvals", (next) => {
    if (next) show(next);
    setOffline(next === null);
  });

  // A signal carries no decision or data. Re-read from the owner-only endpoint, never trust another tab.
  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    const channel = new BroadcastChannel("liveos-approval-updates");
    channel.onmessage = () => {
      void fetch("/api/approvals", { cache: "no-store" }).then(async (response) => {
        if (response.ok) show(await response.json() as ApprovalsView);
      }).catch(() => setOffline(true));
    };
    return () => channel.close();
  }, []);

  /** The answer to our question was lost, so ask what is written now. It never claims more than it saw. */
  const check = async (id: string): Promise<string> => {
    try {
      const response = await fetch("/api/approvals", { cache: "no-store", signal: AbortSignal.timeout(15_000) });
      if (response.ok) {
        const next = (await response.json()) as ApprovalsView;
        show(next);
        const status = next.items.find((i) => i.id === id)?.status;
        if (status === "approved" || status === "denied") return `Нямаше отговор, затова проверихме. Записано е: ${STATUS_TEXT[status].toLowerCase()}.`;
        if (status) return "Не знаем дали решението е записано. При проверката заявката още беше без решение. Провери пак, преди да отговориш.";
      }
    } catch { /* said below */ }
    return "Не знаем дали решението е записано. И проверката не успя. Презареди страницата и виж.";
  };

  /** Resolves to what went wrong, or null when the answer was written. */
  const write = async (item: ApprovalView, decision: Decision): Promise<string | null> => {
    const send = () => fetch(`/api/approvals/${encodeURIComponent(item.id)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-liveos-csrf": live.getState().csrfToken },
      body: JSON.stringify({ decision, digest: item.digest }),
      signal: AbortSignal.timeout(20_000),
    });
    try {
      let response = await send();
      if (response.status === 403) {
        // Another tab signed in again. Take the new token and try once more.
        const session = await fetch("/api/auth/session", { cache: "no-store" });
        if (session.ok) {
          live.setState({ csrfToken: ((await session.json()) as { csrfToken: string }).csrfToken });
          response = await send();
        } else if (session.status === 401) {
          response = session;
        } else {
          return PROBLEM.forbidden!;
        }
      }
      if (response.status === 401) {
        leaveToLogin();
        return "Входът е изтекъл. Нищо не е записано.";
      }
      if (response.ok) {
        show((await response.json()) as ApprovalsView);
        return null;
      }
      const { error } = (await response.json().catch(() => ({}))) as { error?: string };
      const certain = error && Object.hasOwn(PROBLEM, error) ? PROBLEM[error]! : null;
      const now = await check(item.id);
      return certain ?? now;
    } catch {
      return check(item.id);
    }
  };

  const decide = async (item: ApprovalView, decision: Decision) => {
    setNotice(null);
    const problem = await write(item, decision);
    if (typeof BroadcastChannel !== "undefined") {
      const signal = new BroadcastChannel("liveos-approval-updates");
      signal.postMessage("refresh"); signal.close();
    }
    setNotice(problem ?? `${decision === "approve" ? "Разрешено" : "Отказано"}: ${item.agent}, ${item.tool}.`);
  };

  return <Context.Provider value={{ view, offline, notice, decide }}>{children}</Context.Provider>;
}

/** One request, all of it on the screen, and the answer to exactly this one. */
export function Request({ item, titleId, armed = true, onLater }: { item: ApprovalView; titleId: string; armed?: boolean; onLater?: () => void }) {
  const { decide } = useDesk();
  const now = useLive((s) => s.now);
  const [busy, setBusy] = useState(false);
  const answer = async (decision: Decision) => {
    setBusy(true);
    await decide(item, decision);
    setBusy(false);
  };
  const facts = [
    ["Задача", `${item.task.title} (${item.task.id})`], ["Достъп", accessText(item.access)], ["Важи", `само за тази задача, ${leftText(item.expiresAt, now)}`],
  ] as const;
  return (
    <article aria-labelledby={titleId} data-request={item.id}>
      <h2 id={titleId} tabIndex={-1} className="text-2xl leading-tight font-bold break-words outline-none">
        {item.agent} иска инструмент <span className="num inline-block max-w-full break-words">{item.tool}</span>
      </h2>
      <p className="mt-4 text-lg break-words whitespace-pre-line">{item.reason}</p>
      <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-lg">
        {facts.map(([name, value]) => (
          <div key={name} className="contents">
            <dt className="text-soft">{name}</dt>
            <dd className="font-semibold break-words"><Num>{value}</Num></dd>
          </div>
        ))}
      </dl>
      {item.barrier && <p className="mt-4 text-lg font-semibold">{BARRIER_TEXT[item.barrier]} Оттук може само да се откаже.</p>}
      <div className="mt-6 flex flex-wrap gap-2 sm:gap-4">
        {!item.barrier && (
          <button type="button" disabled={busy || !armed} onClick={() => answer("approve")} className="btn btn-allow max-sm:flex-1"><Check aria-hidden="true" className="size-5.5" strokeWidth={2.6} /> Разреши</button>
        )}
        <button type="button" disabled={busy || !armed} onClick={() => answer("deny")} className="btn btn-deny max-sm:flex-1"><X aria-hidden="true" className="size-5.5" strokeWidth={2.6} /> Откажи</button>
        {onLater && <button type="button" onClick={onLater} className="btn btn-plain max-sm:w-full">По-късно</button>}
      </div>
      <p role="status" className="mt-4 text-lg font-semibold empty:hidden">{busy && "Записвам…"}</p>
    </article>
  );
}

/** Why the list may not be the whole truth, with the age of the last good data. null: it is fresh and readable. */
export function useDoubt(): string | null {
  const { view: { source }, offline } = useDesk();
  const now = useLive((s) => s.now);
  if (source.state === "not_configured") return null;
  if (offline) return `Няма връзка с Live OS.${source.generatedAt ? ` Последни данни ${ageText(source.generatedAt, now)}.` : ""}`;
  return sourceProblem(source, now) ?? (source.rejected > 0 ? `Заявки, които не се четат: ${source.rejected}. Виж ги в Аларми.` : null);
}

/** How many requests cannot be read, when nothing else is in doubt. 0: either none, or the whole answer is unknown. */
export function useUnreadable(): number {
  const { view: { source }, offline } = useDesk();
  const now = useLive((s) => s.now);
  if (offline || source.state !== "ok" || sourceProblem(source, now)) return 0;
  return source.rejected;
}

const LATER = "liveos-later";
const ARM_MS = 700;

/** Opens by itself for a new request. "По-късно" and Esc decide nothing: the request keeps waiting until it runs out. */
function Popup({ item, onLater }: { item: ApprovalView; onLater: () => void }) {
  const { notice } = useDesk();
  const doubt = useDoubt();
  const dialog = useRef<HTMLDialogElement>(null);
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    element.querySelector("h2")?.focus();
    // It may open under a finger that is already on its way down.
    const timer = setTimeout(() => setArmed(true), ARM_MS);
    return () => {
      clearTimeout(timer);
      element.close();
    };
  }, []);
  return (
    <dialog
      ref={dialog} aria-labelledby="popup-title"
      onCancel={(e) => { e.preventDefault(); onLater(); }}
      className="fixed inset-x-4 top-auto bottom-0 m-0 max-h-dvh w-full max-w-none overflow-y-auto rounded-t-2xl bg-white p-6 pb-[calc(1.5rem+env(safe-area-inset-bottom))] text-ink backdrop:bg-ink/40 sm:inset-0 sm:m-auto sm:w-[34rem] sm:rounded-2xl"
    >
      {notice && <p className="mb-6 border-b border-edge pb-4 text-lg font-semibold break-words">{notice}</p>}
      <Request item={item} titleId="popup-title" armed={armed} onLater={onLater} />
      {doubt && <p className="mt-4 text-soft"><Num>{doubt}</Num></p>}
    </dialog>
  );
}

/** The way to the requests, with their count, and the card for the next one. */
export function ApprovalsBell() {
  const { view, notice } = useDesk();
  const doubt = useDoubt();
  const unreadable = useUnreadable();
  const now = useLive((s) => s.now);
  const path = usePathname();
  const [later, setLater] = useState<string[] | null>(null);
  // Read after the first paint: the server does not know what this tab has put aside.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLater(JSON.parse(sessionStorage.getItem(LATER) ?? "[]") as string[]);
  }, []);
  const waiting = view.items.filter((i) => isWaiting(i, now));
  const next = later && path !== "/approvals" && path !== "/channels/alerts" && !path.startsWith("/inbox/") ? waiting.find((i) => !later.includes(i.id)) : undefined;
  const postpone = (id: string) => {
    const list = [...(later ?? []), id].slice(-200);
    sessionStorage.setItem(LATER, JSON.stringify(list));
    setLater(list);
  };
  return (
    <>
      <Link href="/approvals" aria-current={path === "/approvals" ? "page" : undefined} className="flex min-h-12 min-w-12 items-center justify-center gap-2 rounded-lg px-2 font-semibold hover:bg-white aria-[current=page]:font-extrabold aria-[current=page]:text-ink">
        <ShieldCheck aria-hidden="true" className="size-5" />
        <span className="max-sm:sr-only lg:max-xl:sr-only">Одобрения</span>
        {waiting.length > 0 && <span className="num grid size-7 place-items-center rounded-full bg-ink text-base font-bold text-white" data-waiting={waiting.length}>{waiting.length}<span className="sr-only"> чакат</span></span>}
        {/* A fresh, readable answer with unreadable requests has a count, exactly as the page says. */}
        {waiting.length === 0 && unreadable > 0 && <span className="num grid size-7 place-items-center rounded-full bg-blocked-wash text-base font-bold text-blocked-deep" data-unreadable={unreadable} title={doubt ?? undefined}>{unreadable}<span className="sr-only"> не се четат. Виж ги в Аларми</span></span>}
        {/* No number would read as "nothing waits". */}
        {doubt && waiting.length === 0 && unreadable === 0 && <span className="grid size-7 place-items-center rounded-full bg-white text-base font-bold text-ink" data-unknown title={doubt}>?<span className="sr-only"> Неизвестно дали нещо чака</span></span>}
      </Link>
      <p role="status" className="fixed inset-x-4 bottom-[calc(9.25rem+env(safe-area-inset-bottom))] z-30 mx-auto max-w-xl rounded-lg bg-ink px-6 py-4 text-lg font-semibold break-words text-white empty:hidden lg:bottom-8">{notice}</p>
      {next && <Popup key={next.id} item={next} onLater={() => postpone(next.id)} />}
    </>
  );
}
