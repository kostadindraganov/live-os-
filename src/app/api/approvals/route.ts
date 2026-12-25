import { getApprovals } from "@/server/approvals";
import { apiJson, withSession } from "@/server/auth";

export const GET = withSession(async () => apiJson(await getApprovals()));
