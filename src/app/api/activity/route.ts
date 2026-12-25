import { apiJson, withSession } from "@/server/auth";
import { getActivity } from "@/server/data";

export const GET = withSession(async () => apiJson(await getActivity()));
