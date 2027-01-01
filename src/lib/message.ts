import type { FeedItem, NodeView } from "./contract";
import { stateOf } from "./state";

/** What a message is for him now. Only `alarm` is red. */
export type MessageLook = "alarm" | "warning" | "fixed" | "past" | "request" | "report" | "lesson" | "note";

const DAY_MS = 86_400_000;
const ALARM_TTL_MS = 12 * 60 * 60 * 1000; // notify alarm without a standing fault
export const isOld = (item: Pick<FeedItem, "occurredAt">, now: number) => now - Date.parse(item.occurredAt) >= DAY_MS;

/** The place it speaks about is stopped at this moment, and was so when the message came. */
function stillStands(item: FeedItem, node: NodeView | undefined, now: number) {
  return !!node && stateOf(node, now) === "blocked" && (!node.problemSince || Date.parse(node.problemSince) <= Date.parse(item.occurredAt));
}

export function lookOf(item: FeedItem, node: NodeView | undefined, now: number): MessageLook {
  if (item.transition === "recovered") return "fixed";
  if (item.approvalNotice) return "request"; // One that waits has a card of its own above the list.
  if (item.level === "info") return item.channel === "reports" ? "report" : item.channel === "learning" ? "lesson" : "note";
  // The collector takes the red level away from a problem that has since changed.
  if (item.transition === "problem" && item.level !== "blocked") return "past";
  // Its own notice is in the feed only while the source is silent, so its age says nothing.
  if (isOld(item, now) && !item.id.startsWith("collector/") && !(item.level === "blocked" && stillStands(item, node, now))) return "past";
  if (item.nodeId === "coolify" && node && stateOf(node, now) === "ok") return item.level === "blocked" ? "past" : "warning";
  const notifyAlarm = item.channel === "alerts" && item.id.startsWith("notify/");
  if (notifyAlarm && node && stateOf(node, now) !== "blocked") return "past";
  if (notifyAlarm && now - Date.parse(item.occurredAt) >= ALARM_TTL_MS && !stillStands(item, node, now)) return "past";
  // Notify sends an alarm by its type, without a level, and the collector passes it on as "attention". See NOTIFY_TYPE there.
  return item.level === "blocked" || (item.channel === "alerts" && item.id.startsWith("notify/")) ? "alarm" : "warning";
}

export const ALARM_TTL_MS_LIST = 12 * 3_600_000;

/** #326: an alarm leaves the active list and count at once when resolved, and
 * after 12 hours when unresolved. It stays in the folded history either way.
 * Warnings, approvals and info notes keep their own rules. */
export function alarmAside(item: FeedItem, node: NodeView | undefined, now: number): boolean {
  if (item.channel !== "alerts" || item.approvalNotice || item.level === "info") return false;
  const alarm = item.level === "blocked" || item.id.startsWith("notify/");
  const notifyAlarm = item.id.startsWith("notify/");
  const resolved = item.transition === "recovered"
    || (item.transition === "problem" && item.level !== "blocked")
    || (alarm && notifyAlarm && !!node && stateOf(node, now) === "ok");
  if (resolved) return true;
  return alarm && now - Date.parse(item.occurredAt) > ALARM_TTL_MS_LIST;
}

/** The feed is bounded and some faults go only to Diagnostics. A different incident,
 * an archived alarm, a recovery or an approval cannot cover a live fault. */
export function unreportedAlerts(nodes: ReadonlyMap<string, NodeView>, items: FeedItem[], now: number) {
  const covered = new Set<string>();
  for (const item of items) {
    if (item.channel !== "alerts" || !item.nodeId) continue;
    const node = nodes.get(item.nodeId);
    if (!alarmAside(item, node, now) && stillStands(item, node, now) && lookOf(item, node, now) === "alarm") covered.add(item.nodeId);
  }
  return [...nodes.values()].filter((n) => !covered.has(n.id) && stateOf(n, now) === "blocked");
}

const LINES = 3, LETTERS = 180;
/** The beginning of a long text, or null when all of it is short enough. So "Прочети всичко" always has something to show. */
export function opening(body: string): string | null {
  const lines = body.split("\n");
  let start = lines.slice(0, LINES).join("\n");
  if (start.length > LETTERS) {
    start = start.slice(0, LETTERS);
    start = start.slice(0, Math.max(start.lastIndexOf(" "), start.lastIndexOf("\n"), LETTERS / 2));
  } else if (lines.length <= LINES) return null;
  return `${start.trimEnd()}…`;
}

/** Manual filter only. Never hide an approval, a critical event or a linked live fault as a test. */
export function testNotice(item: FeedItem, node: NodeView | undefined, now: number): boolean {
  return item.channel === "alerts" && !item.approvalNotice && !item.transition && item.level !== "blocked" &&
    (!node || stateOf(node, now) !== "blocked") && /^(?:\[(?:test|тест)\]|(?:test|тест)\s*:)/iu.test(item.title.trim());
}

/** Display text only. Keep the original for search; never turn an inline or truncated address into a link. */
export function lessonText(text: string) {
  return text.replace(/^\s*#(?:#{1,5}\s*|\s+)/u, "").replace(/\s+#{2,6}(?=\s|$)/gu, "")
    .replace(/\[([^\]\n]+)\]\(https?:\/\/[^\s)]+\)/gi, "$1")
    .replace(/https?:\/\/[^\s<>]+/gi, (raw) => {
      const href = lessonLink(raw);
      return href ? new URL(href).hostname : "[скрит адрес]";
    }).trim();
}

/** Only complete, explicit HTTPS references on their own line. No automatic requests, login links or signed URLs. */
export function lessonLink(line: string) {
  const raw = line.trim().match(/^(?:(?:източник|source|url|линк)\s*:\s*)?(https:\/\/[^\s<>"'\\]+)$/iu)?.[1];
  if (!raw || raw.length > 1024 || /[?#@…\[\]]|[\u0000-\u001f\u007f-\u009f]|[\u202a-\u202e\u2066-\u2069]/u.test(raw)) return;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.port || url.username || url.password ||
        !/^(?:[a-z0-9-]+\.)+[a-z]{2,63}$/i.test(url.hostname) || /\.(local|internal|localhost|lan|onion)$/i.test(url.hostname)) return;
    // Reject path credentials and opaque strings. An unrecognised reference remains ordinary, inert text.
    if (/(?:[\u0000-\u001f\u007f]|[?@#]|(?:token|password|secret|api[_-]?key)[=/:]|[\w-]{48,})/i.test(decodeURIComponent(url.pathname))) return;
    return url.href;
  } catch { return; }
}
