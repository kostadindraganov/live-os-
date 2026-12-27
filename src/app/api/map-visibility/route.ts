import { z } from "zod";
import { Id } from "@/lib/contract";
import { apiJson, withSession } from "@/server/auth";
import { getStatus } from "@/server/data";
import { db } from "@/server/db";
import { changeMapVisibility, MAP_OWNER } from "@/server/map-visibility";

const Choice = z.union([z.strictObject({ nodeId: Id, visible: z.boolean() }), z.strictObject({ reset: z.literal(true) })]);

export const POST = withSession(async (request) => {
  if (!(Number(request.headers.get("content-length") ?? NaN) <= 1024)) return apiJson({ error: "too_large" }, { status: 413 });
  const choice = Choice.safeParse(await request.json().catch(() => null));
  if (!choice.success) return apiJson({ error: "bad_request" }, { status: 400 });
  const { mode, nodes } = await getStatus();
  if (!changeMapVisibility(db(), MAP_OWNER, mode, nodes, choice.data)) return apiJson({ error: "not_selectable" }, { status: 403 });
  return apiJson(await getStatus());
});
