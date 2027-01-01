import { canDecide, isWaiting } from "@/lib/approvals";
import { isSurface } from "@/lib/inbox";
import { getApprovals } from "@/server/approvals";
import { apiJson } from "@/server/auth";
import { env } from "@/server/env";
import { safeEqual } from "@/server/sessions";

/** Read-only, IDs and expiry only. A delivery client can neither sign nor receive an execution token. */
export async function GET(request: Request, { params }: { params: Promise<{ surface: string }> }) {
  const { surface } = await params;
  if (!isSurface(surface)) return apiJson({}, { status: 401 });
  const read = { nod: process.env.LIVEOS_INBOX_NOD, openmausbot: process.env.LIVEOS_INBOX_OPENMAUSBOT, alarms: process.env.LIVEOS_INBOX_ALARMS };
  const key = read[surface];
  const settings = env();
  if (!key || key.length < 32 || Object.values(read).filter((v) => v === key).length !== 1 ||
      [settings.LIVEOS_PASSWORD, settings.LIVEOS_SIGNING_KEY, settings.APPROVALS_READ_KEY, settings.LIVEOS_DECISIONS_KEY, process.env.LIVEOS_REPAIR_KEY].includes(key)) return apiJson({}, { status: 401 });
  if (!safeEqual(request.headers.get("authorization") ?? "", `Bearer ${key}`)) return apiJson({}, { status: 401 });
  const view = await getApprovals();
  const now = Date.now();
  // One unreadable row is quarantined and counted; it must not down the whole inbox.
  // Known pending cards still go out, and complete:false keeps workers from retiring
  // anything on a list that may be missing the quarantined row. Only a source that
  // cannot be read at all is a 503; deciding still requires a fresh source.
  if (view.source.state !== "ok") return apiJson({}, { status: 503 });
  const pending = view.items.filter((i) => isWaiting(i, now));
  const complete = canDecide(view.source, now) && pending.length <= 1000 && !view.source.rejected;
  return apiJson({ pending: pending.slice(0, 1000).map(({ id, expiresAt }) => ({ id, expiresAt })), rejected: view.source.rejected, complete });
}
