"use client";

import { Box, Layers2 } from "lucide-react";
import { type ComponentProps, type ComponentType, useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { LiveMap as FlatMap } from "@/components/live-map";
import { usePref } from "@/components/prefs";

export type MapProps = ComponentProps<typeof FlatMap>;
export type PreviewProps = MapProps & { onReady: () => void; onFailure: () => void };

function canLoad() {
  const device = navigator as Navigator & { deviceMemory?: number; connection?: { saveData?: boolean } };
  return !device.connection?.saveData && (device.deviceMemory ?? 4) >= 4 &&
    !!window.WebGL2RenderingContext && !matchMedia("(prefers-reduced-motion: reduce)").matches;
}

type Mode = "flat" | "loading" | "ready" | "fallback";

// A server-painted control is not clickable until React has installed the handlers.
const noSubscription = () => () => {};
export function LiveMap({ controls, ...props }: MapProps & { controls?: React.ReactNode }) {
  const interactive = useSyncExternalStore(noSubscription, () => true, () => false);
  // Server output and the first paint are always 2D. The profile menu says what comes next.
  const preferred = usePref("map");
  const [mode, setMode] = useState<Mode>("flat");
  const [Preview, setPreview] = useState<ComponentType<PreviewProps> | null>(null);
  const switcher = useRef<HTMLButtonElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const loading = mode === "loading";
  const ready = mode === "ready";
  const mounted = loading || ready;
  const start = () => setMode(canLoad() ? "loading" : "fallback");
  const onReady = useCallback(() => setMode((m) => m === "loading" ? "ready" : m), []);
  const fallback = useCallback(() => {
    if (host.current?.contains(document.activeElement)) switcher.current?.focus({ preventScroll: true });
    setMode("fallback");
  }, []);

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      if (preferred === "2d") setMode("flat");
      else start();
    });
    return () => cancelAnimationFrame(frame);
  }, [preferred]);
  useEffect(() => {
    if (!mounted) return;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    const change = () => { if (reduced.matches) fallback(); };
    reduced.addEventListener("change", change);
    const timeout = loading ? window.setTimeout(fallback, 10_000) : undefined;
    return () => { reduced.removeEventListener("change", change); clearTimeout(timeout); };
  }, [mounted, loading, fallback]);

  useEffect(() => {
    if (!loading || Preview) return;
    // Asked for on every try, not once per page: a failed download must not make "Повтори 3D" a dead button.
    let wanted = true;
    import("./map3d/factory-map").then(
      (m) => { if (wanted) setPreview(() => m.FactoryMap); },
      () => { if (wanted) fallback(); },
    );
    return () => { wanted = false; };
  }, [loading, Preview, fallback]);

  const Icon = mounted ? Layers2 : Box;
  return (
    <>
      <div className="over-map mb-2 flex flex-wrap items-center justify-end gap-2 sm:gap-4">
        {controls}
        <span role="status" className="font-medium text-soft empty:hidden">
          {mode === "fallback" ? "Картата остава в 2D за по-лек изглед." : loading ? "Зареждам 3D…" : null}
        </span>
        <button ref={switcher} type="button" data-map-switch="" disabled={!interactive}
          className="inline-flex min-h-12 shrink-0 items-center gap-2 rounded-full border border-edge bg-white px-4 font-bold hover:border-ink"
          onClick={mounted ? () => setMode("flat") : start}>
          <Icon aria-hidden="true" className="size-5" />
          {loading ? "Отказ" : mode === "fallback" ? "Повтори 3D" :
            <span><span className="mode-long">Към </span>{ready ? "2D" : "3D"}<span className="mode-long"> карта</span></span>}
        </button>
      </div>
      <div ref={host} className="relative">
        {!ready && <FlatMap {...props} />}
        {mounted && (
          <div className={ready ? undefined : "invisible absolute inset-x-0 top-0"} inert={!ready}>
            {Preview && <Preview {...props} onReady={onReady} onFailure={fallback} />}
          </div>
        )}
      </div>
    </>
  );
}
