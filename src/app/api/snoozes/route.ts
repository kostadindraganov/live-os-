import { z } from "zod";
import { Id } from "@/lib/contract";
import { apiJson, withSession } from "@/server/auth";
import { getStatus } from "@/server/data";
import { db } from "@/server/db";
import { snooze, wake } from "@/server/snoozes";

/** `until: null` brings the alarm back now. The reason and the state are read here, never taken from the browser. */
const Body = z.strictObject({ nodeId: Id, since: z.iso.datetime({ offset: true }), until: z.number().int().nullable() });

export const POST = withSession(async (request) => {
  if (!(Number(request.headers.get("content-length") ?? NaN) <= 1024)) return apiJson({ error: "too_large" }, { status: 413 });
  const body = Body.safeParse(await request.json().catch(() => null));
  if (!body.success) return apiJson({ error: "bad_request" }, { status: 400 });
  const { nodeId, since, until } = body.data;
  if (until === null) wake(db(), nodeId);
  else {
    const status = await getStatus();
    if (!snooze(db(), status.nodes.find((n) => n.id === nodeId), since, until, Date.now())) return apiJson({ error: "changed" }, { status: 409 });
  }
  return apiJson(await getStatus());
});
