import { z } from "zod";
import type { History, Turn } from "@/lib/before";
import { Id } from "@/lib/contract";
import { MAX_CLOCK_SKEW_MS } from "@/lib/state";
import { publicId } from "./scrub";

const Time = z.iso.datetime({ offset: true });
const Row = z.object({ nodeId: Id, what: z.enum(["deploy", "restart", "config"]), from: Time, at: Time, exact: z.boolean().optional() });
const Doc = z.object({ since: Time.nullable(), watched: z.array(z.unknown()).max(3000), turns: z.array(z.unknown()).max(400) });

/** null: not sent, or not readable. The panel then says nothing about what came before. */
export function readHistory(raw: unknown, latest: number): History | null {
  const doc = Doc.safeParse(raw);
  if (!doc.success) return null;
  const turns = doc.data.turns.flatMap((t): Turn[] => {
    const row = Row.safeParse(t);
    return row.success && Date.parse(row.data.at) <= latest + MAX_CLOCK_SKEW_MS ? [{ ...row.data, nodeId: publicId(row.data.nodeId) }] : [];
  });
  return { since: doc.data.since, turns, watched: doc.data.watched.flatMap((id) => (Id.safeParse(id).success ? [publicId(String(id))] : [])) };
}
