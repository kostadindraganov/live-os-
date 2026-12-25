import "server-only";
import {
  type ChannelId,
  type ChannelView,
  FeedEnvelope,
  FeedItem,
  type SourceHealth,
  type StatusView,
} from "@/lib/contract";
import { env } from "./env";
import { scrubDeep } from "./scrub";
import { SnapshotKeeper } from "./snapshot-keeper";
import { fetchJson } from "./sources/http";
import { mockFeed, mockSnapshot } from "./sources/mock";

/** The browser asks every 30 s. Several open tabs share one upstream request. */
const CACHE_MS = 20_000;

/** One upstream document: cached, never requested twice in parallel, last good answer kept. */
class Poller {
  private checkedAt = -Infinity;
  private inFlight: Promise<void> | null = null;
  health: SourceHealth;

  constructor(
    private readonly name: string,
    private readonly load: (() => Promise<unknown>) | null,
    private readonly accept: (payload: unknown) => number,
  ) {
    this.health = { state: load ? "failing" : "not_configured", lastSuccessAt: null, rejected: 0 };
  }

  async refresh(): Promise<void> {
    if (!this.load || Date.now() - this.checkedAt < CACHE_MS) return;
    this.inFlight ??= this.run(this.load).finally(() => (this.inFlight = null));
    await this.inFlight;
  }

  private async run(load: () => Promise<unknown>): Promise<void> {
    try {
      const rejected = this.accept(await load());
      this.health = { state: "ok", lastSuccessAt: new Date().toISOString(), rejected };
      if (rejected > 0) console.warn(`[live-os] ${this.name}: ${rejected} rows do not match the contract`);
    } catch (error) {
      this.health = { ...this.health, state: "failing" };
      // The error name only: messages may quote the address or the payload.
      console.error(`[live-os] ${this.name}: refresh failed (${error instanceof Error ? error.name : "unknown"})`);
    } finally {
      this.checkedAt = Date.now();
    }
  }
}

function createStore() {
  const settings = env();
  const mock = settings.LIVEOS_DATA_MODE === "mock";
  const keeper = new SnapshotKeeper();
  let items: FeedItem[] = [];

  const source = (url: string | undefined, key: string | undefined) =>
    url && key ? () => fetchJson(url, key) : null;

  return {
    mode: settings.LIVEOS_DATA_MODE,
    keeper,
    items: () => items,
    status: new Poller(
      "status",
      mock ? async () => mockSnapshot() : source(settings.ARCHESTRA_STATUS_URL, settings.ARCHESTRA_READ_KEY),
      (payload) => keeper.ingest(payload),
    ),
    feed: new Poller(
      "feed",
      mock ? async () => mockFeed() : source(settings.NOTIFY_FEED_URL, settings.NOTIFY_READ_KEY),
      (payload) => {
        const parsed = FeedEnvelope.parse(payload).items.map((raw) => FeedItem.safeParse(raw));
        items = parsed
          .flatMap((r) => (r.success ? [scrubDeep(r.data)] : []))
          .sort((a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt));
        return parsed.filter((r) => !r.success).length;
      },
    ),
  };
}

const shared = globalThis as unknown as { __liveosStore?: ReturnType<typeof createStore> };
const store = () => (shared.__liveosStore ??= createStore());

export async function getStatus(): Promise<StatusView> {
  const { mode, keeper, status } = store();
  await status.refresh();
  return { mode, serverNow: new Date().toISOString(), source: status.health, ...keeper.view() };
}

export async function getChannel(channel: ChannelId): Promise<ChannelView> {
  const { mode, feed, items } = store();
  await feed.refresh();
  return {
    mode,
    serverNow: new Date().toISOString(),
    channel,
    source: feed.health,
    items: items().filter((item) => item.channel === channel).slice(0, 100),
  };
}
