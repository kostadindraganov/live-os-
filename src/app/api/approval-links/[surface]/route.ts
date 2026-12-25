import { apiJson, sessions, withSession } from "@/server/auth";
import { linkState, transport } from "@/server/approval-buttons";
import { z } from "zod";

const Body = z.object({ enabled: z.boolean() }).strict();
/** Enrolling a surface is not permission for a tool or a decision on any request. */
export const POST = withSession(async (request, { params }: { params: Promise<{ surface: string }> }, session) => {
  const t = transport((await params).surface);
  if (!t) return apiJson({}, { status: 404 });
  const length = Number(request.headers.get("content-length"));
  if (!(length > 0 && length <= 128)) return apiJson({}, { status: 413 });
  const data = Body.safeParse(await request.json().catch(() => null));
  if (!data.success) return apiJson({}, { status: 400 });
  if (!data.data.enabled) sessions().unlinkButtons(t.surface);
  else if (!sessions().linkButtons(session.token, t.surface, t.binding)) return apiJson({}, { status: 401 });
  return apiJson(linkState(t));
});
