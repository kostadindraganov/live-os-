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
    -- A single user's two most recent entrances. No cookie or personal data is persisted here.
    CREATE TABLE IF NOT EXISTS repair_orders (
      incident TEXT PRIMARY KEY, kind TEXT NOT NULL, target TEXT NOT NULL, started INTEGER NOT NULL,
      confirmed INTEGER NOT NULL DEFAULT 0,
      intent TEXT NOT NULL DEFAULT 'fix', ticket TEXT, last_status TEXT
    ) STRICT;
    CREATE TABLE IF NOT EXISTS repair_aliases (
      kind TEXT NOT NULL, target TEXT NOT NULL, incident TEXT NOT NULL REFERENCES repair_orders(incident) ON DELETE CASCADE,
      PRIMARY KEY(kind, target, incident)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS repair_targets ON repair_orders(kind, target, started);
    -- Preferences belong to the signed-in owner across devices; samples and live systems never share switches.
    CREATE TABLE IF NOT EXISTS map_visibility (
      owner TEXT NOT NULL, mode TEXT NOT NULL, node TEXT NOT NULL, visible INTEGER NOT NULL CHECK(visible IN (0,1)),
      PRIMARY KEY(owner, mode, node)
    ) STRICT;
    -- One quiet alarm per part. It always has an end.
    CREATE TABLE IF NOT EXISTS snoozes (
      node TEXT PRIMARY KEY, since TEXT NOT NULL, reason TEXT NOT NULL, until INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS visits (
      mode TEXT PRIMARY KEY,
      previous_at INTEGER,
      opened_at INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS login_attempts (
      client       TEXT PRIMARY KEY,
      count        INTEGER NOT NULL,
      window_start INTEGER NOT NULL
    ) STRICT;
    -- A private button transport is linked only for the lifetime of an owner session.
    CREATE TABLE IF NOT EXISTS approval_links (
      surface TEXT PRIMARY KEY, session_hash TEXT NOT NULL, expires_at INTEGER NOT NULL,
      generation TEXT NOT NULL, binding TEXT NOT NULL
    ) STRICT;
    -- Channel provenance only. No second decision, actor identifiers or material for an executor.
    CREATE TABLE IF NOT EXISTS approval_provenance (
      request_id TEXT PRIMARY KEY, surface TEXT NOT NULL CHECK(surface IN ('nod', 'openmausbot'))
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
    CREATE TRIGGER IF NOT EXISTS decisions_never_go BEFORE DELETE ON approval_decisions
      BEGIN SELECT RAISE(ABORT, 'a decision is written once'); END;
  `);
  // Old orders are already fix requests. Never resend one on upgrade.
  const columns = new Set(db.prepare("PRAGMA table_info(repair_orders)").all().map((row) => row.name));
  if (!columns.has("intent")) db.exec("ALTER TABLE repair_orders ADD COLUMN intent TEXT NOT NULL DEFAULT 'fix'");
  if (!columns.has("ticket")) db.exec("ALTER TABLE repair_orders ADD COLUMN ticket TEXT");
  if (!columns.has("last_status")) db.exec("ALTER TABLE repair_orders ADD COLUMN last_status TEXT");
  // A real write: a read-only volume must fail here, not at the first login.
  db.exec("PRAGMA user_version = 1");
  return db;
}

export function db(): DatabaseSync {
  store.__liveosDb ??= openDb(env().LIVEOS_DB_PATH);
  return store.__liveosDb;
}
