"use client";

import { MessagesSquare } from "lucide-react";
import { Repair } from "./repair";
import { OPENED, type Topic, useChat, useChatStore } from "./chat/chat-store";

/**
 * What he can do about a problem, the same everywhere: "Обясни" and "Оправи".
 * "Обясни" always begins a new talk, and is only there when there is somebody to ask. Only the kind and the id leave the browser, the server reads the rest.
 */
export function ProblemActions({ kind, id, label, row = false, explain = true, fix = true, active = true }: Topic & {
  row?: boolean; explain?: boolean; fix?: boolean; active?: boolean;
}) {
  const store = useChatStore();
  const ready = useChat((s) => s.ready);
  return (
    <div className={`flex flex-wrap items-center gap-2 ${row ? "pt-1 pb-3" : "mt-4 empty:hidden"}`} data-actions={`${kind}:${id}`}>
      {ready && explain && <button type="button" onClick={() => store.setState({ ...OPENED, asked: { kind, id, label } })} aria-label={row ? `Обясни: ${label}` : undefined}
        className={row ? "btn btn-plain !min-h-11 !px-4 !text-base" : "btn btn-ask flex-1"}>
        <MessagesSquare aria-hidden="true" className={row ? "size-5 text-ask" : "size-5.5"} /> Обясни
      </button>}
      {fix && <Repair kind={kind} id={id} active={active} row={row} name={row ? label : undefined} />}
    </div>
  );
}
