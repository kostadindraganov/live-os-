import { apiJson, withSession } from "@/server/auth";
import { getStorage } from "@/server/data";
import { storageRoot } from "@/server/storage";

/** Only the selected part of the accepted snapshot. No live tool calls or client-specified paths. */
export const GET = withSession(async request => {
  const query = new URL(request.url).searchParams;
  const nodeId = query.get("nodeId");
  if (!nodeId || query.size !== 1 || !storageRoot(nodeId)) return apiJson({ error: "nodeId" }, { status: 400 });
  return apiJson(await getStorage(nodeId));
});
