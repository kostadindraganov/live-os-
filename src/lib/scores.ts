/** A client selects only which bots to show, never their ratings or the audit date. */
export const CORE = ["system", "brain", "agents"] as const;
export const BOTS = ["jarvis", "nod", "openmausbot", "qm"] as const;
export type ScoreId = (typeof CORE)[number] | (typeof BOTS)[number];
export const LABELS: Record<ScoreId, string> = {
  system: "Система", brain: "Brain", agents: "Агенти", jarvis: "Jarvis", nod: "Nod", openmausbot: "OpenMausBot", qm: "QM",
};
export const visibleScores = (mask: number) => [...CORE, ...BOTS.filter((_, i) => mask & (1 << i))];
export interface Rating {
  score: number;
  scriptScore?: number;
  ceiling?: number;
  basis?: string;
  factors?: { label: string; score: number }[];
}
export interface Audit {
  auditedAt: string;
  partial: boolean;
  staleAfterHours: 96 | 264;
  cadenceVerified: boolean;
  scores: Partial<Record<ScoreId, Rating>>;
  agents: (Rating & { nodeId: string })[];
}
const date = new Intl.DateTimeFormat("bg-BG", { timeZone: "Europe/Sofia", day: "2-digit", month: "2-digit", year: "numeric" });
export const auditDate = (iso: string) => date.format(Date.parse(iso)).replace(/\s*г\.$/, "");
export function auditAge(iso: string, now: number): string | null {
  const hours = Math.floor((now - Date.parse(iso)) / 3_600_000);
  if (!Number.isFinite(hours) || hours < 24) return null;
  return hours < 48 ? `преди ${hours} часа` : `преди ${Math.floor(hours / 24)} дни`;
}
export const oldAudit = (audit: Audit | null | undefined, now: number) =>
  !!audit && now - Date.parse(audit.auditedAt) > audit.staleAfterHours * 3600_000;
/** Kostadin's scale: under 5 red, from 5 yellow, from 7 to 8 it turns into green, from 8 green. */
export const tone = (n: number) => n < 5 ? "low" : n < 7 ? "mid" : n < 8 ? "near" : "high";
export const points = (n: number) => String(n).replace(".", ",");
