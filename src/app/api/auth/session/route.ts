import { apiJson, withSession } from "@/server/auth";

/** The CSRF token of the current session, for a tab that was opened under an earlier one. */
export const GET = withSession((_request, _context, session) => apiJson({ csrfToken: session.csrfToken }));
