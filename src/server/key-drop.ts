import "server-only";
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { db } from "./db";
import { env } from "./env";
import { safeEqual } from "./sessions";

/**
 * One-time HTTPS receiver for the live-os-bridge Archestra key.
 * Armed only while LIVEOS_KEY_DROP_TOKEN_HASH is set in Coolify.
 * The form token is compared by hash; the dropped key is stored once in
 * the persistent database, claimed once by the bridge with its decisions
 * key, then deleted and the receiver stays off. Nothing here logs a value.
 */
export const KEY_DROP_TTL_MS = 60 * 60 * 1000;

export function keyDropArmed(): boolean {
  return Boolean(env().LIVEOS_KEY_DROP_TOKEN_HASH);
}

export function keyDropTokenOk(token: string): boolean {
  const hash = env().LIVEOS_KEY_DROP_TOKEN_HASH;
  if (!hash || token.length < 32 || token.length > 128) return false;
  return safeEqual(createHash("sha256").update(token).digest("hex"), hash);
}

export class KeyDrop {
  constructor(private readonly store: DatabaseSync) {}
  /** True only for the first accepted drop, ever, until re-armed by hand. */
  drop(secret: string, now = Date.now()): boolean {
    if (!/^\S{16,512}$/.test(secret)) return false;
    const done = this.store.prepare("SELECT done_at FROM key_drop_state WHERE id = 1").get();
    if (done) return false;
    const { changes } = this.store
      .prepare("INSERT INTO key_drop (id, secret, created_at) VALUES (1, ?, ?) ON CONFLICT (id) DO NOTHING")
      .run(secret, now);
    return changes === 1;
  }
  waiting(now = Date.now()): boolean {
    const row = this.store.prepare("SELECT created_at FROM key_drop WHERE id = 1").get() as
      | { created_at: number } | undefined;
    return Boolean(row && now - row.created_at < KEY_DROP_TTL_MS);
  }
  /** Hands the key out once, deletes it, and switches the receiver off. */
  claim(now = Date.now()): string | null {
    const row = this.store.prepare("SELECT secret, created_at FROM key_drop WHERE id = 1").get() as
      | { secret: string; created_at: number } | undefined;
    if (!row) return null;
    this.store.exec("BEGIN IMMEDIATE");
    try {
      const { changes } = this.store.prepare("DELETE FROM key_drop WHERE id = 1").run();
      this.store.prepare("INSERT INTO key_drop_state (id, done_at) VALUES (1, ?) ON CONFLICT (id) DO NOTHING").run(now);
      this.store.exec("COMMIT");
      if (changes !== 1 || now - row.created_at >= KEY_DROP_TTL_MS) return null;
      return row.secret;
    } catch {
      this.store.exec("ROLLBACK");
      throw new Error("key drop claim failed");
    }
  }
}

export const keyDrop = () => new KeyDrop(db());
