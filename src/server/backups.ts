import { z } from "zod";
import type { Backup, Backups, Restore } from "@/lib/backups";
import { Id } from "@/lib/contract";
import { MAX_CLOCK_SKEW_MS } from "@/lib/state";
import { scrubDeep } from "./scrub";

const Time = z.iso.datetime({ offset: true });
const Text = (max: number) => z.string().trim().min(1).max(max);
const Row = z.object({ nodeId: Id, kind: z.enum(["file", "machine"]), at: Time, where: Text(80), sizeBytes: z.number().min(0).max(1e16).optional(), checkedAt: Time, source: Text(60) });
const Test = z.object({ nodeId: Id, kind: z.literal("restore"), testedAt: Time, ok: z.boolean(), note: Text(200).optional(), source: Text(60) });
const Doc = z.object({
  machine: z.enum(["ok", "partial", "off", "denied", "unreachable", "unreadable"]), file: z.enum(["ok", "missing", "unreadable"]),
  rows: z.array(z.unknown()).max(400), covered: z.array(Id).max(200),
});

/** null: not sent or not readable. A bad row makes the file unreadable: it could be the one backup that is asked for. */
export function readBackups(raw: unknown, latest: number): Backups | null {
  const doc = Doc.safeParse(raw);
  if (!doc.success) return null;
  const rows: Backup[] = [], restores: Restore[] = [];
  let bad = false;
  for (const item of doc.data.rows) {
    const test = Test.safeParse(item);
    const row = Row.safeParse(item);
    if (test.success && Date.parse(test.data.testedAt) <= latest + MAX_CLOCK_SKEW_MS) restores.push(scrubDeep(test.data));
    else if (row.success && Date.parse(row.data.at) <= latest + MAX_CLOCK_SKEW_MS &&
        Date.parse(row.data.checkedAt) <= latest + MAX_CLOCK_SKEW_MS) rows.push(scrubDeep(row.data));
    else bad = true;
  }
  return { machine: doc.data.machine, file: bad ? "unreadable" : doc.data.file, covered: doc.data.covered, rows, restores };
}
