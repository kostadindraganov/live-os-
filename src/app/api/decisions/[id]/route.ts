import { approvalBook } from "@/server/approvals";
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
  const answer = book.answer((await params).id);
  return answer ? apiJson(answer) : apiJson({ error: "not_found" }, { status: 404 });
}
