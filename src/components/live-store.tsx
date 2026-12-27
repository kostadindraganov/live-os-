"use client";

import { createContext, useContext, useEffect, useEffectEvent, useMemo, useState } from "react";
import { type StoreApi, createStore, useStore } from "zustand";
import type { StatusView } from "@/lib/contract";
import { buildTree } from "@/lib/state";
import { usePref } from "./prefs";

/** Sent to the page when he asks for fresh data. Every list on the screen then asks again. */
export const REFRESH_EVENT = "liveos:refresh";
export const MAP_CHANNEL = "liveos-map-visibility";
const TICK_MS = 5_000;

interface Live {
  status: StatusView;
  csrfToken: string;
  /** The last snapshot whose traffic pulse has started, and the map still playing it. It never starts twice. */
  pulse: { generation: string | null; map: symbol | null };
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

/**
 * Asks every 30 s or as he chose, and again when the tab comes back. Silent while hidden.
 * `atOnce`: nothing came with the page, so the first question is asked right away.
 * Only the newest request may report: a slower, older one is cancelled and its
 * answer or error ignored. null means that this browser got no usable answer.
 */
export function usePolling<T>(url: string | null, onResult: (data: T | null) => void, atOnce = false, atMostMs = Infinity) {
  const every = Math.min(usePref("poll") * 1000, atMostMs);
  const report = useEffectEvent(onResult);
  useEffect(() => {
    if (!url) return;
    let last = Date.now();
    let newest: AbortController | null = null;

    const run = async () => {
      last = Date.now();
      newest?.abort();
      const mine = new AbortController();
      newest = mine;
      let data: T | null = null;
      try {
        const signal = AbortSignal.any([mine.signal, AbortSignal.timeout(15_000)]);
        const response = await fetch(url, { cache: "no-store", signal });
        if (response.status === 401 && newest === mine) return leaveToLogin();
        if (response.ok) data = (await response.json()) as T;
      } catch {
        data = null;
      }
      if (newest === mine) report(data);
    };

    // Only an invalidation crosses tabs. The server rechecks the session and the owner's actual choices.
    let channel: BroadcastChannel | undefined;
    if (url === "/api/status") {
      try {
        channel = new BroadcastChannel(MAP_CHANNEL);
        channel.onmessage = () => { if (document.hidden) last = 0; else void run(); };
      } catch { /* Polling also works when the browser disables cross-tab messages. */ }
    }
    if (atOnce) void run();
    const timer = setInterval(() => {
      if (!document.hidden) void run();
    }, every);
    const onVisible = () => {
      if (!document.hidden && Date.now() - last > every / 2) void run();
    };
    const onRefresh = () => void run();
    window.addEventListener(REFRESH_EVENT, onRefresh);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      channel?.close();
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener(REFRESH_EVENT, onRefresh);
      newest?.abort();
      newest = null;
    };
  }, [url, every, atOnce]);
}

/** A late manual refresh or mutation must obey the same ordering as the periodic poll. */
export function applyStatus(store: StoreApi<Live>, status: StatusView | null) {
  if (status && status.serverNow < store.getState().status.serverNow) return;
  store.setState(status ? { status, now: Date.parse(status.serverNow), online: true } : { online: false });
}

export function LiveProvider({ initial, csrfToken, children }: { initial: StatusView; csrfToken: string; children: React.ReactNode }) {
  const [store] = useState(() =>
    createStore<Live>(() => ({ status: initial, csrfToken, pulse: { generation: null, map: null }, now: Date.parse(initial.serverNow), online: true })),
  );

  usePolling<StatusView>("/api/status", status => applyStatus(store, status));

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
