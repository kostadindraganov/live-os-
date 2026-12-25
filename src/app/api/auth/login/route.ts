import { cookies } from "next/headers";
import { z } from "zod";
import { SESSION_COOKIE, apiJson, cookieOptions, isSameOrigin, sessions } from "@/server/auth";
import { db } from "@/server/db";
import { env } from "@/server/env";
import { LoginLimiter, clientKey } from "@/server/rate-limit";
import { safeEqual } from "@/server/sessions";
import { markVisit } from "@/server/visits";

const Body = z.object({ password: z.string().min(1).max(512) });
const MAX_BODY_BYTES = 4096;

export async function POST(request: Request) {
  // The custom header forces a preflight, which no other origin passes.
  if (!isSameOrigin(request) || request.headers.get("x-liveos-login") !== "1") {
    return apiJson({ error: "forbidden" }, { status: 403 });
  }
  const length = Number(request.headers.get("content-length") ?? NaN);
  if (!(length <= MAX_BODY_BYTES)) return apiJson({ error: "too_large" }, { status: 413 });

  const limiter = new LoginLimiter(db());
  const client = clientKey(request.headers.get("x-forwarded-for"), env().LIVEOS_TRUSTED_PROXY_HOPS);
  const { allowed, retryAfterMs } = limiter.take(client);
  if (!allowed) {
    const retryAfter = Math.ceil(retryAfterMs / 1000);
    return apiJson(
      { error: "too_many_attempts", retryAfter },
      { status: 429, headers: { "Retry-After": String(retryAfter) } },
    );
  }

  const body = Body.safeParse(await request.json().catch(() => null));
  if (!body.success || !safeEqual(body.data.password, env().LIVEOS_PASSWORD)) {
    return apiJson({ error: "wrong_password" }, { status: 401 });
  }

  limiter.clear(client);
  const jar = await cookies();
  const previous = jar.get(SESSION_COOKIE)?.value;
  if (previous) sessions().destroy(previous);
  jar.set(SESSION_COOKIE, sessions().create(), cookieOptions);
  markVisit(db(), env().LIVEOS_DATA_MODE, Date.now(), true);
  return apiJson({ ok: true });
}
