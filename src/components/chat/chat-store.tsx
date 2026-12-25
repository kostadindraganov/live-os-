"use client";

import { createContext, useContext, useState } from "react";
import type { Target } from "@/lib/repair";
import { type StoreApi, createStore, useStore } from "zustand";

/** The problem the chat is about. The name is only for the screen: the server finds the rest by the kind and the id. */
export type Topic = Target & { label: string };
interface Chat {
  /** false: the server has no settings for the chat. */
  ready: boolean;
  open: boolean;
  /** It was opened at least once, so its code is needed. */
  used: boolean;
  /** An answer came while the panel was closed. */
  unread: boolean;
  /** He asked for an explanation. The panel takes it from here and begins a new talk. */
  asked: Topic | null;
}

const Context = createContext<StoreApi<Chat> | null>(null);

export function ChatProvider({ ready, children }: { ready: boolean; children: React.ReactNode }) {
  const [store] = useState(() => createStore<Chat>(() => ({ ready, open: false, used: false, unread: false, asked: null })));
  return <Context.Provider value={store}>{children}</Context.Provider>;
}

export const OPENED = { open: true, used: true, unread: false } as const;

export function useChatStore() {
  const store = useContext(Context);
  if (!store) throw new Error("useChatStore needs ChatProvider");
  return store;
}
export const useChat = <T,>(selector: (chat: Chat) => T): T => useStore(useChatStore(), selector);
