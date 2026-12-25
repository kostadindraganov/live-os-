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
      className="btn btn-ask mt-4 w-full">
      <MessageCircleQuestion aria-hidden="true" className="size-5.5" /> Обясни
    </button>
  );
}
