"use client";

import { MessagesSquare, X } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useEffect, useEffectEvent, useRef } from "react";
import { useChunk } from "../use-chunk";
import { OPENED, useChat, useChatStore } from "./chat-store";

const load = () => import("./conversation").then((m) => m.Conversation);

/** The round button and the panel over the same page. The talk goes on while he moves around the site. */
export function ChatDock() {
  const store = useChatStore();
  const open = useChat((s) => s.open);
  const ready = useChat((s) => s.ready);
  const used = useChat((s) => s.used);
  const { part: Conversation, failed, retry } = useChunk(load, used);
  const unread = useChat((s) => s.unread);
  const dialog = useRef<HTMLDialogElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const opener = useRef<Element | null>(null);
  const close = () => store.setState({ open: false });

  // The old address /chat leads here.
  const asked = useSearchParams().has("chat");
  useEffect(() => {
    if (!asked) return;
    window.history.replaceState(null, "", "/");
    store.setState(OPENED);
  }, [asked, store]);

  const onKey = useEffectEvent((e: KeyboardEvent) => {
    // On a phone the browser closes it by itself, and a card above it closes first.
    if (e.key !== "Escape" || document.querySelector("dialog:modal")) return;
    e.stopPropagation();
    close();
  });
  useEffect(() => {
    if (!open) return;
    const [panel, back] = [dialog.current!, button.current];
    const phone = window.matchMedia("(max-width: 39.99rem)");
    opener.current = document.activeElement;
    const show = () => {
      panel.close();
      // On a phone it is the whole screen. Elsewhere the page beside it stays in use.
      if (phone.matches) panel.showModal();
      else panel.show();
      // Not the text box on a phone: the keyboard would jump up before he has read anything.
      const place = (phone.matches ? null : panel.querySelector<HTMLElement>("textarea")) ?? panel.querySelector<HTMLElement>("h2");
      place?.focus();
    };
    show();
    phone.addEventListener("change", show);
    document.addEventListener("keydown", onKey, true);
    return () => {
      phone.removeEventListener("change", show);
      document.removeEventListener("keydown", onKey, true);
      const inside = panel.contains(document.activeElement);
      panel.close();
      const from = opener.current as HTMLElement | null;
      if (inside) (from && from !== document.body && from.isConnected ? from : back)?.focus();
    };
  }, [open]);

  return (
    <>
      <div className="float-stack" data-float-stack>
      <button ref={button} data-chat-launcher type="button" aria-expanded={open} onClick={() => store.setState(OPENED)}
        className={`btn btn-ask h-14 min-w-14 !rounded-full !px-4 ring-3 ring-white lg:!px-6 ${open ? "invisible" : ""}`}>
        <MessagesSquare aria-hidden="true" className="size-6" />
        <span className={unread ? "" : "max-lg:sr-only"}>{unread ? "Нов отговор" : "Чат"}</span>
      </button>
      </div>
      <p role="status" className="sr-only">{unread && "Има нов отговор в чата"}</p>
      <dialog ref={dialog} aria-labelledby="chat-title" data-chat-panel
        onCancel={(e) => { e.preventDefault(); close(); }}
        className="fixed inset-0 z-30 m-0 h-dvh max-h-none w-full max-w-none flex-col overflow-hidden bg-ground text-ink open:flex sm:top-auto sm:right-6 sm:bottom-[calc(4.75rem+env(safe-area-inset-bottom))] sm:left-auto sm:h-[min(44rem,calc(100dvh-7rem))] sm:w-[27rem] sm:rounded-2xl sm:shadow-float lg:bottom-6">
        {Conversation ? <Conversation ready={ready} onClose={close} /> : (
          <div className="p-4">
            <div className="flex items-center justify-between">
              <h2 id="chat-title" tabIndex={-1} className="text-xl font-bold outline-none">Чат</h2>
              <button type="button" onClick={close} className="grid size-12 place-items-center rounded-full hover:bg-white"><X aria-hidden="true" className="size-6" /><span className="sr-only">Затвори чата</span></button>
            </div>
            <p role="status" className="mt-4 text-lg">{failed ? "Чатът не се зареди." : used && "Зареждам…"}</p>
            {failed && <button type="button" onClick={retry} className="btn btn-ask mt-4">Опитай пак</button>}
          </div>
        )}
      </dialog>
    </>
  );
}
