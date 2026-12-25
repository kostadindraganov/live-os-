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
    CREATE TABLE IF NOT EXISTS approval_requests (
      id           TEXT PRIMARY KEY,
      digest       TEXT NOT NULL,
      request      TEXT NOT NULL,
      requested_at INTEGER NOT NULL,
      expires_at   INTEGER NOT NULL,
      changed      INTEGER NOT NULL DEFAULT 0
    ) STRICT;
    -- Ids that came once in a form nobody could read. Nothing of the content is kept.
    CREATE TABLE IF NOT EXISTS approval_unreadable (
      id      TEXT PRIMARY KEY,
      seen_at INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS approval_decisions (
      request_id TEXT PRIMARY KEY,
      decision   TEXT NOT NULL CHECK (decision IN ('approve', 'deny')),
      decided_at INTEGER NOT NULL,
      token      TEXT NOT NULL
    ) STRICT;
    CREATE TRIGGER IF NOT EXISTS decisions_never_change BEFORE UPDATE ON approval_decisions
      BEGIN SELECT RAISE(ABORT, 'a decision is written once'); END;
    CREATE TABLE IF NOT EXISTS key_drop (
      id         INTEGER PRIMARY KEY CHECK (id = 1),
      secret     TEXT NOT NULL,
      created_at INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS key_drop_state (
      id      INTEGER PRIMARY KEY CHECK (id = 1),
      done_at INTEGER NOT NULL
    ) STRICT;
    CREATE TRIGGER IF NOT EXISTS decisions_never_go BEFORE DELETE ON approval_decisions
      BEGIN SELECT RAISE(ABORT, 'a decision is written once'); END;
  `);
  // A real write: a read-only volume must fail here, not at the first login.
  db.exec("PRAGMA user_version = 1");
  return db;
}

export function db(): DatabaseSync {
  store.__liveosDb ??= openDb(env().LIVEOS_DB_PATH);
  return store.__liveosDb;
}
