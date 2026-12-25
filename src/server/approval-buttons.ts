import "server-only";
import { createHash, createPublicKey, verify } from "node:crypto";
import { z } from "zod";
import { BUTTON_SURFACES, type Button, type CardList, type LinkState } from "@/lib/approval-buttons";
import { type ApprovalView, BARRIER_TEXT, accessText, canDecide, isWaiting } from "@/lib/approvals";
import { STALE_AFTER_MS } from "@/lib/state";
import { approvalBook, decideApproval, getApprovals } from "./approvals";
import { sessions } from "./auth";
import { currentWork, getVisitFeed } from "./data";
import { env } from "./env";
import { readSigningKey } from "./signer";
import type { Work } from "./work";

const ID = z.string().regex(/^[a-z0-9_:.@-]{1,120}$/i);
const scope = z.object({ surface: z.enum(BUTTON_SURFACES), origin: z.string().max(256), actor: ID, chat: ID,
  private: z.literal(true), at: z.number().int().positive() });
const envelope = z.discriminatedUnion("kind", [scope.extend({ kind: z.literal("sync") }).strict(),
  scope.extend({ kind: z.literal("private_button"), data: z.string().regex(/^os\.[a-zA-Z0-9_-]{43}\.[adl]$/), event: ID }).strict()]);
type Envelope = z.output<typeof envelope>;
const hash = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("base64url");
const current = (at: number, now: number) => at >= now - 30_000 && at <= now + 5000;
const label = (text: string) => text.replace(/\n/g, " · ");
const publicPart = (key: ReturnType<typeof createPublicKey>) => key.export({ type: "spki", format: "der" }).toString("base64");

/** Each isolated callback adapter has a distinct verification key. Read keys have no role here. */
export function transport(name: string) {
  const surface = BUTTON_SURFACES.find((s) => s === name);
  const { LIVEOS_DATA_MODE, LIVEOS_ORIGIN: origin, LIVEOS_SIGNING_KEY: signer } = env();
  if (!surface || LIVEOS_DATA_MODE !== "live" || !signer || !approvalBook()) return null;
  const prefix = `LIVEOS_BUTTON_${surface.toUpperCase()}`;
  const actor = process.env[`${prefix}_OWNER`];
  const chat = process.env[`${prefix}_CHAT`];
  const encoded = process.env[`${prefix}_PUBLIC`];
  if (!encoded || !actor || !chat || !ID.safeParse(actor).success || !ID.safeParse(chat).success) return null;
  try {
    const key = createPublicKey({ key: Buffer.from(encoded, "base64"), format: "der", type: "spki" });
    if (key.asymmetricKeyType !== "ed25519" || publicPart(key) !== encoded ||
        publicPart(createPublicKey(readSigningKey(signer))) === encoded ||
        BUTTON_SURFACES.some((s) => s !== surface && process.env[`LIVEOS_BUTTON_${s.toUpperCase()}_PUBLIC`] === encoded)) return null;
    return { surface, origin, actor, chat, key, binding: hash([surface, origin, actor, chat, encoded]) };
  } catch { return null; }
}
type Transport = NonNullable<ReturnType<typeof transport>>;
const link = (t: Transport, now = Date.now()) => sessions().linkedButtons(t.surface, t.binding, now);
export function linkState(t: Transport): LinkState { return { surface: t.surface, expiresAt: link(t)?.expiresAt ?? null }; }

export function authenticate(t: Transport, raw: string, signature: string | null): Envelope | null {
  if (!signature || !/^[A-Za-z0-9_-]{86}$/.test(signature) ||
      !verify(null, Buffer.from(`liveos-private-buttons-v1\n${raw}`), t.key, Buffer.from(signature, "base64url"))) return null;
  try {
    const parsed = envelope.safeParse(JSON.parse(raw));
    if (!parsed.success) return null;
    const e = parsed.data;
    return e.surface === t.surface && e.origin === t.origin && e.actor === t.actor && e.chat === t.chat && current(e.at, Date.now()) ? e : null;
  } catch { return null; }
}

