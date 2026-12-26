/** Approval cards into one dedicated Nod bot thread (read-only link surface).
 *
 * This is the ops/approval-surfaces.mts sink for Nod: it only delivers the
 * pending-request card with its protected Live OS link. No decision is taken
 * here, in the bot, or from chat text; Kostadin decides in his Live OS
 * session, and the existing bridge executes once. The bot holds no tools.
 * Runs as a oneshot on the existing approvals-bridge cadence.
 */
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { callEach } from "../collector/readers.mts";
import { syncInbox, type PrivateInbox } from "./approval-surfaces.mts";
import { checkService, type Service } from "./repair-board.mts";

export interface NodWorkerConfig {
  origin: string; owner: string; readKey: string; botId: string; gateway: Service;
}
type Send = (text: string) => Promise<void>;

export function nodInbox(db: DatabaseSync, cfg: NodWorkerConfig, send?: Send): PrivateInbox {
  checkService(cfg.gateway);
  if (!/^[a-z0-9-]{8,64}$/i.test(cfg.botId)) throw Error("Pinned Nod bot required");
  db.exec(`PRAGMA busy_timeout = 3000; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;
    CREATE TABLE IF NOT EXISTS delivered_cards (id TEXT PRIMARY KEY, expires_at TEXT NOT NULL) STRICT;`);
  const deliver: Send = send ?? (async (text) => {
    const [result] = await callEach(cfg.gateway,
      [{ name: "nod_control__send_message", args: { bot_id: cfg.botId, text } }]);
    if (result instanceof Error) throw result;
  });
  return {
    owner: cfg.owner, private: true,
    async delivered() {
      return (db.prepare("SELECT id FROM delivered_cards").all() as { id: string }[]).map((r) => r.id);
    },
    async upsert(id, card) {
      // Record only after Nod confirmed the message; a failed send retries next cycle.
      await deliver(`[Live OS] ${card.text}\n${card.url}\nИзтича: ${card.expiresAt}\nРешението е само в Live OS. Тук не се решава нищо.`);
      db.prepare("INSERT INTO delivered_cards(id, expires_at) VALUES (?, ?) ON CONFLICT(id) DO NOTHING")
        .run(id, card.expiresAt);
    },
    async retire(id) {
      await deliver("[Live OS] Заявката вече не чака решение. Картата е затворена.");
      db.prepare("DELETE FROM delivered_cards WHERE id=?").run(id);
    },
  };
}

export async function runNodWorker(db: DatabaseSync, cfg: NodWorkerConfig, send?: Send) {
  await syncInbox({ origin: cfg.origin, surface: "nod", owner: cfg.owner, read: cfg.readKey },
    nodInbox(db, cfg, send));
}

export function nodWorkerSettings(env: Record<string, string | undefined>,
  read = (p: string) => readFileSync(p, "utf8").trim()) {
  const { APPROVAL_NOD_ORIGIN: origin = "https://live.kokimoto.net",
    APPROVAL_NOD_OWNER: owner, APPROVAL_NOD_BOT_ID: botId,
    APPROVAL_NOD_GATEWAY_URL: url, APPROVAL_NOD_READ_FILE: readFile,
    APPROVAL_NOD_GATEWAY_FILE: gatewayFile, APPROVAL_NOD_STORE: store } = env;
  if (!owner || !botId || !url || !readFile || !gatewayFile || !store?.startsWith("/"))
    throw Error("Pinned Nod approval worker configuration required");
  return { store, cfg: { origin, owner, botId, readKey: read(readFile),
    gateway: { url, key: read(gatewayFile) } } satisfies NodWorkerConfig };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const cfg = nodWorkerSettings(process.env);
  process.umask(0o077);
  const db = new DatabaseSync(cfg.store);
  runNodWorker(db, cfg.cfg).then(() => db.close(), (error) => {
    console.error("[approval-nod] sync failed:", error instanceof Error ? error.message : "unknown");
    db.close();
    process.exitCode = 1;
  });
}
