import type { FeedItem, MessageView } from "./contract";

/** The same message sent again is one message, with its newest time and a count. Expects the newest first. */
export function dedupe(items: FeedItem[]): MessageView[] {
  const seen = new Map<string, MessageView>();
  for (const item of items) {
    // Distinct approvals and distinct garage arrivals can have identical wording.
    const key = JSON.stringify([item.approvalNotice || item.id.startsWith("garage/") ? item.id : null, item.channel, item.source, item.nodeId, item.level, item.title, item.body]);
    const first = seen.get(key);
    if (first) first.times++;
    else seen.set(key, { ...item, times: 1 });
  }
  return [...seen.values()];
}
