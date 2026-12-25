import { ApprovalsList } from "@/components/approvals";
import { requirePageSession } from "@/server/auth";

export const metadata = { title: "Одобрения" };

export default async function ApprovalsPage() {
  await requirePageSession("/approvals");
  return <ApprovalsList />;
}
