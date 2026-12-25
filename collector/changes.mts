import { createHash } from "node:crypto";
import { dependency } from "./dependency.mts";
import type { Item, Row } from "./readers.mts";

/** A message that points at the row it is about. */
export type Change = Omit<Item, "channel"> & { channel: "scripts" | "diagnostics"; nodeId: string; causeId?: string; transition?: "problem" | "recovered" };
type Seen = Row & { observedAt: string; exitCode?: number };
type Health = "ok" | "attention" | "blocked";
/** The last health that was really seen, or "unproven" when there was none yet. `stopped`: it was stopped after that. */
interface Known { health: Health | "unproven"; stopped: boolean; causeId?: string }
export interface ChangesMemory { known: [id: string, health: Known["health"], stopped?: boolean, causeId?: string | null][]; items: Change[] }

const KEEP = 100;
const KNOWN = 3000;

/**
 * What a row proves, or null when it proves nothing: a script without a finished run, or an answer with a part missing.
 * For a script a found problem counts too. Elsewhere small errors come and go with every restart.
 */
const healthOf = (row: Seen): Health | null =>
  row.state === "blocked" ? "blocked"
    : row.unproven || (row.kind === "script" && !row.lastUsedAt) ? null
    : row.kind === "script" && row.exitCode === 10 ? "attention" : "ok";

/**
 * What changed between two looks: something broke, or works again. Nothing is guessed about the
 * time before the first look, so a part seen for the first time makes no message.
 */
export class Changes {
  private known = new Map<string, Known>();
  items: Change[] = [];

  /** Only rows that were read just now. An old row that is shown again says nothing new. */
  note(rows: Seen[], nameOf: (id: string) => string): void {
    const failed = new Map(rows.filter((r) => r.state === "blocked").map((r) => [r.id, r]));
    for (const row of rows) {
      const before = this.known.get(row.id);
      // Stopped is a statistic: no message, and it is no proof that an earlier problem is solved.
      const stopped = row.state === "stopped";
      const health = stopped ? null : healthOf(row);
      // The old incident must not be reclassified by a different graph after recovery or restart.
      const causeId = health === "blocked" && (before?.health !== "blocked" || before.stopped)
        ? dependency(row, failed).at(-1)?.id : before?.causeId;
      this.known.delete(row.id); // what is still seen moves to the end, what is long gone is forgotten first
      this.known.set(row.id, { causeId: health === "ok" ? undefined : causeId, health: health ?? before?.health ?? "unproven", stopped: stopped || (health === null && before?.stopped === true) });

      const changed = before !== undefined && health !== null && !(before.health === "unproven" && health === "ok")
        && (before.health !== health || (before.stopped && health === "blocked"));
      // It is another time now, so the earlier message is history and no longer red.
      if (changed || stopped) {
        this.items = this.items.map((i) => (i.nodeId === row.id && i.level === "blocked" ? { ...i, level: "attention" } : i));
      }
      if (!changed) continue;

      const name = row.label ?? nameOf(row.id);
      const channel = row.kind === "script" ? "scripts" as const : "diagnostics" as const;
      this.items.unshift({
        // Row ids may be too long to put inside another id.
        id: `change/${createHash("sha256").update(row.id).digest("hex").slice(0, 16)}/${Date.parse(row.observedAt)}`,
        channel,
        ...(health === "blocked" ? { transition: "problem" as const }
          : health === "ok" && before.health === "blocked" ? { transition: "recovered" as const } : {}),
        level: health === "ok" ? "info" : health,
        title: health === "ok" ? `${name}: отново е наред` : `${name}: има проблем`,
        body: health === "blocked" ? row.blockedReason : health === "attention" ? row.about : undefined,
        source: "Събирач",
        nodeId: row.id, causeId,
        occurredAt: row.observedAt,
      });
    }
    this.items = (["scripts", "diagnostics"] as const)
      .flatMap((channel) => this.items.filter((i) => i.channel === channel).slice(0, KEEP));
    for (const id of this.known.keys()) {
      if (this.known.size <= KNOWN) break;
      this.known.delete(id);
    }
  }

  get memory(): ChangesMemory {
    return { known: [...this.known].map(([id, k]) => [id, k.health, k.stopped, k.causeId]), items: this.items };
  }

  restore(memory: ChangesMemory | undefined): void {
    this.known = new Map(memory?.known.map(([id, health, stopped = false, causeId]) => [id, { health, stopped, causeId: causeId ?? undefined }]));
    this.items = memory?.items ?? [];
  }
}
