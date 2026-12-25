import "server-only";
import type { ChannelId, ChannelView, LatestView, StatusView } from "@/lib/contract";
import { dedupe } from "@/lib/dedupe";
import { env } from "./env";
import { FeedKeeper, SnapshotKeeper } from "./keepers";
import { Poller } from "./poller";
import { fetchJson } from "./sources/http";
import { mockFeed, mockSnapshot } from "./sources/mock";

function createStore() {
  const settings = env();
  const mock = settings.LIVEOS_DATA_MODE === "mock";
  const snapshot = new SnapshotKeeper();
  const feed = new FeedKeeper();
  const source = (url: string | undefined, key: string | undefined) =>
    url && key ? () => fetchJson(url, key) : null;

  return {
    mode: settings.LIVEOS_DATA_MODE,
    snapshot,
    feed,
    statusPoller: new Poller(
      "status",
      mock ? async () => mockSnapshot() : source(settings.ARCHESTRA_STATUS_URL, settings.ARCHESTRA_READ_KEY),
      snapshot,
    ),
    feedPoller: new Poller(
      "feed",
      mock ? async () => mockFeed() : source(settings.NOTIFY_FEED_URL, settings.NOTIFY_READ_KEY),
      feed,
    ),
  };
}

const shared = globalThis as unknown as { __liveosStore?: ReturnType<typeof createStore> };
const store = () => (shared.__liveosStore ??= createStore());

export async function getStatus(): Promise<StatusView> {
  const { mode, snapshot, statusPoller } = store();
  await statusPoller.refresh();
  return { mode, serverNow: new Date().toISOString(), source: statusPoller.health, ...snapshot.view() };
}

export async function getChannel(channel: ChannelId): Promise<ChannelView> {
  const { mode, feed, feedPoller } = store();
  await feedPoller.refresh();
  return {
    mode,
    serverNow: new Date().toISOString(),
    channel,
    source: feedPoller.health,
    items: dedupe(feed.items.filter((item) => item.channel === channel)).slice(0, 100),
  };
}

export async function getLatest(): Promise<LatestView> {
  const { mode, feed, feedPoller } = store();
  await feedPoller.refresh();
  const newest = (channel: ChannelId) => dedupe(feed.items.filter((item) => item.channel === channel))[0];
  return {
    mode,
    serverNow: new Date().toISOString(),
    source: feedPoller.health,
    latest: { alerts: newest("alerts"), reports: newest("reports"), learning: newest("learning") },
  };
}
