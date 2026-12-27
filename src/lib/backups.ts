export interface Backup { nodeId: string; kind: "file" | "machine"; at: string; where: string; sizeBytes?: number; checkedAt: string; source: string }
/** A real try to get something back from a backup. */
export interface Restore { nodeId: string; testedAt: string; ok: boolean; note?: string; source: string }
export interface Backups {
  machine: "ok" | "partial" | "off" | "denied" | "unreachable" | "unreadable";
  file: "ok" | "missing" | "unreadable";
  rows: Backup[];
  restores: Restore[];
  /** Systems whose guest in Proxmox is known. For the others Proxmox cannot say "none". */
  covered: string[];
}
/** Keep file and machine backups distinct. */
export const BACKUP_LABEL = { file: "Файлов архив", machine: "Архив на машина" };

const number = new Intl.NumberFormat("bg-BG", { maximumFractionDigits: 1, useGrouping: "always" });
export function sizeText(bytes: number): string {
  const [value, unit] = bytes >= 1e12 ? [bytes / 1e12, "TB"] : bytes >= 1e9 ? [bytes / 1e9, "GB"] : bytes >= 1e6 ? [bytes / 1e6, "MB"] : [bytes / 1e3, "KB"];
  return `${number.format(value)} ${unit}`;
}

export type Answer = "tested" | "untested" | "failed" | "none" | "unknown";
export interface Way { answer: Answer; text: string; backups: Backup[]; restore?: Restore }

/** "Can I go back?" for one system. Yes only after a real try. No only when every place that could hold a backup was read. */
export function wayBack(nodeId: string, b: Backups | null | undefined): Way {
  const backups = (b?.rows ?? []).filter((r) => r.nodeId === nodeId).toSorted((x, y) => Date.parse(y.at) - Date.parse(x.at));
  const restore = (b?.restores ?? []).filter((r) => r.nodeId === nodeId).toSorted((x, y) => Date.parse(y.testedAt) - Date.parse(x.testedAt))[0];
  const say = (answer: Answer, text: string): Way => ({ answer, text, backups, restore });
  if (restore && !restore.ok) return say("failed", "Последният опит за връщане не успя");
  if (backups[0] && restore) {
    // The restore record identifies a system, not an individual copy. An older test cannot cover a newer copy.
    if (Date.parse(restore.testedAt) < Date.parse(backups[0].at)) return say("untested", "Връщането е изпробвано само преди последния архив");
    return say("tested", "Има успешен тест за системата. Конкретното копие не е потвърдено");
  }
  if (backups.length) return say("untested", "Има архив. Връщането не е изпробвано");
  const looked = !!b && b.file === "ok" && b.machine === "ok" && b.covered.includes(nodeId);
  return looked ? say("none", "Не намерихме архив") : say("unknown", "Не се знае. Архивите не се четат");
}