/** A fresh, unambiguous active board task, never a lifecycle inferred from chat text. */
export function activeTask(work: Work, item: Pick<ApprovalView, "task">, now: number) {
  if (!work || work.origin !== "board" || work.partial || !/^#?\d{1,9}$/.test(item.task.id)) return false;
  const age = now - Date.parse(work.generatedAt);
  if (!(age >= -2000 && age <= STALE_AFTER_MS)) return false;
  const matches = work.tasks.filter((t) => t.id.replace(/^#/, "") === item.task.id.replace(/^#/, ""));
  const row = matches[0];
  return matches.length === 1 && !!row && !row.completedAt && !!row.lastActivityAt && row.title === item.task.title &&
    ["in_progress", "in_review", "blocked", "waiting"].includes(row.status);
}
function revision(t: Transport, generation: string, i: ApprovalView) {
  // Eligibility changes the displayed buttons, not the request to which Deny and Later apply.
  return hash([t.binding, generation, i.id, i.digest]);
}
const data = (rev: string, code: string) => `os.${rev}.${code}`;
function textOf(i: ApprovalView, enabled: boolean) {
  return [`Заявка ${i.id}`, `Агент: ${label(i.agent)}`, `Инструмент: ${i.tool} · ${label(accessText(i.access))}`,
    `Задача ${i.task.id}: ${label(i.task.title)}`, `Причина: ${label(i.reason)}`, `Срок: ${i.expiresAt}`,
    i.barrier ? BARRIER_TEXT[i.barrier] : !enabled ? "Няма потвърждение за активна задача или актуална заявка." : "Само за тази задача."].join("\n");
}
const usable = (i: ApprovalView, work: Work, now: number) => !i.barrier && activeTask(work, i, now) &&
  approvalBook()?.contains(i.id, i.digest) === true;

/** Sync and decisions use the same list as Live OS. No signed execution data is returned to the adapter. */
export async function handleButtons(t: Transport, event: Envelope) {
  const sync = event.kind === "sync";
  const inactive = () => sync ? { status: 200, body: { linked: false, cards: [], retired: [], complete: true } }
    : { status: 403, body: { error: "unlinked" } };
  const before = link(t);
  if (!before) return inactive();
  const [view] = await Promise.all([getApprovals(), getVisitFeed(!sync)]);
  const feed = currentWork();
  const now = Date.now();
  if (link(t, now)?.generation !== before.generation || !current(event.at, now)) return inactive();
  if (!canDecide(view.source, now)) return { status: 503, body: { error: "unavailable" } };
  const work = canDecide(feed.source, now) ? feed.work : null;
  const pending = view.items.filter((i) => i.id.startsWith("notify-") && isWaiting(i, now));
  if (event.kind === "sync") {
    const cards = pending.slice(0, 1000).map((i) => {
      const enabled = usable(i, work, now);
      const rev = revision(t, before.generation, i);
      const buttons: Button[] = [{ label: "Откажи", data: data(rev, "d") }, { label: "По-късно", data: data(rev, "l") }];
      if (enabled) buttons.unshift({ label: "Разреши", data: data(rev, "a") });
      return { id: i.id, expiresAt: i.expiresAt, text: textOf(i, enabled), revision: rev, version: hash([rev, enabled, i.barrier]), buttons };
    });
    return { status: 200, body: { cards, retired: approvalBook()!.resolvedCards(now), linked: true, complete: pending.length <= 1000 && view.source.rejected === 0 } satisfies CardList };
  }
  const code = event.data.slice(-1);
  for (const item of pending) {
    const enabled = usable(item, work, now);
    const rev = revision(t, before.generation, item);
    if (event.data !== data(rev, code)) continue;
    if (code === "l") return { status: 200, body: { id: item.id, result: "later" } };
    if (code === "a" && !enabled) return { status: 422, body: { error: "not_allowed" } };
    const result = await decideApproval(item.id, code === "a" ? "approve" : "deny", item.digest, {
      surface: t.surface, valid: (at) => {
        const latest = currentWork();
        return current(event.at, at) && link(t, at)?.generation === before.generation &&
          (code !== "a" || (canDecide(latest.source, at) && activeTask(latest.work, item, at)));
      },
    });
    if (result === "written") return { status: 200, body: { id: item.id, result } };
    return { status: result === "source_unavailable" ? 503 : result === "not_allowed" ? 422 : 409, body: { error: result } };
  }
  return { status: 409, body: { error: "refresh" } };
}
