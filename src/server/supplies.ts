import { z } from "zod";
import { Id } from "@/lib/contract";
import { SUPPLY_KINDS, retiredSupply, type Supplies, type Supply } from "@/lib/supplies";
import { MAX_CLOCK_SKEW_MS } from "@/lib/state";
import { scrubDeep } from "./scrub";

const Time = z.iso.datetime({ offset: true });
const Text = (max: number) => z.string().trim().min(1).max(max);
const Amount = z.number().min(0).max(1e15);
const Row = z.object({
  id: Id, kind: z.enum(SUPPLY_KINDS), label: Text(60),
  expiresAt: Time.optional(), renews: z.boolean().optional(),
  left: Amount.optional(), total: Amount.optional(), unit: Text(20).optional(),
  tier: z.enum(["free", "paid"]).optional(),
  checkedAt: Time.optional(), source: Text(60), unread: Text(160).optional(),
});
const Doc = z.object({ file: z.enum(["ok", "missing", "unreadable"]), rows: z.array(z.unknown()).max(300) });

/** undefined: the collector does not send it. null: it sends something that cannot be read. */
export function readSupplies(raw: unknown, latest: number): Supplies | null | undefined {
  if (raw === undefined) return undefined;
  const doc = Doc.safeParse(raw);
  if (!doc.success) return null;
  const rows = new Map<string, Supply>();
  let retired = 0;
  for (const item of doc.data.rows) {
    if (item && typeof item === "object" && "id" in item && "label" in item &&
        typeof item.id === "string" && typeof item.label === "string" && retiredSupply(item.id, item.label)) { retired++; continue; }
    const row = Row.safeParse(item);
    // A check from the future would stay fresh for ever.
    if (!row.success || rows.has(row.data.id) || (row.data.checkedAt && Date.parse(row.data.checkedAt) > latest + MAX_CLOCK_SKEW_MS)) continue;
    rows.set(row.data.id, scrubDeep(row.data));
  }
  return { file: doc.data.file, rows: [...rows.values()], rejected: doc.data.rows.length - rows.size - retired };
}
