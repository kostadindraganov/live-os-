"use client";

import { Ellipsis, LayoutList, Map as MapIcon, WifiOff } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { ageText, sourceProblem } from "@/lib/state";
import { ApprovalsBell } from "./approvals";
import { CHANNEL } from "./channel-level";
import { ChatDock } from "./chat/chat-dock";
import { useLive } from "./live-store";
import { ProblemChip } from "./problem-chip";
import { ProfileMenu } from "./profile-menu";
import { SampleNotice } from "./sample-notice";
import { useDismiss } from "./use-dismiss";

const NAV = [
  { href: "/", label: "Карта", Icon: MapIcon, color: undefined },
  { href: "/channels/alerts", label: "Аларми", ...CHANNEL.alerts },
  { href: "/channels/reports", label: "Доклади", ...CHANNEL.reports },
  { href: "/channels/learning", label: "Учене", ...CHANNEL.learning },
  // A phone has room for four and a button. These wait behind it.
  { href: "/channels/scripts", label: "Скриптове", ...CHANNEL.scripts, second: true },
  { href: "/channels/diagnostics", label: "Диагностика", ...CHANNEL.diagnostics, second: true },
  { href: "/systems", label: "Списък", Icon: LayoutList, color: undefined, second: true },
];

const TAB = "nav-tab";

type TabNavigation = (href: string) => NonNullable<React.ComponentProps<typeof Link>["onNavigate"]>;

/** On a phone only: the rest of the navigation. */
function More({ path, navigate }: { path: string; navigate: TabNavigation }) {
  const [openOn, setOpenOn] = useState<string | null>(null);
  const open = openOn === path; // following a link closes it
  const box = useRef<HTMLLIElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useDismiss(open, box, (byKey) => {
    setOpenOn(null);
    if (byKey) button.current?.focus();
  });
  const second = NAV.filter((n) => n.second);
  const current = second.find((n) => n.href === path);
  return (
    <li ref={box} className="flex-1 md:hidden">
      <button ref={button} type="button" aria-expanded={open} aria-describedby={current ? "more-current-page" : undefined} data-current={Boolean(current)} onClick={() => setOpenOn(open ? null : path)} className={TAB}>
        <Ellipsis aria-hidden="true" className="size-5.5" /> Още
      </button>
      {current && <span id="more-current-page" hidden>Текущ раздел: {current.label}</span>}
      {open && (
        <ul className="more-menu">
          {second.map(({ href, label, Icon, color }) => (
            <li key={href}>
              <Link href={href} aria-current={path === href ? "page" : undefined} onClick={() => setOpenOn(null)} onNavigate={navigate(href)} className="more-link">
                <Icon aria-hidden="true" className="size-5.5" style={{ color }} /> {label}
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

export function Shell({ children, logo }: { children: React.ReactNode; logo: React.ReactNode }) {
  const path = usePathname();
  const router = useRouter();
  const [switching, startSwitch] = useTransition();
  const mode = useLive((s) => s.status.mode);
  // A slow App Router response can leave the previous screen mounted. Hide it while a tab switch is pending.
  const navigate: TabNavigation = (href) => (event) => {
    if (href === path && !switching) return;
    event.preventDefault();
    startSwitch(() => router.push(href));
  };
  return (
    <>
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:z-30 focus:bg-white focus:p-3">Към съдържанието</a>
      <header className="relative z-20">
      {mode === "mock" && !path.startsWith("/channels/") && <SampleNotice />}
        <div className="mx-auto flex max-w-[86rem] flex-wrap items-center gap-x-4 px-4 pt-2 sm:px-6">
        <Link href="/" onNavigate={navigate("/")} className="-ml-1 grid size-12 shrink-0 place-items-center rounded-lg hover:bg-white">{logo}<span className="sr-only">Live OS, към картата</span></Link>
        <nav
          aria-label="Основна навигация"
          className="shell-nav"
        >
          <ul className="relative mx-auto flex max-w-3xl justify-between lg:px-0">
            {NAV.map(({ href, label, Icon, color, second }) => (
              <li key={href} className={`flex-1 lg:flex-none ${second ? "max-md:hidden" : ""}`}>
                <Link
                  href={href}
                  aria-current={path === href ? "page" : undefined}
                  onNavigate={navigate(href)}
                  className={TAB}
                >
                  <Icon aria-hidden="true" className="size-5.5 lg:hidden" style={{ color }} /> {label}
                </Link>
              </li>
            ))}
            <More path={path} navigate={navigate} />
          </ul>
        </nav>
        <div className="ml-auto flex items-center gap-1 text-soft sm:gap-3"><span className="hidden min-[88rem]:block"><Freshness /></span><ProblemChip /><ApprovalsBell /><ProfileMenu /></div>
        </div>
      </header>
      <main id="main" tabIndex={-1} className="mx-auto max-w-[86rem] px-4 pt-4 pb-44 outline-none sm:px-6 lg:pb-28">
        <p className="over-map mb-4 w-fit text-soft min-[88rem]:hidden"><Freshness /></p>
        {switching && <p role="status" className="sheet max-w-3xl p-6 text-lg text-soft">Зареждам раздела…</p>}
        <div hidden={switching}>{children}</div>
      </main>
      <ChatDock />
    </>
  );
}
