import { apiJson, withSession } from "@/server/auth";
import { getBriefing } from "@/server/briefing";
import { db } from "@/server/db";
import { env } from "@/server/env";
import { markVisit } from "@/server/visits";

export const GET = withSession(async () => apiJson(await getBriefing()));

/** Authenticated foreground return only, never called by the periodic reader. */
export const POST = withSession(async () => {
  markVisit(db(), env().LIVEOS_DATA_MODE, Date.now());
  return apiJson(await getBriefing());
});
