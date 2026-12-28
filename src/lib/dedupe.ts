import type { FeedItem, MessageView } from "./contract";

const plain = (s: string) => s.normalize("NFC").replace(/\s+/gu, " ").trim();

/** Some report senders repeat the heading as the first line. Do not hide the rest of the content. */
export function reportBody(title: string, body: string) {
  const [first = "", ...rest] = body.replace(/\r\n/g, "\n").split("\n");
  return plain(first.replace(/^#{1,6}\s+/u, "")) === plain(title) ? rest.join("\n").trim() : body;
}

/** The same message sent again is one message, with its newest time and a count. Expects the newest first. */
export function dedupe(items: FeedItem[]): MessageView[] {
  const seen = new Map<string, MessageView>();
  for (const item of items) {
    // Distinct approvals and distinct garage arrivals can have identical wording.
    const report = item.channel === "reports";
    const body = report && item.body ? reportBody(item.title, item.body) || undefined : item.body;
    const key = JSON.stringify([item.approvalNotice || item.id.startsWith("garage/") ? item.id : null, item.channel, item.source, item.nodeId, item.level, item.transition, report ? plain(item.title) : item.title, report && body ? plain(body) : body]);
    const first = seen.get(key);
    if (first) first.times++;
    else seen.set(key, { ...item, body, times: 1 });
  }
  return [...seen.values()];
}
