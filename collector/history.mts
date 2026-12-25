import type { Row } from "./readers.mts";

/** One thing that changed. `from` is the look before, `at` the look that saw it: the change is somewhere between them. */
export interface Turn { nodeId: string; what: "deploy" | "restart" | "config"; from: string; at: string; exact?: boolean }
type Marks = NonNullable<Row["marks"]>;
export interface HistoryMemory { since: string | null; marks: [string, Marks & { seenAt: string }][]; turns: Turn[] }

const KEEP_MS = 7 * 24 * 60 * 60 * 1000;
const KEEP = 400;
/** The start time is worked out from an uptime in seconds, so it wobbles a little. */
const WOBBLE_MS = 90_000;

/**
 * Deploys, restarts and changed settings, by comparing two looks. Only marks are kept (a commit, a hash, a start time), never a setting.
 * It says what happened and when, not that it caused anything.
 */
export class History {
  private memory: HistoryMemory = { since: null, marks: [], turns: [] };
  private marks = new Map<string, Marks & { seenAt: string }>();

  note(rows: Row[], now: string): void {
    this.memory.since ??= now;
    for (const { id, marks } of rows) {
      if (!marks) continue;
      const before = this.marks.get(id);
      // A mark that could not be read this time keeps its last value, or the next change would be missed.
      const read = Object.fromEntries(Object.entries(marks).filter(([, v]) => v !== undefined)) as Marks;
      this.marks.set(id, { ...before, ...read, seenAt: now });
      if (!before) continue; // the first look has nothing to compare with
      const add = (what: Turn["what"], exactAt?: string) => {
        const turn = exactAt ? { nodeId: id, what, from: exactAt, at: exactAt, exact: true } : { nodeId: id, what, from: before.seenAt, at: now };
        this.memory.turns.unshift(turn);
      };
      const both = (key: keyof Marks) => before[key] !== undefined && marks[key] !== undefined;
      if (both("deployedAt") && marks.deployedAt! > before.deployedAt!) add("deploy", marks.deployedAt);
      else if (both("version") && marks.version !== before.version) add("deploy");
      if (both("config") && marks.config !== before.config) add("config");
      if (both("startedAt") && Date.parse(marks.startedAt!) - Date.parse(before.startedAt!) > WOBBLE_MS) add("restart", marks.startedAt);
    }
    const oldest = Date.parse(now) - KEEP_MS;
    this.memory.turns = this.memory.turns.filter((t) => Date.parse(t.at) >= oldest).slice(0, KEEP);
  }

  /** `watched`: the parts that have marks at all. For the others silence says nothing. */
  get document() {
    return { since: this.memory.since, watched: [...this.marks.keys()].slice(0, 3000), turns: this.memory.turns };
  }
  get saved(): HistoryMemory {
    return { ...this.memory, marks: [...this.marks] };
  }
  restore(saved: HistoryMemory | undefined): void {
    if (!saved) return;
    this.memory = saved;
    this.marks = new Map(saved.marks);
  }
}
