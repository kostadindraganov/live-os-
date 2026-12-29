import "server-only";
import type { ActivityView, ChannelId, ChannelView, FeedItem, LatestView, StatusView } from "@/lib/contract";
import { dedupe } from "@/lib/dedupe";
import { lessonText } from "@/lib/message";
import { groupFailures } from "./causes";
import { db } from "./db";
import { env } from "./env";
import { MAP_OWNER, withMapVisibility } from "./map-visibility";
import { withSnoozes } from "./snoozes";
import { FeedKeeper, SnapshotKeeper } from "./keepers";
import { Poller } from "./poller";
import { fetchJson } from "./sources/http";
import { mockFeed, mockSnapshot } from "./sources/mock";
import { isAllowedSourceUrl } from "./source-url";
import { storageView } from "./storage";
import { withStatusNotes } from "./status-notes";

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
  const now = Date.now();
  const view = snapshot.view();
  const source = statusPoller.health;
  const map = withMapVisibility(db(), MAP_OWNER, mode, withSnoozes(db(), groupFailures(view.nodes, now), now));
  return { mode, serverNow: new Date(now).toISOString(), source, links: view.links, ...map,
    audit: snapshot.audit, supplies: snapshot.supplies, weekly: snapshot.weekly, qm: snapshot.qm,
    nodes: withStatusNotes(map.nodes, snapshot.storage, snapshot.backups, mode, source, now) };
}

/** What changed lately. Asked only under a problem, so it does not travel with every look at the map. */
export async function getHistory() {
  const { snapshot, statusPoller } = store();
  await statusPoller.refresh();
  return snapshot.history;
}

export async function getStorage(nodeId: string) {
  const { snapshot, statusPoller, mode } = store();
  await statusPoller.refresh();
  const detail = storageView(snapshot.storage, nodeId, mode, statusPoller.health, Date.now());
  const board = process.env.LIVEOS_BOARD_ORIGIN;
  if (nodeId === "omnigraph" && board && isAllowedSourceUrl(board) && new URL(board).origin === board) detail.boardUrl = board;
  return detail;
}

export async function getBackups() {
  const { snapshot, statusPoller } = store();
  await statusPoller.refresh();
  return snapshot.backups;
}

/** What was done in Archestra, and which parts of it the collector is allowed to see. */
export async function getActivity(): Promise<ActivityView> {
  const { mode, snapshot, statusPoller } = store();
  await statusPoller.refresh();
  return { mode, serverNow: new Date().toISOString(), source: statusPoller.health, ...snapshot.activity };
}

/** He pressed "refresh". Pressing it again and again still asks the source at most every 3 seconds. */
const ON_REQUEST_MS = 3000;
export async function refreshNow(): Promise<void> {
  const { statusPoller, feedPoller } = store();
  await Promise.all([statusPoller.refresh(ON_REQUEST_MS), feedPoller.refresh(ON_REQUEST_MS)]);
}

/** All messages, newest first, for the server's own use. */
export async function getMessages(): Promise<{ source: StatusView["source"]; items: FeedItem[] }> {
  const { feed, feedPoller } = store();
  await feedPoller.refresh();
  return { source: feedPoller.health, items: feed.items };
}

export async function getChannel(channel: ChannelId): Promise<ChannelView> {
  const { mode, feed, feedPoller } = store();
  await feedPoller.refresh();
  const unique = dedupe(feed.items.filter((item) => item.channel === channel));
  return {
    mode,
    serverNow: new Date().toISOString(),
    channel,
    source: feedPoller.health,
    items: unique.slice(0, 100),
    limited: unique.length > 100 || undefined,
  };
}

export async function getLatest(): Promise<LatestView> {
  const { mode, feed, feedPoller } = store();
  await feedPoller.refresh();
  const newest = (channel: ChannelId) => dedupe(feed.items.filter((item) => item.channel === channel))[0];
  // The dashboard shows only a title. Keep link parsing out of its initial client bundle.
  const lesson = newest("learning");
  return {
    mode,
    serverNow: new Date().toISOString(),
    source: feedPoller.health,
    latest: { alerts: newest("alerts"), reports: newest("reports"), learning: lesson && { ...lesson, title: lessonText(lesson.title) || "Урок" } },
  };
}

/** Recheck the latest accepted work after all pending source reads, at the decision boundary. */
export function currentWork() {
  const { feed, feedPoller } = store();
  return { source: feedPoller.health, work: feed.work };
}

/** Server only: the full collector window, before the channel presentation limit. */
export async function getVisitFeed(fresh = false) {
  const { feed, feedPoller } = store();
  await feedPoller.refresh(fresh ? 0 : undefined);
  return { items: feed.items, work: feed.work, source: feedPoller.health };
}
