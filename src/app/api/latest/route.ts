import { apiJson, withSession } from "@/server/auth";
import { getLatest } from "@/server/data";

export const GET = withSession(async () => apiJson(await getLatest()));
