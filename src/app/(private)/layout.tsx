import { LiveProvider } from "@/components/live-store";
import { Shell } from "@/components/shell";
import { readSession } from "@/server/auth";
import { getStatus } from "@/server/data";

export default async function PrivateLayout({ children }: { children: React.ReactNode }) {
  const session = await readSession();
  // No session: hand over no data and let the page redirect, because only it knows its own address.
  if (!session) return children;
  return (
    <LiveProvider initial={await getStatus()} csrfToken={session.csrfToken}>
      <Shell>{children}</Shell>
    </LiveProvider>
  );
}
