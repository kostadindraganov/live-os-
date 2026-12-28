import { BuildingDefs } from "@/components/building";
import { ApprovalsProvider } from "@/components/approvals";
import { ChatProvider } from "@/components/chat/chat-store";
import { LiveProvider } from "@/components/live-store";
import { Shell } from "@/components/shell";
import { Logo } from "@/components/logo";
import { getApprovals } from "@/server/approvals";
import { readSession } from "@/server/auth";
import { configuredChat } from "@/server/chat/turn";
import { getStatus } from "@/server/data";

export default async function PrivateLayout({ children }: { children: React.ReactNode }) {
  const session = await readSession();
  // No session: hand over no data and let the page redirect, because only it knows its own address.
  if (!session) return children;
  const [status, approvals] = await Promise.all([getStatus(), getApprovals()]);
  return (
    <LiveProvider initial={status} csrfToken={session.csrfToken}>
      <ApprovalsProvider initial={approvals}>
        <ChatProvider ready={configuredChat() !== null}><BuildingDefs><Shell logo={<Logo className="size-11" />}>{children}</Shell></BuildingDefs></ChatProvider>
      </ApprovalsProvider>
    </LiveProvider>
  );
}
