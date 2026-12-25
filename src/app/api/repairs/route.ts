import { z } from "zod";
import { apiJson, withSession } from "@/server/auth";
import { repair } from "@/server/repairs";

const target = z.strictObject({ kind: z.enum(["task", "node"]), id: z.string().regex(/^[#a-z0-9._:/-]{1,120}$/i) });
const requestRepair = withSession(async (request: Request) => {
  const create = request.method === "POST";
  if (create && !(Number(request.headers.get("content-length") ?? NaN) <= 1024)) return apiJson({ error: "too_large" }, { status: 413 });
  const parsed = target.safeParse(create ? await request.json().catch(() => null) : Object.fromEntries(new URL(request.url).searchParams));
  if (!parsed.success) return apiJson({ error: "target" }, { status: 400 });
  const result = await repair(parsed.data, create);
  const status = !create || result.receipt ? 200 : result.state === "changed" ? 409 : 503;
  return apiJson(result, { status });
});
export { requestRepair as GET, requestRepair as POST };
