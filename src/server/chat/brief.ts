import "server-only";
import { getActivity, getMessages, getStatus } from "../data";
import { describe } from "./briefing";

export async function briefFromSnapshot(nodeId?: string) {
  const [status, messages, activity] = await Promise.all([getStatus(), getMessages(), getActivity()]);
  return describe({ status, messages, activity }, nodeId);
}
