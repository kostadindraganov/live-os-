"use client";

import { BellRing, Ellipsis, FileText, GraduationCap, LayoutList, LogOut, Map as MapIcon, MessagesSquare, Stethoscope, Terminal, WifiOff } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { ageText, sourceProblem } from "@/lib/state";
import { ApprovalsBell } from "./approvals";
import { BuildingDefs } from "./building";
import { useLive, useLiveStore } from "./live-store";
import { SampleNotice } from "./sample-notice";

const NAV = [
  { href: "/", label: "Карта", Icon: MapIcon },
  { href: "/channels/alerts", label: "Аларми", Icon: BellRing },
  { href: "/channels/reports", label: "Доклади", Icon: FileText },
  { href: "/channels/learning", label: "Учене", Icon: GraduationCap },
  // A phone has room for four and a button. These wait behind it.
  { href: "/chat", label: "Чат", Icon: MessagesSquare, second: true },
  { href: "/channels/scripts", label: "Скриптове", Icon: Terminal, second: true },
  { href: "/channels/diagnostics", label: "Диагностика", Icon: Stethoscope, second: true },
  { href: "/systems", label: "Списък", Icon: LayoutList, second: true },
];

const TAB = "flex min-h-14 w-full flex-col items-center justify-center gap-0.5 text-base font-semibold text-soft hover:text-ink aria-[current=page]:font-extrabold aria-[current=page]:text-ink aria-[current=page]:shadow-[inset_0_-3px_0_var(--color-ink)] data-[current=true]:font-extrabold data-[current=true]:text-ink data-[current=true]:shadow-[inset_0_-3px_0_var(--color-ink)] lg:min-h-12 lg:flex-row lg:gap-2 lg:px-2";

/** On a phone only: the rest of the navigation. */
function More({ path }: { path: string }) {
  const [openOn, setOpenOn] = useState<string | null>(null);
  const open = openOn === path; // following a link closes it
  const box = useRef<HTMLLIElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpenOn(null); };
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation(); // only the menu closes, not a panel behind it
      setOpenOn(null);
      button.current?.focus();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape, true);
    };
  }, [open]);
  const second = NAV.filter((n) => n.second);
  return (
    <li ref={box} className="flex-1 md:hidden">
      <button ref={button} type="button" aria-expanded={open} data-current={second.some((n) => n.href === path)} onClick={() => setOpenOn(open ? null : path)} className={TAB}>
        <Ellipsis aria-hidden="true" className="size-5.5" /> Още
      </button>
      {open && (
        <ul className="absolute right-2 bottom-full mb-2 w-60 divide-y divide-edge rounded-xl border border-edge bg-white px-4 shadow-lg">
          {second.map(({ href, label, Icon }) => (
            <li key={href}>
              <Link href={href} aria-current={path === href ? "page" : undefined} onClick={() => setOpenOn(null)} className="flex min-h-14 items-center gap-4 text-lg font-semibold aria-[current=page]:font-extrabold">
                <Icon aria-hidden="true" className="size-5.5" /> {label}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

function Freshness() {
  const online = useLive((s) => s.online);
  const source = useLive((s) => s.status.source);
  const now = useLive((s) => s.now);
  if (!online) {
    return <span className="flex items-center gap-2 font-semibold"><WifiOff aria-hidden="true" className="size-5" /> Няма връзка с Live OS</span>;
  }
  if (source.state === "not_configured") return <span>Източникът не е свързан</span>;
  const problem = sourceProblem(source, now);
  if (problem) return <span>{problem}</span>;
  return <span>{source.generatedAt ? `Обновено ${ageText(source.generatedAt, now)}` : "Още няма данни"}</span>;
}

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
    <button type="button" onClick={logout} disabled={state === "busy"} className="-mr-2 flex min-h-12 items-center gap-2 rounded-lg px-2 font-semibold hover:bg-white">
      <LogOut aria-hidden="true" className="size-5" />
      <span aria-live="polite" className={state === "failed" ? "" : "lg:max-xl:sr-only"}>{state === "failed" ? "Не стана. Опитай пак" : "Изход"}</span>
    </button>
  );
}

export function Shell({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  const mode = useLive((s) => s.status.mode);
  return (
    <>
      <BuildingDefs />
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:z-30 focus:bg-white focus:p-3">Към съдържанието</a>
      <header>
      {mode === "mock" && !path.startsWith("/channels/") && <SampleNotice />}
        <div className="mx-auto flex max-w-[86rem] flex-wrap items-center gap-x-4 px-4 pt-2 sm:px-6">
        <span className="text-xl font-extrabold tracking-tight">Live OS</span>
        <nav
          aria-label="Основна навигация"
          className="fixed inset-x-0 bottom-0 z-20 border-t border-edge bg-white pb-[env(safe-area-inset-bottom)] lg:static lg:border-0 lg:bg-transparent lg:pb-0"
        >
          <ul className="relative mx-auto flex max-w-3xl justify-between lg:px-0">
            {NAV.map(({ href, label, Icon, second }) => (
              <li key={href} className={`flex-1 lg:flex-none ${second ? "max-md:hidden" : ""}`}>
                <Link
                  href={href}
                  aria-current={path === href ? "page" : undefined}
                  className={TAB}
                >
                  <Icon aria-hidden="true" className="size-5.5 lg:hidden" /> {label}
                </Link>
              </li>
            ))}
            <More path={path} />
          </ul>
        </nav>
        <div className="ml-auto flex items-center gap-2 text-soft sm:gap-4"><span className="hidden min-[88rem]:block"><Freshness /></span><ApprovalsBell /><Logout /></div>
        </div>
      </header>
      <main id="main" tabIndex={-1} className="mx-auto max-w-[86rem] px-4 pt-4 pb-32 outline-none sm:px-6 lg:pb-16">
        <p className="mb-4 text-soft min-[88rem]:hidden"><Freshness /></p>
        {children}
      </main>
    </>
  );
}
