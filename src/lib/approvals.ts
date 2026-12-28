import type { ApprovalRequest } from "./approval-schema";
import type { DataMode, SourceHealth } from "./contract";
import { STALE_AFTER_MS, ageText } from "./state";

/** One request lives 24 hours at most, whatever its sender says. No answer is a refusal. */
export const REQUEST_LIFE_MS = 24 * 60 * 60 * 1000;

export type Decision = "approve" | "deny";

/** Why a request can only be refused from here. */
export type Barrier = "admin" | "secret" | "money" | "deletion" | "access" | "unlisted" | "changed" | "hidden";

export const BARRIER_TEXT: Record<Barrier, string> = {
  admin: "Иска административни права.",
  secret: "Засяга пароли или ключове.",
  money: "Засяга пари.",
  deletion: "Може да изтрие нещо.",
  access: "Иска достъп, който не е четене или запис.",
  unlisted: "Инструментът с този достъп не е в списъка на позволените.",
  changed: "Дошла е с различно съдържание под един и същ номер.",
  hidden: "В текста ѝ има нещо, което прилича на парола или ключ.",
};

/** Long stems are found anywhere, also inside a joined name. Short words must stand alone. */
const FORBIDDEN: [Barrier, stems: string[], words: string[]][] = [
  ["admin", ["admin", "superuser", "permission", "privilege", "impersonat", "админ", "привилег"], ["root", "sudo", "owner", "grant", "role", "roles", "права", "правата", "роля"]],
  ["secret", ["password", "passwd", "secret", "credential", "apikey", "privatekey", "парол", "тайна", "тайни"], ["vault", "token", "tokens", "key", "keys", "env", "сейф", "сейфа", "ключ", "ключа", "ключове", "ключовете"]],
  ["money", ["payment", "purchas", "checkout", "invoice", "billing", "refund", "subscri", "плащ", "плати", "покупк", "фактур", "абонамент"], ["pay", "buy", "order", "transfer", "payout", "купи", "купува", "пари", "парите", "превод"]],
  ["deletion", ["delete", "remove", "destroy", "truncate", "uninstall", "purge", "erase", "изтри", "триене", "премах", "унищож"], ["drop", "wipe", "prune", "rm", "trash", "reset", "трие", "трий", "затрий"]],
];

export function forbiddenIn(...texts: string[]): Barrier | null {
  const text = texts.join(" ").normalize("NFKC")
    .replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2").toLowerCase();
  const words = new Set(text.split(/[^\p{L}\p{N}]+/u));
  const joined = text.replace(/[-_.:/ ]+/g, "");
  for (const [barrier, stems, alone] of FORBIDDEN) {
    if (stems.some((s) => joined.includes(s)) || alone.some((w) => words.has(w))) return barrier;
  }
  return null;
}

/** One permitted pair of exact tool and access, as in the setting LIVEOS_APPROVABLE_TOOLS. */
export const permit = (tool: string, access: string) => `${tool}=${access}`;

/**
 * What may be allowed is only what the server's own list names, tool and access together. Anything else can only be
 * refused. The words are a second lock, over everything he reads: a harmless request that mentions one is refused too.
 */
export function barrierOf(request: Pick<ApprovalRequest, "tool" | "access" | "reason" | "task">, permitted: ReadonlySet<string>): Barrier | null {
  const { tool, access, reason, task } = request;
  return forbiddenIn(tool, access, reason, task.id, task.title)
    ?? (access !== "read" && access !== "write" ? "access" : permitted.has(permit(tool, access)) ? null : "unlisted");
}

export type ApprovalStatus = "pending" | "approved" | "denied" | "expired";

export interface ApprovalView {
  id: string;
  digest: string;
  agent: string;
  tool: string;
  access: string;
  reason: string;
  task: { id: string; title: string };
  requestedAt: string;
  expiresAt: string;
  status: ApprovalStatus;
  decidedAt: string | null;
  barrier: Barrier | null;
}

export interface ApprovalsView {
  mode: DataMode;
  serverNow: string;
  source: SourceHealth;
  items: ApprovalView[];
}

export const STATUS_TEXT: Record<ApprovalStatus, string> = {
  pending: "Чака теб", approved: "Разрешено", denied: "Отказано", expired: "Изтекла, без разрешение",
};
/** A marker on the task title is explicit; text in the reason is not. Presentation only. */
export const isTestApproval = (item: Pick<ApprovalView, "task">) =>
  /^(?:\[(?:test|тест)\]|(?:test|тест)\s*:)/iu.test(item.task.title.trim());

export const accessText = (access: string) => ({ read: "Само четене", write: "Четене и запис" })[access] ?? access;

/** An answer is taken only while the source is there and fresh. Otherwise a change or a conflict could be missed. */
export const canDecide = (source: SourceHealth, now: number) =>
  source.state === "ok" && source.generatedAt !== null && now - Date.parse(source.generatedAt) <= STALE_AFTER_MS;

/** The server says "pending" for the moment it answered. A card may run out while it is on the screen. */
export const isWaiting = (item: ApprovalView, now: number) => item.status === "pending" && Date.parse(item.expiresAt) > now;

export function leftText(iso: string, now: number): string {
  const left = Date.parse(iso) - now;
  return left < 60_000 ? "под минута" : ageText(new Date(now - left).toISOString(), now).replace("преди", "още");
}
