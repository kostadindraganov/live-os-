import { createHash } from "node:crypto";
import type { Item, Row } from "./readers.mts";

/** A message that points at the row it is about. */
export type Change = Omit<Item, "channel"> & { channel: "scripts" | "diagnostics"; nodeId: string };
type Seen = Row & { observedAt: string; exitCode?: number };
type Health = "ok" | "attention" | "blocked";
export interface ChangesMemory { known: [id: string, health: Health][]; items: Change[] }

const KEEP = 100;
const KNOWN = 3000;

/** For a script a found problem counts too. Elsewhere small errors come and go with every restart. */
const healthOf = (row: Seen): Health =>
  row.state === "blocked" ? "blocked" : row.kind === "script" && row.exitCode === 10 ? "attention" : "ok";

/**
 * What changed between two looks: something broke, or works again. Nothing is guessed about the
 * time before the first look, so a part seen for the first time makes no message.
 */
export class Changes {
  private known = new Map<string, Health>();
  items: Change[] = [];

  note(rows: Seen[], nameOf: (id: string) => string): void {
    for (const row of rows) {
      const before = this.known.get(row.id);
      // Stopped is a statistic: no message, and it is no proof that an earlier problem is solved.
      const health = row.state === "stopped" ? before ?? "ok" : healthOf(row);
      this.known.delete(row.id); // what is still seen moves to the end, what is long gone is forgotten first
      this.known.set(row.id, health);
      // It is another time now, so the earlier message is history and no longer red.
      if (before !== health || row.state === "stopped") {
        this.items = this.items.map((i) => (i.nodeId === row.id && i.level === "blocked" ? { ...i, level: "attention" } : i));
      }
      if (before === undefined || before === health) continue;

      const name = row.label ?? nameOf(row.id);
      const channel = row.kind === "script" ? "scripts" as const : "diagnostics" as const;
      this.items.unshift({
        // Row ids may be too long to put inside another id.
        id: `change/${createHash("sha256").update(row.id).digest("hex").slice(0, 16)}/${Date.parse(row.observedAt)}`,
        channel,
        level: health === "ok" ? "info" : health,
        title: health === "ok" ? `${name}: отново е наред` : `${name}: има проблем`,
        body: health === "blocked" ? row.blockedReason : health === "attention" ? row.about : undefined,
        source: "Събирач",
        nodeId: row.id,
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
    return { known: [...this.known], items: this.items };
  }

  restore(memory: ChangesMemory | undefined): void {
    this.known = new Map(memory?.known);
    this.items = memory?.items ?? [];
  }
}
