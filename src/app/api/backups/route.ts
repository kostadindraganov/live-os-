import { apiJson, withSession } from "@/server/auth";
import { getBackups } from "@/server/data";

export const GET = withSession(async () => apiJson({ backups: await getBackups() }));
