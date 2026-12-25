import { apiJson } from "@/server/auth";
import { getStatus } from "@/server/data";
import { env } from "@/server/env";
import { collectorPulse } from "@/server/guard";
import { safeEqual } from "@/server/sessions";

export const dynamic = "force-dynamic";

/** Read-only machine check. The public process check and the dashboard login stay separate. */
export async function GET(request: Request) {
  const key = process.env.LIVEOS_GUARD_KEY;
  const e = env();
  if (!key || key.length < 32 || /\s/.test(key) || [e.LIVEOS_PASSWORD, e.LIVEOS_SIGNING_KEY, e.LIVEOS_DECISIONS_KEY,
    e.ARCHESTRA_READ_KEY, e.NOTIFY_READ_KEY, e.APPROVALS_READ_KEY, process.env.ARCHESTRA_WORKERS_KEY,
    process.env.LIVEOS_REPAIR_KEY, process.env.LIVEOS_INBOX_NOD, process.env.LIVEOS_INBOX_ALARMS,
    process.env.LIVEOS_INBOX_OPENMAUSBOT].includes(key) || !safeEqual(request.headers.get("authorization") ?? "", `Bearer ${key}`)) {
    return apiJson({}, { status: 401 });
  }
  const view = await getStatus();
  const observedAt = collectorPulse(view, Date.now());
  return observedAt === null ? apiJson({ ok: false }, { status: 503 }) : apiJson({ ok: true, observedAt });
}
