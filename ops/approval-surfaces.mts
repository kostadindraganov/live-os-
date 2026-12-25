/** Import in a bot's existing private delivery worker. No approval or tool credentials. */
import { isSurface, type Surface } from "../src/lib/inbox.ts";

export interface PrivateInbox {
  /** The host binds this sink to the verified owner's private conversation, not an inbound message. */
  owner: string;
  private: boolean;
  /** IDs previously delivered by this surface. Persist across restarts. */
  delivered(): Promise<string[]>;
  /** Edit the existing card or create it once by id; never turn it into an execution action. */
  upsert(id: string, card: { text: string; url: string; expiresAt: string }): Promise<void>;
  /** Retire the actions on this card, not the channel or message history. */
  retire(id: string): Promise<void>;
}

export async function syncInbox(config: { origin: string; surface: Surface; owner: string; read: string }, sink: PrivateInbox) {
  const { origin, surface, owner, read } = config;
  if (!owner || owner !== sink.owner || !sink.private || !isSurface(surface) || read.length < 32 ||
      new URL(origin).protocol !== "https:" || new URL(origin).origin !== origin) throw Error("Invalid private inbox configuration");
  const r = await fetch(`${origin}/api/approval-inbox/${surface}`, {
    headers: { Authorization: `Bearer ${read}` }, signal: AbortSignal.timeout(7000), redirect: "error", cache: "no-store",
  });
  if (!r.ok) throw Error("No confirmed pending list");
  const data = await r.json() as { pending: { id: string; expiresAt: string }[]; complete: boolean };
  if (!Array.isArray(data.pending) || data.pending.length > 1000 || data.pending.some((i) => !i || typeof i.id !== "string" ||
    !/^[a-z0-9][a-z0-9._:-]{7,119}$/i.test(i.id) || !Number.isFinite(Date.parse(i.expiresAt)))) throw Error("Unreadable pending list");
  const known = new Set(await sink.delivered());
  const pending = new Map(data.pending.map((p) => [p.id, p.expiresAt]));
  for (const [id, expiresAt] of pending) {
    if (known.has(id)) continue;
    await sink.upsert(id, { text: "Заявка за решение · Разреши, Откажи или По-късно в Live OS", expiresAt,
      url: `${origin}/inbox/${surface}?request=${encodeURIComponent(id)}` });
  }
  if (data.complete === true) for (const id of known) if (!pending.has(id)) await sink.retire(id);
}
