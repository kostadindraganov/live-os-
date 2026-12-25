import { DecisionBody } from "@/lib/approval-schema";
import type { Outcome } from "@/server/approval-book";
import { approvalBook, getApprovals } from "@/server/approvals";
import { apiJson, withSession } from "@/server/auth";

const MAX_BODY_BYTES = 1024;
const STATUS: Record<Exclude<Outcome, "written">, number> = {
  not_found: 404, already_decided: 409, changed: 409, expired: 410, not_allowed: 422,
};

/** His answer to one request. There is no address that answers several. */
export const POST = withSession(async (request, { params }: { params: Promise<{ id: string }> }) => {
  const length = Number(request.headers.get("content-length") ?? NaN);
  if (!(length <= MAX_BODY_BYTES)) return apiJson({ error: "too_large" }, { status: 413 });
  const body = DecisionBody.safeParse(await request.json().catch(() => null));
  if (!body.success) return apiJson({ error: "bad_request" }, { status: 400 });

  const outcome = approvalBook()?.decide((await params).id, body.data.decision, body.data.digest) ?? "not_found";
  if (outcome !== "written") return apiJson({ error: outcome }, { status: STATUS[outcome] });
  return apiJson(await getApprovals());
});
