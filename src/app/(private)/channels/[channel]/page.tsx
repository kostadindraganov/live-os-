import { notFound } from "next/navigation";
import { ChannelFeed } from "@/components/channel-feed";
import { ChannelId } from "@/lib/contract";
import { requirePageSession } from "@/server/auth";
import { getChannel } from "@/server/data";

const TITLES: Record<ChannelId, string> = {
  alerts: "Аларми", reports: "Доклади", scripts: "Скриптове", diagnostics: "Диагностика", learning: "Учене",
};
type Props = { params: Promise<{ channel: string }> };

export async function generateMetadata({ params }: Props) {
  const channel = ChannelId.safeParse((await params).channel);
  return { title: channel.success ? TITLES[channel.data] : "Live OS" };
}

export default async function ChannelPage({ params }: Props) {
  const channel = ChannelId.safeParse((await params).channel);
  await requirePageSession(channel.success ? `/channels/${channel.data}` : "/");
  if (!channel.success) notFound();
  return <ChannelFeed key={channel.data} initial={await getChannel(channel.data)} />;
}
