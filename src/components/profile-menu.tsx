"use client";

import { LogOut, RefreshCw, UserRound } from "lucide-react";
import { usePathname } from "next/navigation";
import { useRef, useState } from "react";
import type { StatusView } from "@/lib/contract";
import { ageText } from "@/lib/state";
import { REFRESH_EVENT, leaveToLogin, useLive, useLiveStore } from "./live-store";
import { OPTIONS, setPref, usePref } from "./prefs";
import { useDismiss } from "./use-dismiss";

function Logout() {
  const store = useLiveStore();
  const [state, setState] = useState<"idle" | "busy" | "failed">("idle");
  const send = () =>
    fetch("/api/auth/logout", { method: "POST", headers: { "x-liveos-csrf": store.getState().csrfToken } });

  const logout = async () => {
    setState("busy");
    try {
      let response = await send();
      if (response.status === 403) {
        // Another tab signed in again, so this tab holds the token of an ended session. Take the new one, try once more.
        const session = await fetch("/api/auth/session", { cache: "no-store" });
        if (session.ok) {
          store.setState({ csrfToken: ((await session.json()) as { csrfToken: string }).csrfToken });
          response = await send();
        } else {
          response = session;
        }
      }
      // 401: already signed out, which is what was asked for.
      if (response.ok || response.status === 401) return window.location.replace("/login");
      setState("failed");
    } catch {
      setState("failed");
    }
  };
  return (
    <button type="button" onClick={logout} disabled={state === "busy"} className="flex min-h-14 w-full items-center gap-4 px-4 text-lg font-semibold hover:bg-ground">
      <LogOut aria-hidden="true" className="size-5.5" />
      <span aria-live="polite">{state === "failed" ? "Не стана. Опитай пак" : "Изход"}</span>
    </button>
  );
}

function Choice<K extends keyof typeof OPTIONS>({ name, title, labels }: { name: K; title: string; labels: readonly string[] }) {
  const value = usePref(name);
  return (
    <fieldset className="px-4 py-4">
      <legend className="float-left mb-2 w-full text-lg font-semibold">{title}</legend>
      <div className="clear-both grid grid-cols-2 rounded-lg bg-ground p-1">
        {OPTIONS[name].map((option, i) => (
          <label key={option} className="flex min-h-12 cursor-pointer items-center justify-center rounded-md text-lg font-semibold text-soft has-checked:bg-white has-checked:text-ink has-checked:shadow-sm has-focus-visible:outline-3 has-focus-visible:outline-ink">
            <input type="radio" name={`pref-${name}`} className="sr-only" checked={value === option} onChange={() => setPref(name, option as never)} />
            {labels[i]}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function Refresh() {
  const store = useLiveStore();
  const source = useLive((s) => s.status.source);
  const now = useLive((s) => s.now);
  const [state, setState] = useState<"idle" | "busy" | "failed">("idle");
  const refresh = async () => {
    setState("busy");
    try {
      const response = await fetch("/api/status?fresh", { cache: "no-store", signal: AbortSignal.timeout(15_000) });
      if (response.status === 401) return leaveToLogin();
      if (!response.ok) throw new Error("refused");
      const status = (await response.json()) as StatusView;
      store.setState({ status, now: Date.parse(status.serverNow), online: true });
      window.dispatchEvent(new Event(REFRESH_EVENT)); // the messages and the rest of the screen
      setState("idle");
    } catch {
      setState("failed");
    }
  };
  // The age of the data, not of the button: a silent source stays old however often it is asked.
  const age = source.generatedAt && ageText(source.generatedAt, now);
  const text = source.state === "not_configured" ? "Източникът не е свързан" : !age ? "Още няма данни"
    : age.startsWith("преди") ? `Данните са от${age}` : "Данните са съвсем нови";
  return (
    <button type="button" onClick={refresh} disabled={state === "busy"} className="flex min-h-16 w-full items-center gap-4 px-4 py-2 text-left hover:bg-ground">
      <RefreshCw aria-hidden="true" className={`size-5.5 shrink-0 ${state === "busy" ? "motion-safe:animate-spin" : ""}`} />
      <span>
        <span className="block text-lg font-semibold">Обнови сега</span>
        <span role="status" className="block text-soft tabular-nums">{state === "busy" ? "Питам източника…" : state === "failed" ? "Не стана. Няма връзка с Live OS" : text}</span>
      </span>
    </button>
  );
}

/** Opens on a press only, never on hover. */
export function ProfileMenu() {
  const path = usePathname();
  const [openOn, setOpenOn] = useState<string | null>(null);
  const open = openOn === path;
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useDismiss(open, box, (byKey) => {
    setOpenOn(null);
    if (byKey) button.current?.focus();
  });
  return (
    <div ref={box} className="relative -mr-2">
      <button ref={button} type="button" aria-expanded={open} aria-controls="profile-menu" onClick={() => setOpenOn(open ? null : path)}
        className="grid size-12 place-items-center rounded-full text-ink hover:bg-white aria-expanded:bg-white">
        <span className="grid size-10 place-items-center rounded-full border border-edge bg-white"><UserRound aria-hidden="true" className="size-5.5" /></span>
        <span className="sr-only">Профил</span>
      </button>
      {open && (
        <div id="profile-menu" role="group" aria-label="Профил и настройки"
          className="absolute top-full right-0 z-30 mt-2 w-80 max-w-[calc(100vw-2rem)] divide-y divide-edge overflow-hidden rounded-xl border border-edge bg-white text-ink shadow-lg">
          <Choice name="map" title="Картата се отваря в" labels={["2D", "3D"]} />
          <Choice name="poll" title="Обновява се на всеки" labels={["30 сек", "1 мин"]} />
          <Refresh />
          <Logout />
        </div>
      )}
    </div>
  );
}
