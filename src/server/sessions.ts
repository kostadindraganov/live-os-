import "server-only";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

export const SESSION_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
export const SESSION_IDLE_MS = 24 * 60 * 60 * 1000;
const TOUCH_EVERY_MS = 60 * 1000;

const digest = (value: string) => createHash("sha256").update(value).digest();

export function safeEqual(a: string, b: string): boolean {
  return timingSafeEqual(digest(a), digest(b));
}

/**
 * Server-side sessions. The cookie holds a random token and the database holds
 * only its HMAC, keyed by the password. So a copied database opens nothing, a
 * signed-out session is dead at once, and a new password ends every session.
 */
export class Sessions {
  constructor(
    private readonly db: DatabaseSync,
    private readonly password: string,
  ) {}

  private mac(purpose: string, token: string): string {
    return createHmac("sha256", this.password).update(`${purpose}:${token}`).digest("hex");
  }

  create(now = Date.now()): string {
    this.db
      .prepare("DELETE FROM sessions WHERE created_at <= ? OR last_seen_at <= ?")
      .run(now - SESSION_MAX_AGE_MS, now - SESSION_IDLE_MS);
    const token = randomBytes(32).toString("base64url");
    this.db
      .prepare("INSERT INTO sessions (token_hash, created_at, last_seen_at) VALUES (?, ?, ?)")
      .run(this.mac("session", token), now, now);
    return token;
  }

  verify(token: string | undefined, now = Date.now()): boolean {
    if (!token || token.length > 128) return false;
    const hash = this.mac("session", token);
    const row = this.db
      .prepare("SELECT created_at, last_seen_at FROM sessions WHERE token_hash = ?")
      .get(hash) as { created_at: number; last_seen_at: number } | undefined;
    if (!row) return false;
    if (now - row.created_at >= SESSION_MAX_AGE_MS || now - row.last_seen_at >= SESSION_IDLE_MS) {
      this.db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(hash);
      return false;
    }
    if (now - row.last_seen_at >= TOUCH_EVERY_MS) {
      this.db.prepare("UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?").run(now, hash);
    }
    return true;
  }

  destroy(token: string): void {
    this.db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(this.mac("session", token));
  }

  csrfToken(token: string): string {
    return this.mac("csrf", token);
  }

  checkCsrf(token: string, given: string | null): boolean {
    return given !== null && safeEqual(given, this.csrfToken(token));
  }
}
