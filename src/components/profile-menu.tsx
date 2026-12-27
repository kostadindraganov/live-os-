"use client";

import { UserRound } from "lucide-react";
import { usePathname } from "next/navigation";
import { useRef, useState } from "react";
import { Tile } from "./tile";
import { useChunk } from "./use-chunk";
import { useDismiss } from "./use-dismiss";

const load = () => import("./profile-rows").then((m) => m.ProfileRows);

/** Opens on a press only, never on hover. */
export function ProfileMenu() {
  const path = usePathname();
  const [openOn, setOpenOn] = useState<string | null>(null);
  const open = openOn === path;
  /** The rows are fetched when he reaches for the button, so they are there when it is pressed. */
  const [wanted, setWanted] = useState(false);
  const { part: Rows, failed, retry } = useChunk(load, wanted || open);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useDismiss(open, box, (byKey) => {
    setOpenOn(null);
    if (byKey) button.current?.focus();
  });
  return (
    <div ref={box} className="relative -mr-2">
      <button ref={button} type="button" aria-expanded={open} aria-controls="profile-menu" title="Профил и настройки на картата" onPointerEnter={() => setWanted(true)} onFocus={() => setWanted(true)} onClick={() => setOpenOn(open ? null : path)}
        className="grid size-12 place-items-center rounded-full text-ink hover:bg-white aria-expanded:bg-white">
        <Tile Icon={UserRound} color="#a53fb8" className="size-10 !rounded-full" />
        <span className="sr-only">Профил</span>
      </button>
      {open && (
        <div id="profile-menu" role="group" aria-label="Профил и настройки"
          className="absolute top-full right-0 z-30 mt-2 flex max-h-[calc(100dvh-9rem-env(safe-area-inset-bottom))] w-[26rem] max-w-[calc(100vw-2rem)] flex-col divide-y divide-edge overflow-y-auto overscroll-contain rounded-2xl bg-white text-ink shadow-float">
          {Rows ? <Rows /> : (
            <p role="status" className="p-4 text-lg">{failed ? <>Менюто не се зареди. <button type="button" onClick={retry} className="btn btn-plain mt-2">Опитай пак</button></> : "Зареждам…"}</p>
          )}
        </div>
      )}
    </div>
  );
}
