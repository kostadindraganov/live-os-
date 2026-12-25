import { type RefObject, useEffect, useEffectEvent } from "react";

/** A small open menu closes on a press outside it and on Esc. Esc closes only the menu, not a panel behind it. */
export function useDismiss(open: boolean, box: RefObject<HTMLElement | null>, onClose: (byKey: boolean) => void) {
  const close = useEffectEvent(onClose);
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) close(false); };
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopImmediatePropagation();
      close(true);
    };
    document.addEventListener("pointerdown", outside);
    window.addEventListener("keydown", escape, true); // before anything that listens on the document
    return () => {
      document.removeEventListener("pointerdown", outside);
      window.removeEventListener("keydown", escape, true);
    };
  }, [open, box]);
}
