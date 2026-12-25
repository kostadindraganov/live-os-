"use client";

import { BellRing, FileText, GraduationCap, LayoutList, LogOut, Map as MapIcon, WifiOff } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { ageText, sourceProblem } from "@/lib/state";
import { BuildingDefs } from "./building";
import { useLive, useLiveStore } from "./live-store";
import { SampleNotice } from "./sample-notice";

const NAV = [
  { href: "/", label: "Карта", Icon: MapIcon },
  { href: "/systems", label: "Списък", Icon: LayoutList },
  { href: "/channels/alerts", label: "Аларми", Icon: BellRing },
  { href: "/channels/reports", label: "Доклади", Icon: FileText },
  { href: "/channels/learning", label: "Учене", Icon: GraduationCap },
];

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
      <span aria-live="polite">{state === "failed" ? "Не стана. Опитай пак" : "Изход"}</span>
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
        <div className="mx-auto flex max-w-[86rem] flex-wrap items-center gap-x-4 px-5 pt-3 lg:gap-x-8 sm:px-8">
        <span className="text-xl font-extrabold tracking-tight">Live OS</span>
        <nav
          aria-label="Основна навигация"
          className="fixed inset-x-0 bottom-0 z-20 border-t border-edge bg-white pb-[env(safe-area-inset-bottom)] md:static md:border-0 md:bg-transparent md:pb-0"
        >
          <ul className="mx-auto flex max-w-xl justify-between px-2 md:gap-1 md:px-0">
            {NAV.map(({ href, label, Icon }) => (
              <li key={href} className="flex-1 md:flex-none">
                <Link
                  href={href}
                  aria-current={path === href ? "page" : undefined}
                  className="flex min-h-14 flex-col items-center justify-center gap-0.5 rounded-lg text-[0.85rem] font-semibold text-soft hover:text-ink aria-[current=page]:text-cobalt md:min-h-12 md:flex-row md:gap-2 md:px-2 md:text-base lg:px-3 lg:text-lg"
                >
                  <Icon aria-hidden="true" className="size-5.5 md:size-5" /> {label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
        <div className="ml-auto flex items-center gap-5 text-soft"><span className="hidden lg:block"><Freshness /></span><Logout /></div>
        </div>
      </header>
      <main id="main" tabIndex={-1} className="mx-auto max-w-[86rem] px-5 pt-4 pb-32 outline-none sm:px-8 md:pb-16">
        <p className="mb-3 text-soft lg:hidden"><Freshness /></p>
        {children}
      </main>
    </>
  );
}
