/** Approval cards into one private OpenMausBot thread (read-only link surface).
 *
 * Delivery is an OpenMausBot webhook with delivery "post": it appends one message to the bot's own thread, starts no
 * model turn and can do nothing else. No decision is taken here, in the bot, or from chat text; Kostadin decides in his
 * Live OS session, and the existing bridge executes once. A oneshot, see live-os-approval@.service.
 */
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { syncInbox, type PrivateInbox } from "./approval-surfaces.mts";
import { checkService, type Service } from "./repair-board.mts";

export interface MausWorkerConfig { origin: string; owner: string; readKey: string; hook: Service }

/** Resolves only when OpenMausBot confirms this exact delivery as a private post. A repeat of one key is shown once. */
export async function postToMaus(hook: Service, key: string, text: string) {
  const res = await fetch(hook.url, { method: "POST", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(7000),
    headers: { Authorization: `Bearer ${hook.key}`, "Content-Type": "application/json", "Idempotency-Key": key },
    body: JSON.stringify({ text }) });
  if (res.status !== 202) {
    await res.body?.cancel();
    throw Error(`OpenMausBot did not take the card (HTTP ${res.status})`);
  }
  const receipt = await res.json() as Record<string, unknown> | null;
  if (receipt?.accepted !== true || receipt.deliveryId !== key || receipt.ignored) throw Error("OpenMausBot did not confirm the card");
  // Only a room receipt names a thread, and only a webhook that wakes the model names a run ("post" marks a repeated post).
  if (receipt.threadId !== undefined) throw Error("This webhook posts to a room; a private bot thread is required");
  if (receipt.runId !== undefined && receipt.runId !== "post") throw Error("This webhook starts a run; delivery post is required");
}

export function mausInbox(db: DatabaseSync, cfg: MausWorkerConfig): PrivateInbox {
  checkService(cfg.hook);
  // The secret goes in the header. A URL that carries it would end up in logs.
  if (!/^\/hooks\/wh_[A-Za-z0-9_-]+$/.test(new URL(cfg.hook.url).pathname)) throw Error("Webhook address without its secret required");
  if (cfg.hook.key === cfg.readKey) throw Error("Separate keys required");
  db.exec(`PRAGMA busy_timeout = 3000; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;
    CREATE TABLE IF NOT EXISTS maus_cards (id TEXT PRIMARY KEY, round INTEGER NOT NULL, expires_at TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('sending', 'open', 'closed'))) STRICT;`);
  db.prepare("DELETE FROM maus_cards WHERE state = 'closed' AND expires_at < ?").run(new Date(Date.now() - 30 * 86_400_000).toISOString());
  const round = (id: string) => (db.prepare("SELECT round FROM maus_cards WHERE id = ?").get(id) as { round: number }).round;
  const mark = (id: string, state: string) => db.prepare("UPDATE maus_cards SET state = ? WHERE id = ?").run(state, id);
  return {
    owner: cfg.owner, private: true,
    async delivered() {
      return (db.prepare("SELECT id FROM maus_cards WHERE state = 'open'").all() as { id: string }[]).map((r) => r.id);
    },
    async upsert(id, card) {
      // Written first: after a lost answer or a crash the next cycle repeats the same key, and OpenMausBot drops the copy.
      db.prepare(`INSERT INTO maus_cards(id, round, expires_at, state) VALUES (?, 1, ?, 'sending') ON CONFLICT(id) DO UPDATE SET
        round = round + (state = 'closed'), expires_at = excluded.expires_at, state = 'sending'`).run(id, new Date(card.expiresAt).toISOString());
      await postToMaus(cfg.hook, `${id}:${round(id)}:open`,
        `[Live OS] ${card.text}\n${card.url}\nИзтича: ${card.expiresAt}\nРешението е само в Live OS. Тук не се решава нищо.`);
      mark(id, "open");
    },
    async retire(id) {
      await postToMaus(cfg.hook, `${id}:${round(id)}:closed`, `[Live OS] Заявка ${id} вече не чака решение.`);
      mark(id, "closed");
    },
  };
}

export async function runMausWorker(db: DatabaseSync, cfg: MausWorkerConfig) {
  await syncInbox({ origin: cfg.origin, surface: "openmausbot", owner: cfg.owner, read: cfg.readKey }, mausInbox(db, cfg));
}

export function mausWorkerSettings(env: Record<string, string | undefined>,
  read = (p: string) => readFileSync(p, "utf8").trim()) {
  const { APPROVAL_OPENMAUSBOT_ORIGIN: origin = "https://live.kokimoto.net", APPROVAL_OPENMAUSBOT_OWNER: owner,
    APPROVAL_OPENMAUSBOT_HOOK_URL: url, APPROVAL_OPENMAUSBOT_READ_FILE: readFile,
    APPROVAL_OPENMAUSBOT_HOOK_FILE: hookFile, APPROVAL_OPENMAUSBOT_STORE: store } = env;
  if (!owner || !url || !readFile || !hookFile || !store?.startsWith("/"))
    throw Error("Pinned OpenMausBot approval worker configuration required");
  return { store, cfg: { origin, owner, readKey: read(readFile), hook: { url, key: read(hookFile) } } satisfies MausWorkerConfig };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { store, cfg } = mausWorkerSettings(process.env);
  process.umask(0o077);
  const db = new DatabaseSync(store);
  runMausWorker(db, cfg).then(() => db.close(), (error) => {
    console.error("[approval-openmausbot] sync failed:", error instanceof Error ? error.message : "unknown");
    db.close();
    process.exitCode = 1;
  });
}
