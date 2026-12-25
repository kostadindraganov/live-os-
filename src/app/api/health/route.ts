/** For Coolify and ops-guard. Public, so it says only that the process answers. */
export const dynamic = "force-dynamic";

export function GET() {
  return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
}
