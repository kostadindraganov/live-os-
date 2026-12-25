import "server-only";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { env } from "./env";

const store = globalThis as unknown as { __liveosDb?: DatabaseSync };

export function openDb(path: string): DatabaseSync {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 3000;
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash   TEXT PRIMARY KEY,
      created_at   INTEGER NOT NULL,
      last_seen_at INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS login_attempts (
      client       TEXT PRIMARY KEY,
      count        INTEGER NOT NULL,
      window_start INTEGER NOT NULL
    ) STRICT;
  `);
  // A real write: a read-only volume must fail here, not at the first login.
  db.exec("PRAGMA user_version = 1");
  return db;
}

export function db(): DatabaseSync {
  store.__liveosDb ??= openDb(env().LIVEOS_DB_PATH);
  return store.__liveosDb;
}
