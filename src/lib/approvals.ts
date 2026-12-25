import type { ApprovalRequest } from "./approval-schema";
import type { DataMode, SourceHealth } from "./contract";
import { ageText } from "./state";

/** One request lives 24 hours at most, whatever its sender says. No answer is a refusal. */
export const REQUEST_LIFE_MS = 24 * 60 * 60 * 1000;

export type Decision = "approve" | "deny";

/** Why a request can only be refused from here. */
export type Barrier = "admin" | "secret" | "money" | "deletion" | "access" | "changed" | "hidden";

export const BARRIER_TEXT: Record<Barrier, string> = {
  admin: "Иска административни права.",
  secret: "Засяга пароли или ключове.",
  money: "Засяга пари.",
  deletion: "Може да изтрие нещо.",
  access: "Иска достъп, който не е четене или запис.",
  changed: "Съдържанието ѝ е сменено, след като дойде.",
  hidden: "В текста ѝ има нещо, което прилича на парола или ключ.",
};

/** Long stems are found anywhere, also inside a joined name. Short words must stand alone. */
const FORBIDDEN: [Barrier, stems: string[], words: string[]][] = [
  ["admin", ["admin", "superuser", "permission", "privilege", "impersonat", "админ", "привилег"], ["root", "sudo", "owner", "grant", "role", "roles", "права", "правата", "роля"]],
  ["secret", ["password", "passwd", "secret", "credential", "apikey", "privatekey", "парол", "тайна", "тайни"], ["vault", "token", "tokens", "key", "keys", "env", "сейф", "сейфа", "ключ", "ключа", "ключове", "ключовете"]],
  ["money", ["payment", "purchas", "checkout", "invoice", "billing", "refund", "subscri", "плащ", "плати", "покупк", "фактур", "абонамент"], ["pay", "buy", "order", "transfer", "payout", "купи", "купува", "пари", "парите", "превод"]],
  ["deletion", ["delete", "remove", "destroy", "truncate", "uninstall", "purge", "erase", "изтри", "триене", "премах", "унищож"], ["drop", "wipe", "prune", "rm", "trash", "reset", "трие", "трий", "затрий"]],
];

/** Fail closed: a harmless request that only mentions such a word is refused here too, and handled elsewhere. */
export function barrierOf(request: Pick<ApprovalRequest, "tool" | "access" | "reason">): Barrier | null {
  const text = [request.tool, request.access, request.reason].join(" ").normalize("NFKC")
    .replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2").toLowerCase();
  const words = new Set(text.split(/[^\p{L}\p{N}]+/u));
  const joined = text.replace(/[-_.:/ ]+/g, "");
  for (const [barrier, stems, alone] of FORBIDDEN) {
    if (stems.some((s) => joined.includes(s)) || alone.some((w) => words.has(w))) return barrier;
  }
  return request.access === "read" || request.access === "write" ? null : "access";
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
export const accessText = (access: string) => ({ read: "Само четене", write: "Четене и запис" })[access] ?? access;

/** The server says "pending" for the moment it answered. A card may run out while it is on the screen. */
export const isWaiting = (item: ApprovalView, now: number) => item.status === "pending" && Date.parse(item.expiresAt) > now;

export function leftText(iso: string, now: number): string {
  const left = Date.parse(iso) - now;
  return left < 60_000 ? "под минута" : ageText(new Date(now - left).toISOString(), now).replace("преди", "още");
}
