import { z } from "zod";
import { apiJson, withSession } from "@/server/auth";
import { readJson } from "@/server/chat/wire.mts";
import { refSchema } from "@/server/problems";
import { repair } from "@/server/repairs";

const command = refSchema.extend({ action: z.enum(["fix", "later", "task"]).optional() })
  .refine((r) => r.action !== undefined || r.kind === "node" || r.kind === "task");
export const GET = withSession(async (request) => {
  const query = new URL(request.url).searchParams;
  const parsed = refSchema.safeParse(Object.fromEntries(query));
  if (!parsed.success || new Set(query.keys()).size !== query.size) return apiJson({ error: "target" }, { status: 400 });
  return apiJson(await repair(parsed.data, false));
});
export const POST = withSession(async (request) => {
  if (request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
    return apiJson({ error: "json_required" }, { status: 415 });
  }
  if (Number(request.headers.get("content-length")) > 1024) return apiJson({ error: "too_large" }, { status: 413 });
  const parsed = command.safeParse(await readJson(request.body, 1024).catch(() => null));
  if (!parsed.success) return apiJson({ error: "target" }, { status: 400 });
  const { action, ...target } = parsed.data;
  const result = await repair(target, true, action);
  return apiJson(result, { status: result.receipt ? 200 : result.state === "changed" ? 409 : 503 });
});
