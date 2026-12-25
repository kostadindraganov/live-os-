import "server-only";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { NextResponse } from "next/server";
import { db } from "./db";
import { env } from "./env";
import { SESSION_MAX_AGE_MS, Sessions } from "./sessions";

const secure = process.env.NODE_ENV === "production";
export const SESSION_COOKIE = secure ? "__Host-liveos_session" : "liveos_session";

export const sessions = () => new Sessions(db(), env().LIVEOS_PASSWORD);

export const cookieOptions = {
  httpOnly: true,
  secure,
  sameSite: "lax",
  path: "/",
  maxAge: SESSION_MAX_AGE_MS / 1000,
} as const;

export interface Session {
  token: string;
  csrfToken: string;
}

export async function readSession(): Promise<Session | null> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const store = sessions();
  return token && store.verify(token) ? { token, csrfToken: store.csrfToken(token) } : null;
}

/** First line of every private page. */
export async function requirePageSession(next: string): Promise<Session> {
  const session = await readSession();
  if (!session) redirect(next === "/" ? "/login" : `/login?next=${encodeURIComponent(next)}`);
  return session;
}

/** Refuses a request that another site made the browser send. */
export function isSameOrigin(request: Request): boolean {
  const site = request.headers.get("sec-fetch-site");
  return request.headers.get("origin") === env().LIVEOS_ORIGIN && (site === null || site === "same-origin");
}

export function apiJson(body: unknown, init?: ResponseInit): NextResponse {
  const response = NextResponse.json(body, init);
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

type Handler<C> = (request: Request, context: C, session: Session) => Promise<Response> | Response;

/** Wraps every private route handler: session first, then origin and CSRF token on writes. */
export function withSession<C>(handler: Handler<C>) {
  return async (request: Request, context: C): Promise<Response> => {
    const session = await readSession();
    if (!session) return apiJson({ error: "unauthorized" }, { status: 401 });
    if (request.method !== "GET" && request.method !== "HEAD") {
      const valid =
        isSameOrigin(request) && sessions().checkCsrf(session.token, request.headers.get("x-liveos-csrf"));
      if (!valid) return apiJson({ error: "forbidden" }, { status: 403 });
    }
    return handler(request, context, session);
  };
}
