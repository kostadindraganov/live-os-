import { apiJson, withSession } from "@/server/auth";
import { getStatus, refreshNow } from "@/server/data";

export const GET = withSession(async (request) => {
  if (new URL(request.url).searchParams.has("fresh")) await refreshNow();
  return apiJson(await getStatus());
});
