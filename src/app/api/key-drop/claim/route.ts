import { apiJson } from "@/server/auth";
import { env } from "@/server/env";
import { keyDrop } from "@/server/key-drop";
import { safeEqual } from "@/server/sessions";

export const dynamic = "force-dynamic";

/** For the bridge on ops-scripts: its decisions key claims the dropped key once. */
export async function GET(request: Request) {
  const key = env().LIVEOS_DECISIONS_KEY;
  if (!key || !safeEqual(request.headers.get("authorization") ?? "", `Bearer ${key}`)) {
    return apiJson({ error: "unauthorized" }, { status: 401 });
  }
  const secret = keyDrop().claim();
  return secret ? apiJson({ key: secret }) : apiJson({ error: "not_found" }, { status: 404 });
}
