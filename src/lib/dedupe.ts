import type { FeedItem, MessageView } from "./contract";

/** The same message sent again is one message, with its newest time and a count. Expects the newest first. */
export function dedupe(items: FeedItem[]): MessageView[] {
  const seen = new Map<string, MessageView>();
  for (const item of items) {
    // Equal text can describe two distinct approval IDs. Only the pending ID is replaced with a card.
    const key = JSON.stringify([item.approvalNotice ? item.id : null, item.channel, item.source, item.nodeId, item.level, item.title, item.body]);
    const first = seen.get(key);
    if (first) first.times++;
    else seen.set(key, { ...item, times: 1 });
  }
  return [...seen.values()];
}
