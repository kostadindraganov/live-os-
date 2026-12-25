"use client";

import { createContext, useContext, useState } from "react";
import { type StoreApi, createStore, useStore } from "zustand";

/** The part of the map the chat is about. The name is only for the screen: the server finds the part by its id. */
export interface Topic { id: string; label: string }
interface Chat {
  /** false: the server has no settings for the chat. */
  ready: boolean;
  open: boolean;
  /** It was opened at least once, so its code is needed. */
  used: boolean;
  /** An answer came while the panel was closed. */
  unread: boolean;
  /** He asked for an explanation. It waits here while another answer is on its way. */
  asked: Topic | null;
  prepared?: string;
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
