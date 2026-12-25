"use client";

import { MessageCircleQuestion } from "lucide-react";
import { OPENED, type Topic, useChat, useChatStore } from "./chat-store";

/** Only where a problem is on the screen, and only when there is somebody to ask. */
export function ExplainButton({ id, label }: Topic) {
  const store = useChatStore();
  const ready = useChat((s) => s.ready);
  if (!ready) return null;
  return (
    <button type="button" onClick={() => store.setState({ ...OPENED, asked: { id, label } })}
      className="mt-4 inline-flex min-h-12 items-center gap-2 rounded-full bg-ink px-6 text-lg font-bold text-white hover:bg-soft">
      <MessageCircleQuestion aria-hidden="true" className="size-5.5" /> Обясни
    </button>
  );
}
