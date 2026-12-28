/** What runs out: by date, by amount, or both. A row without a check is a row that says so. */
/** Retired source rows must not return on the next facts refresh. */
export function retiredSupply(id: string, label: string) {
  const key = id.toLowerCase().replace(/[^a-z0-9]/g, "");
  return ["bonushyperagent", "hyperagentbonus", "subscriptionyoutubepremium", "subscriptionyoutube", "youtubepremium"].includes(key)
    || /^(?:hyperagent\s+(?:бонус|bonus)|youtube\s+premium)$/iu.test(label.trim());
}

export const SUPPLY_KINDS = ["bonus", "credits", "quota", "subscription", "certificate"] as const;
export type SupplyKind = (typeof SUPPLY_KINDS)[number];
export interface Supply {
  id: string;
  kind: SupplyKind;
  label: string;
  /** The date of the end, or of the next renewal when `renews`. */
  expiresAt?: string;
  renews?: boolean;
  left?: number;
  total?: number;
  unit?: string;
  /** For something that may only be used free. "paid" is a problem by itself. */
  tier?: "free" | "paid";
  /** When this was really looked at. Without it nothing here may be claimed. */
  checkedAt?: string;
  source: string;
  /** Why there is no value. */
  unread?: string;
}
export interface Supplies {
  rows: Supply[];
  /** Rows that did not match the contract. */
  rejected: number;
  file: "ok" | "missing" | "unreadable";
}

export const SUPPLY_LABEL: Record<SupplyKind, string> = {
  bonus: "Бонуси", credits: "Кредити", quota: "Безплатни квоти", subscription: "Абонаменти", certificate: "Сертификати",
};
const DAY = 86_400_000;
/** A daily balance is only last known after 24h. A fixed date retains its own deadline. */
const OLD_AFTER = DAY;
const SOON: Record<SupplyKind, number> = { bonus: 14, credits: 14, quota: 14, subscription: 7, certificate: 14 };
/** Dates are dates in Sofia, not 24-hour steps: a deadline tomorrow at midnight is not "today". */
const sofiaDay = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Sofia", year: "numeric", month: "2-digit", day: "2-digit" });

const number = new Intl.NumberFormat("bg-BG", { maximumFractionDigits: 1, useGrouping: "always" });
export const amount = (n: number) => n >= 1_000_000 ? `${number.format(n / 1_000_000)} млн.` : number.format(n);
const daysText = (days: number) => days === 1 ? "1 ден" : `${days} дни`;

export type Tone = "problem" | "soon" | "fine" | "unread";
export interface Judged { supply: Supply; tone: Tone; text: string; old: boolean; days: number | null }

/** One sentence for one row. Nothing is said about an amount that was looked at long ago, only what it was then. */
export function judge(supply: Supply, now: number): Judged {
  const age = now - Date.parse(supply.checkedAt ?? "");
  const old = !Number.isFinite(age) || age < 0 || age >= OLD_AFTER;
  const end = supply.expiresAt ? Date.parse(supply.expiresAt) : NaN;
  const raw = Number.isFinite(end) ? Math.floor((end - now) / DAY) : null;
  // A deadline later than now but on the next Sofia calendar day is not "today": the row and the date in
  // its details have to name the same day (QA #254).
  const days = raw === 0 && end > now && sofiaDay.format(now) !== sofiaDay.format(end) ? 1 : raw;
  const say = (tone: Tone, text: string): Judged => ({ supply, tone, text, old, days });
  if (!supply.checkedAt || (days === null && supply.left === undefined && !supply.tier)) return say("unread", supply.unread ?? "Не се чете");

  if (supply.tier === "paid") return say("problem", old ? "При последната проверка достъпът беше платен" : "Включен е платен достъп");
  if (days !== null && days < 0) return say("problem", supply.renews && supply.kind === "subscription" ? "Датата за подновяване мина" : "Изтече");
  if (!old && supply.left === 0) return say("problem", "Свърши");

  const until = days === null ? null
    : supply.kind === "certificate" ? `${days < 14 ? "Не се е подновил. " : ""}Валиден още ${daysText(Math.max(days, 0))}`
    : supply.renews ? days === 0 ? "Подновява се днес" : `Подновява се след ${daysText(days)}`
    : days === 0 ? "Изтича днес" : `Остават ${daysText(days)}`;
  const left = supply.left === undefined ? null
    : `${old ? "Последно известно" : "Остават"} ${amount(supply.left)}${supply.total ? ` от ${amount(supply.total)}` : ""}${supply.unit ? ` ${supply.unit}` : ""}`;
  const low = !old && supply.left !== undefined && !!supply.total && supply.left <= supply.total * 0.1;
  const near = days !== null && days <= SOON[supply.kind];
  const text = [low && !near ? left : until, low && !near ? until : left].filter(Boolean).join(". ") || "Само безплатно";
  if (supply.kind === "certificate" && days !== null && days <= 2) return say("problem", text);
  if (near || low) return say("soon", text);
  return old && (days === null || supply.left !== undefined || supply.tier !== undefined) ? say("unread", text) : say("fine", text);
}

const RANK: Record<Tone, number> = { problem: 0, soon: 1, fine: 2, unread: 3 };
export function judgeAll(supplies: Supplies | null | undefined, now: number): { rows: Judged[]; missing: SupplyKind[] } {
  // Kostadin, 2026-12-26: certificate validity is not shown in „Срокове и запаси“.
  // The collector still reads it; it just never reaches the panel or the line under the map.
  const shown = SUPPLY_KINDS.filter((kind) => kind !== "certificate");
  const rows = (supplies?.rows ?? []).filter((s) => s.kind !== "certificate").map((s) => judge(s, now))
    .sort((a, b) => RANK[a.tone] - RANK[b.tone] || (a.days ?? Infinity) - (b.days ?? Infinity) || a.supply.label.localeCompare(b.supply.label, "bg"));
  // A kind that nobody reports is said out loud. Otherwise an empty place would read as "nothing runs out".
  return { rows, missing: shown.filter((kind) => !rows.some((r) => r.supply.kind === kind)) };
}
