"use client";

import { createContext, useContext, useEffect, useMemo, useState } from "react";
import { type StoreApi, createStore, useStore } from "zustand";
import type { StatusView } from "@/lib/contract";
import { buildTree } from "@/lib/state";

export const POLL_MS = 30_000;
const TICK_MS = 5_000;

interface Live {
  status: StatusView;
  csrfToken: string;
  /** The snapshot whose traffic pulse has already been shown. */
  pulsed: string | null;
  /** Server time as seen by this browser. The device clock may be wrong. */
  now: number;
  /** false: this browser cannot reach Live OS. Data on screen keeps ageing. */
  online: boolean;
}

const Context = createContext<StoreApi<Live> | null>(null);

export function leaveToLogin() {
  const here = window.location.pathname + window.location.search;
  window.location.assign(here === "/" ? "/login" : `/login?next=${encodeURIComponent(here)}`);
}

/** Runs now-ish, every 30 s, and again when the tab comes back. Silent while hidden. */
export function usePolling(refresh: () => Promise<void>) {
  useEffect(() => {
    let last = Date.now();
    const run = () => {
      last = Date.now();
      void refresh();
    };
    const timer = setInterval(() => {
      if (!document.hidden) run();
    }, POLL_MS);
    const onVisible = () => {
      if (!document.hidden && Date.now() - last > POLL_MS / 2) run();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh]);
}

export function LiveProvider({ initial, csrfToken, children }: { initial: StatusView; csrfToken: string; children: React.ReactNode }) {
  const [store] = useState(() =>
    createStore<Live>(() => ({ status: initial, csrfToken, pulsed: null, now: Date.parse(initial.serverNow), online: true })),
  );

  const [refresh] = useState(() => async () => {
    try {
      const response = await fetch("/api/status", { cache: "no-store", signal: AbortSignal.timeout(15_000) });
      if (response.status === 401) return leaveToLogin();
      if (!response.ok) throw new Error(String(response.status));
      const status = (await response.json()) as StatusView;
      store.setState({ status, now: Date.parse(status.serverNow), online: true });
    } catch {
      store.setState({ online: false });
    }
  });
  usePolling(refresh);

  useEffect(() => {
    // performance.now() keeps counting correctly even if the device clock jumps.
    let base = { now: store.getState().now, at: performance.now(), status: store.getState().status };
    const timer = setInterval(() => {
      const { status, now } = store.getState();
      if (status !== base.status) base = { now, at: performance.now(), status };
      store.setState({ now: base.now + performance.now() - base.at });
    }, TICK_MS);
    return () => clearInterval(timer);
  }, [store]);

  return <Context.Provider value={store}>{children}</Context.Provider>;
}

export function useLive<T>(selector: (live: Live) => T): T {
  const store = useContext(Context);
  if (!store) throw new Error("useLive needs LiveProvider");
  return useStore(store, selector);
}

export function useLiveStore() {
  const store = useContext(Context);
  if (!store) throw new Error("useLiveStore needs LiveProvider");
  return store;
}

export function useTree() {
  const nodes = useLive((s) => s.status.nodes);
  return useMemo(() => buildTree(nodes), [nodes]);
}
