import { ChannelId } from "@/lib/contract";
import { apiJson, withSession } from "@/server/auth";
import { getChannel } from "@/server/data";

export const GET = withSession(async (_request, { params }: { params: Promise<{ channel: string }> }) => {
  const channel = ChannelId.safeParse((await params).channel);
  if (!channel.success) return apiJson({ error: "not_found" }, { status: 404 });
  return apiJson(await getChannel(channel.data));
});
