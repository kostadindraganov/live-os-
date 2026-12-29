import { useSyncExternalStore } from "react";

/** His own choices, kept in this browser only. Each option listed here really changes something. */
export const OPTIONS = {
  /** How the map opens. */
  map: ["2d", "3d"],
  /** Seconds between two looks. The source itself is new once a minute, so more than that would only show older data. */
  poll: [30, 60],
  /** Which tab opens in the profile settings menu. */
  settingsTab: ["map", "board"],
} as const;
type Prefs = { [K in keyof typeof OPTIONS]: (typeof OPTIONS)[K][number] } & { bots: number };

const DEFAULTS: Prefs = { map: "2d", poll: 30, settingsTab: "map", bots: 1 };
const KEY = "liveos-prefs";
const listeners = new Set<() => void>();
let current: Prefs | null = null;

function read(): Prefs {
  if (current) return current;
  let saved: Partial<Record<keyof Prefs, unknown>> = {};
  try {
    saved = (JSON.parse(localStorage.getItem(KEY) ?? "{}") as typeof saved | null) ?? {};
  } catch { /* storage is blocked or holds something else: the defaults then */ }
  const pick = <K extends keyof typeof OPTIONS>(name: K): Prefs[K] =>
    (OPTIONS[name] as readonly unknown[]).includes(saved[name]) ? saved[name] as Prefs[K] : DEFAULTS[name];
  const bots = typeof saved.bots === "number" && Number.isInteger(saved.bots) && saved.bots >= 0 && saved.bots <= 15 ? saved.bots : DEFAULTS.bots;
  return (current = { map: pick("map"), poll: pick("poll"), settingsTab: pick("settingsTab"), bots });
}

export function setPref<K extends keyof Prefs>(name: K, value: Prefs[K]): void {
  current = { ...read(), [name]: value };
  try {
    localStorage.setItem(KEY, JSON.stringify(current));
  } catch { /* it holds until the page is closed */ }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  // The same choice in his other open tabs.
  const other = (e: StorageEvent) => {
    if (e.key !== KEY) return;
    current = null;
    listener();
  };
  listeners.add(listener);
  window.addEventListener("storage", other);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", other);
  };
}

export function usePref<K extends keyof Prefs>(name: K): Prefs[K] {
  return useSyncExternalStore(subscribe, () => read()[name], () => DEFAULTS[name]);
}
