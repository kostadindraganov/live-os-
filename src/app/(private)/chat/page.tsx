import { MessagesSquare } from "lucide-react";
import type { Metadata } from "next";
import { Conversation } from "@/components/chat/conversation";
import { requirePageSession } from "@/server/auth";
import { configuredChat } from "@/server/chat/turn";

export const metadata: Metadata = { title: "Чат" };

export default async function ChatPage() {
  await requirePageSession("/chat");
  return (
    <div className="mx-auto max-w-3xl">
      <div className="mb-8 flex items-center gap-4 border-b border-edge pb-6">
        <MessagesSquare aria-hidden="true" className="size-8 shrink-0" strokeWidth={1.8} />
        <h1 className="text-4xl font-extrabold tracking-tight sm:text-5xl">Чат</h1>
      </div>
      {configuredChat() ? <Conversation /> : (
        <section role="status" className="rounded-2xl border border-edge bg-white p-6">
          <h2 className="text-2xl font-bold">Чатът не е свързан</h2>
          <p className="mt-2 text-lg text-soft">Тук можеш да пишеш само през Workers. Докато връзката не е настроена, съобщения не се изпращат.</p>
        </section>
      )}
    </div>
  );
}
