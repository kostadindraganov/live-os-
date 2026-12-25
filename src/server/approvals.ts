import "server-only";
import type { ButtonSurface } from "@/lib/approval-buttons";
import { type ApprovalsView, type Decision, canDecide } from "@/lib/approvals";
import { ApprovalBook, type Outcome } from "./approval-book";
import { db } from "./db";
import { env } from "./env";
import { Poller } from "./poller";
import { Signer } from "./signer";
import { fetchJson } from "./sources/http";

function createDesk() {
  const { LIVEOS_DATA_MODE: mode, LIVEOS_ORIGIN, LIVEOS_SIGNING_KEY, LIVEOS_APPROVABLE_TOOLS, APPROVALS_URL: url, APPROVALS_READ_KEY: key } = env();
  // Sample mode signs nothing: a sample "yes" must never look like a real one.
  if (mode === "mock" || !LIVEOS_SIGNING_KEY || !url || !key) return null;
  const book = new ApprovalBook(db(), new Signer(LIVEOS_SIGNING_KEY), LIVEOS_ORIGIN, LIVEOS_APPROVABLE_TOOLS);
  return { book, poller: new Poller("approvals", () => fetchJson(url, key), book) };
}

const shared = globalThis as unknown as { __liveosDesk?: ReturnType<typeof createDesk> };
const desk = () => (shared.__liveosDesk === undefined ? (shared.__liveosDesk = createDesk()) : shared.__liveosDesk);

/** null: approvals are not set up. */
export const approvalBook = (): ApprovalBook | null => desk()?.book ?? null;
export const currentApprovals = (now: number) => {
  const d = desk();
  return !!d && canDecide(d.poller.health, now);
};

/** Reads the source again first. When it is silent, unreadable or old, nothing is written, not even a refusal. */
export async function decideApproval(id: string, decision: Decision, digest: string,
  guard?: { surface: ButtonSurface; valid: (now: number) => boolean }): Promise<Outcome | "source_unavailable"> {
  const d = desk();
  await d?.poller.refresh(0);
  if (!d || !canDecide(d.poller.health, Date.now())) return "source_unavailable";
  // Revalidate after the last await and under the decision lock, including across rolling deployments.
  const database = db();
  database.exec("BEGIN IMMEDIATE");
  try {
    const now = Date.now();
    const outcome = !canDecide(d.poller.health, now) ? "source_unavailable"
      : guard && (!guard.valid(now) || (decision === "approve" && !d.book.contains(id, digest))) ? "not_allowed"
      : d.book.decide(id, decision, digest, now);
    if (outcome === "written" && guard) {
      database.prepare("INSERT INTO approval_provenance(request_id, surface) VALUES (?, ?)").run(id, guard.surface);
    }
    database.exec("COMMIT");
    return outcome;
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

export async function getApprovals(fresh = false): Promise<ApprovalsView> {
  const d = desk();
  await d?.poller.refresh(fresh ? 0 : undefined);
  return {
    mode: env().LIVEOS_DATA_MODE,
    serverNow: new Date().toISOString(),
    source: d?.poller.health ?? { state: "not_configured", generatedAt: null, rejected: 0 },
    items: d?.book.list() ?? [],
  };
}
