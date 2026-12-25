import { redirect } from "next/navigation";
import { requirePageSession } from "@/server/auth";

/** The chat is a panel on every page now. This address stays for old links. */
export default async function ChatPage() {
  await requirePageSession("/chat");
  redirect("/?chat");
}
