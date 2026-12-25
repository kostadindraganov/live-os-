/** Node 24. Load only in the existing verified native callback handler, never a model tool. */
import { sign, type KeyObject } from "node:crypto";
import type { ButtonCard, ButtonSurface, CardList } from "../src/lib/approval-buttons.ts";

export type Settings = { origin: string; surface: ButtonSurface; actor: string; chat: string; key: KeyObject };
/** All identities must come from the channel SDK, after it authenticates the native interaction. */
export type Click = { kind: "private_button"; private: true; surface: ButtonSurface; actor: string; chat: string;
  at: number; event: string; message: string; data: string };
export interface PrivateTransport {
  surface: ButtonSurface;
  owner: string;
  chat: string;
  private: true;
  /** Persist the mapping across restarts. Only native buttons on this exact message count. */
  delivered(): Promise<{ id: string; message: string; revision: string; version: string; expiresAt: string; deferred?: boolean; editing?: boolean }[]>;
  /** Render as plain text. Edit the card keyed by Notify id. No text parsing, links or model calls. */
  upsert(card: ButtonCard): Promise<void>;
  /** Disable the buttons, not the entire chat. Keep the local revision if postponed. */
  retire(id: string, why: "finished" | "later" | "disconnected"): Promise<void>;
}
const ident = (s: string) => typeof s === "string" && /^[a-z0-9_:.@-]{1,120}$/i.test(s);
const button = (s: string) => typeof s === "string" && /^os\.[a-zA-Z0-9_-]{43}\.[adl]$/.test(s);

/** One instance per private worker. Use its existing refresh and callback paths; no new timer. */
export function privateButtons(config: Settings, sink: PrivateTransport) {
  const { surface, origin, actor, chat, key } = config;
  if (new URL(origin).origin !== origin || !origin.startsWith("https://") || !["nod", "openmausbot"].includes(surface) ||
      !ident(actor) || !ident(chat) || sink.owner !== actor || sink.chat !== chat || sink.surface !== surface || sink.private !== true ||
      key.type !== "private" || key.asymmetricKeyType !== "ed25519") throw Error("Invalid private button transport");
  async function send(payload: { kind: "sync"; at: number } | Pick<Click, "kind" | "at" | "event" | "data">) {
    const body = JSON.stringify({ surface, origin, actor, chat, private: true, ...payload });
    const proof = sign(null, Buffer.from(`liveos-private-buttons-v1\n${body}`), key).toString("base64url");
    return fetch(`${origin}/api/approval-buttons/${surface}`, { method: "POST", headers: { "Content-Type": "application/json",
      "x-liveos-native-proof": proof }, body, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(20_000) });
  }

  async function sync() {
    const prior = new Map((await sink.delivered()).map((d) => [d.id, d]));
    for (const [id, entry] of prior) if (Date.parse(entry.expiresAt) <= Date.now()) {
      await sink.retire(id, "finished"); prior.delete(id);
    }
    const response = await send({ kind: "sync", at: Date.now() });
    if (!response.ok) throw Error("No confirmed approval list");
    const { cards, retired, linked, complete } = await response.json() as CardList;
    if (!Array.isArray(retired) || retired.some((id) => typeof id !== "string" || !/^notify-[a-z0-9._:-]{1,113}$/i.test(id)) ||
        !Array.isArray(cards) || cards.length > 1000 || new Set(cards.map((c) => c.id)).size !== cards.length ||
        typeof linked !== "boolean" || typeof complete !== "boolean" || (!linked && cards.length) || cards.some((c) =>
          !/^notify-[a-z0-9._:-]{1,113}$/i.test(c.id) || !Number.isFinite(Date.parse(c.expiresAt)) || typeof c.text !== "string" ||
          !Array.isArray(c.buttons) || !c.buttons.every((b) => button(b.data) && b.data.split(".")[1] === c.revision &&
            b.label === ({ a: "Разреши", d: "Откажи", l: "По-късно" } as Record<string, string>)[b.data.slice(-1)]))) {
      throw Error("Invalid approval list");
    }
    const closed = new Set(retired);
    for (const c of cards) {
      if (closed.has(c.id)) continue;
      const old = prior.get(c.id);
      prior.delete(c.id);
      if (old?.deferred && old.revision === c.revision) continue;
      if ((old?.version !== c.version || old.editing) && Date.parse(c.expiresAt) > Date.now()) await sink.upsert(c);
    }
    for (const id of prior.keys()) if (complete || closed.has(id)) await sink.retire(id, linked ? "finished" : "disconnected");
    return linked;
  }

  async function click(e: Click) {
    if (e.kind !== "private_button" || e.surface !== surface || e.actor !== actor || e.private !== true || e.chat !== chat ||
        !ident(e.event) || !e.message || !button(e.data) || !Number.isSafeInteger(e.at) || e.at < Date.now() - 30_000 ||
        e.at > Date.now() + 5000) return "ignored" as const;
    const card = (await sink.delivered()).find((d) => !d.deferred && !d.editing && d.message === e.message && d.revision === e.data.split(".")[1]);
    if (!card) return "ignored" as const;
    const response = await send({ kind: e.kind, event: e.event, data: e.data, at: e.at });
    if (!response.ok) {
      if ([409, 403, 422].includes(response.status)) { await sync(); return "refresh" as const; }
      throw Error("Decision not confirmed; refresh before replying");
    }
    const body = await response.json() as { id: string; result: string };
    if (body.id !== card.id || body.result !== (e.data.endsWith(".l") ? "later" : "written")) throw Error("Unconfirmed button result");
    await sink.retire(card.id, body.result === "later" ? "later" : "finished");
    return body.result as "written" | "later";
  }

  // A list already in flight cannot restore the card after this worker has recorded a click.
  let queue: Promise<unknown> = Promise.resolve();
  function serial<T>(job: () => Promise<T>) {
    const result = queue.then(job, job);
    queue = result.catch(() => undefined);
    return result;
  }
  return { sync: () => serial(sync), click: (e: Click) => serial(() => click(e)) };
}
