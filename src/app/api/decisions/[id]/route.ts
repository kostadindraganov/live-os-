import { canDecide } from "@/lib/approvals";
import { activeTask } from "@/server/approval-buttons";
import { db } from "@/server/db";
import { currentWork, getVisitFeed } from "@/server/data";
import { approvalBook, currentApprovals, getApprovals } from "@/server/approvals";
import { apiJson } from "@/server/auth";
import { env } from "@/server/env";
import { safeEqual } from "@/server/sessions";

/** For the program that carries a decision out. It has its own key, reads one answer by id, and can write nothing. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const key = env().LIVEOS_DECISIONS_KEY;
  const book = approvalBook();
  if (!key || !book || !safeEqual(request.headers.get("authorization") ?? "", `Bearer ${key}`)) {
    return apiJson({ error: "unauthorized" }, { status: 401 });
  }
  const { id } = await params;
  // Never upgrade a pending read to a concurrent approval without checking that exact grant.
  const answer = book.answer(id);
  if (answer?.status === "approved" && db().prepare("SELECT 1 FROM approval_provenance WHERE request_id = ?").get(id)) {
    // A task may have ended between the native click and the bridge's next read.
    await Promise.all([getVisitFeed(true), getApprovals(true)]);
    const feed = currentWork();
    const now = Date.now();
    const item = book.approvedTask(id);
    if (!item || !currentApprovals(now) || book.answer(id, now)?.status !== "approved" || !canDecide(feed.source, now) || !activeTask(feed.work, item, now)) {
      return apiJson({ error: "not_confirmed" }, { status: 503 });
    }
  }
  return answer ? apiJson(answer) : apiJson({ error: "not_found" }, { status: 404 });
}
