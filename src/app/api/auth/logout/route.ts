import { cookies } from "next/headers";
import { SESSION_COOKIE, apiJson, cookieOptions, sessions, withSession } from "@/server/auth";

export const POST = withSession(async (_request, _context, session) => {
  sessions().destroy(session.token);
  (await cookies()).set(SESSION_COOKIE, "", { ...cookieOptions, maxAge: 0 });
  return apiJson({ ok: true });
});
