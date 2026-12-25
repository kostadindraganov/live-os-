import "server-only";
import { isIPv6 } from "node:net";
import type { DatabaseSync } from "node:sqlite";

export const LOGIN_LIMIT = 5;
export const LOGIN_WINDOW_MS = 15 * 60 * 1000;

/** The first four groups of an IPv6 address: one customer usually owns the whole /64. */
function ipv6Prefix(ip: string): string {
  const [head = "", tail = ""] = ip.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups = ip.includes("::")
    ? [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right]
    : left;
  return groups
    .slice(0, 4)
    .map((g) => parseInt(g || "0", 16).toString(16))
    .join(":");
}

/**
 * Only the entries our own proxies appended can be trusted, so the client is
 * counted from the right. Anything further left is written by the visitor.
 */
export function clientKey(forwardedFor: string | null, hops: number): string {
  if (!forwardedFor || hops === 0) return "direct";
  const chain = forwardedFor.split(",").map((part) => part.trim());
  const ip = chain[Math.max(0, chain.length - hops)] ?? "";
  if (!ip) return "direct";
  if (ip.startsWith("::ffff:") && ip.includes(".")) return ip.slice(7);
  return isIPv6(ip) ? `${ipv6Prefix(ip)}::/64` : ip.slice(0, 64);
}

export class LoginLimiter {
  constructor(private readonly db: DatabaseSync) {}

  /** Counts the attempt before the password is checked, so parallel guesses cannot slip past. */
  take(client: string, now = Date.now()): { allowed: boolean; retryAfterMs: number } {
    this.db.prepare("DELETE FROM login_attempts WHERE window_start <= ?").run(now - LOGIN_WINDOW_MS);
    const row = this.db
      .prepare(
        `INSERT INTO login_attempts (client, count, window_start) VALUES (?, 1, ?)
         ON CONFLICT (client) DO UPDATE SET count = count + 1
         RETURNING count, window_start`,
      )
      .get(client, now) as { count: number; window_start: number };
    return {
      allowed: row.count <= LOGIN_LIMIT,
      retryAfterMs: Math.max(0, row.window_start + LOGIN_WINDOW_MS - now),
    };
  }

  clear(client: string): void {
    this.db.prepare("DELETE FROM login_attempts WHERE client = ?").run(client);
  }
}
