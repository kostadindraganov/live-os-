import { notFound } from "next/navigation";
import { Inbox } from "@/components/inbox";
import { RequestId } from "@/lib/approval-schema";
import { isSurface, SURFACES } from "@/lib/inbox";
import { requirePageSession } from "@/server/auth";

type Props = { params: Promise<{ surface: string }>; searchParams: Promise<{ request?: string }> };
export default async function InboxPage({ params, searchParams }: Props) {
  const { surface } = await params;
  const id = RequestId.optional().safeParse((await searchParams).request);
  await requirePageSession(isSurface(surface) && id.success ? `/inbox/${surface}${id.data ? `?request=${encodeURIComponent(id.data)}` : ""}` : "/");
  if (!isSurface(surface) || !id.success) notFound();
  return <div className="max-w-3xl">
    <h1 className="text-3xl font-bold">Одобрения · {SURFACES[surface]}</h1>
    <Inbox id={id.data} />
  </div>;
}
