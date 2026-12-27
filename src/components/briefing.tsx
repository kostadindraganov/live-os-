"use client";

import { ChevronRight, History } from "lucide-react";
import { useEffect, useState } from "react";
import { STALE_AFTER_MS } from "@/lib/state";
import type { Briefing } from "@/lib/briefing";
import { useLive, useLiveStore, usePolling } from "./live-store";

export function useBriefing(initial: Briefing | null) {
  const [report, setReport] = useState(initial);
  const [offline, setOffline] = useState(false);
  const store = useLiveStore();
  const receive = (next: Briefing | null) => {
    setOffline(!next);
    if (next) setReport((old) => old && old.at > next.at ? old : next);
  };
  usePolling<Briefing>(initial ? "/api/briefing" : null, receive);
  useEffect(() => {
    if (!initial) return;
    const controller = new AbortController();
    const enter = () => {
      if (document.hidden) return;
      const { csrfToken, now } = store.getState();
      if (initial.opened && now - initial.opened < 30 * 60_000) return;
      // A foreground visit, unlike a Next link prefetch or a background poll, may advance the server's window.
      void fetch("/api/briefing", { method: "POST", headers: { "x-liveos-csrf": csrfToken }, signal: controller.signal })
        .then(async (r) => r.ok ? await r.json() as Briefing : null)
        .then((value) => { if (!controller.signal.aborted) receive(value); })
        .catch(() => { if (!controller.signal.aborted) setOffline(true); });
    };
    enter();
    document.addEventListener("visibilitychange", enter);
    return () => { controller.abort(); document.removeEventListener("visibilitychange", enter); };
  }, [initial, store]);
  const old = useLive((s) => !!report && s.now - report.at > STALE_AFTER_MS);
  return { report, offline: offline || old };
}

export function BriefButton({ report, offline, open, covered, onOpen }: {
  report: Briefing; offline: boolean; open: boolean; covered: boolean; onOpen: () => void;
}) {
  const lead = offline ? "Не се чете" : report.lead;
  return (
    <button type="button" id="brief-open" aria-expanded={open} onClick={onOpen}
      className={`relative z-10 mt-2 flex min-h-12 w-full min-w-0 items-center gap-2 rounded-xl border border-edge bg-white px-3 text-left hover:border-ink sm:gap-3 sm:px-4 ${covered ? "max-lg:hidden" : ""}`}>
      <History aria-hidden="true" className="hidden size-5 shrink-0 text-soft sm:block" />
      <span className="shrink-0 font-bold">Докато ме нямаше</span>
      <span className="min-w-0 flex-1 truncate text-right font-medium text-soft tabular-nums">{lead}</span>
      <ChevronRight aria-hidden="true" className="size-5 shrink-0 text-soft" />
    </button>
  );
}
