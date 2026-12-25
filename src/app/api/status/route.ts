import { apiJson, withSession } from "@/server/auth";
import { getStatus } from "@/server/data";

export const GET = withSession(async () => apiJson(await getStatus()));
