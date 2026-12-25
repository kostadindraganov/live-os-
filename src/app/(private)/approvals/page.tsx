import { BUTTON_SURFACES } from "@/lib/approval-buttons";
import { linkState, transport } from "@/server/approval-buttons";
import { ApprovalsList } from "@/components/approvals-list";
import { requirePageSession } from "@/server/auth";

export const metadata = { title: "Одобрения" };

export default async function ApprovalsPage() {
  await requirePageSession("/approvals");
  const links = BUTTON_SURFACES.map(transport).flatMap((t) => t ? [linkState(t)] : []);
  return <ApprovalsList links={links} />;
}
