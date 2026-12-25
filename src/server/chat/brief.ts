import "server-only";
import type { ProblemRef } from "@/lib/repair";
import { problemFacts, resolveProblem } from "../problems";
import { describe } from "./briefing";

/** The selector, not the displayed title or a previous model answer, chooses the server-side evidence. */
export async function briefFromSnapshot(nodeId?: string, problem?: ProblemRef) {
  // Use the dashboard's on-demand refresh (shared across requests for 3 s), not the normal 20 s poll cache.
  const facts = await problemFacts(true);
  const ref = problem ?? (nodeId ? { kind: "node" as const, id: nodeId } : undefined);
  const resolved = ref && resolveProblem(ref, facts);
  if (problem && !resolved) return null;
  const brief = describe({ status: facts.status, messages: facts.feed, activity: facts.activity }, nodeId ?? resolved?.problem.nodeId);
  return brief && { ...brief, problem: resolved?.problem };
}
