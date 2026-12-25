import { apiJson, withSession } from "@/server/auth";
import { getHistory } from "@/server/data";

export const GET = withSession(async () => apiJson({ history: await getHistory() }));
