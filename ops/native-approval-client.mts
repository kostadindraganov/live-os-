/** Durable glue between a verified native chat SDK and the existing inbox cycle. No listener or schedule. */
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { ButtonCard } from "../src/lib/approval-buttons.ts";
import { privateButtons, type Click, type Settings } from "./private-buttons.mts";

/** The host owns the private conversation. It must edit/upsert by Notify id, never send through a model. */
export interface NativeChat {
  surface: Settings["surface"];
  owner: string;
  chat: string;
  private: true;
  render(card: ButtonCard, priorMessage?: string): Promise<string>;
  /** Resolve by Notify id even if the process stopped before it could remember the message handle. */
  disable(id: string, why: "finished" | "later" | "disconnected", message?: string): Promise<void>;
}
interface Copy { id: string; message: string | null; revision: string; version: string; expiresAt: string; deferred: number; editing: number }

export function nativeApprovalClient(settings: Settings, host: NativeChat, file: string) {
  if (!file || host.surface !== settings.surface || host.owner !== settings.actor || host.chat !== settings.chat || host.private !== true) {
    throw Error("No bound private chat");
  }
  // A dedicated local file in this private worker; no actor identities, rendered text or decisions in the cache.
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA busy_timeout=3000;
    CREATE TABLE IF NOT EXISTS button_copies (
      scope TEXT NOT NULL, id TEXT NOT NULL, message TEXT, revision TEXT NOT NULL, version TEXT NOT NULL,
      expiresAt TEXT NOT NULL, deferred INTEGER NOT NULL, editing INTEGER NOT NULL,
      PRIMARY KEY(scope, id), UNIQUE(scope, message)
    ) STRICT;`);
  const { surface } = settings;
  const scope = createHash("sha256").update(JSON.stringify([settings.origin, surface, settings.actor, settings.chat])).digest("hex");
  const copies = () => db.prepare("SELECT * FROM button_copies WHERE scope = ?").all(scope) as unknown as Copy[];
  const message = (id: string) => db.prepare("SELECT message FROM button_copies WHERE scope=? AND id=?").get(scope, id)?.message as string | undefined;
  const inbox = privateButtons(settings, {
    surface, owner: host.owner, chat: host.chat, private: host.private,
    delivered: async () => copies().map((row) => ({ ...row, message: row.message ?? "", editing: !!row.editing, deferred: !!row.deferred })),
    async upsert(card) {
      // Write ahead of the remote edit. A restart reconciles an unacknowledged render by Notify id.
      db.prepare(`INSERT INTO button_copies(scope,id,revision,version,expiresAt,deferred,editing) VALUES (?,?,?,?,?,0,1)
        ON CONFLICT(scope, id) DO UPDATE SET revision=excluded.revision, version=excluded.version,
          expiresAt=excluded.expiresAt, deferred=0, editing=1`).run(scope,card.id,card.revision,card.version,card.expiresAt);
      const handle = await host.render(card, message(card.id) ?? undefined);
      if (typeof handle !== "string" || !handle || handle.length > 255) throw Error("Card not confirmed");
      db.prepare("UPDATE button_copies SET message=?, editing=0 WHERE scope=? AND id=? AND version=?")
        .run(handle,scope,card.id,card.version);
    },
    async retire(id, why) {
      const handle = message(id);
      await host.disable(id,why,handle ?? undefined);
      if (why === "later") db.prepare("UPDATE button_copies SET deferred=1 WHERE scope=? AND id=?").run(scope,id);
      else db.prepare("DELETE FROM button_copies WHERE scope=? AND id=?").run(scope,id);
    },
  });
  return {
    sync: inbox.sync,
    onVerifiedButton: (press: Click) => inbox.click(press),
    close: () => db.close(),
  };
}
