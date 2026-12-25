import { z } from "zod";
import type { AgentWeeks } from "@/lib/agent-week";
const count = z.int().min(0).max(2000);
const weekly = z.object({
  table: z.literal("agent_reports"), asOf: z.iso.datetime({offset:true}), complete: z.boolean(),
  agents: z.array(z.object({
    nodeId:z.string().regex(/^archestra\/agent\/[a-z0-9][a-z0-9_.:-]{0,79}$/i),
    runs: count.min(1), tasks: count.nullable(), done:count, failed:count, running:count, blocked:count,
    tokens:z.int().nonnegative().nullable(), costUsd:z.number().nonnegative().nullable(),
  }).refine((r)=>r.done+r.failed+r.running+r.blocked===r.runs && (r.tasks===null || (r.tasks>0 && r.tasks<=r.runs)))).max(2000),
});
export function readWeek(input: unknown, now: number): AgentWeeks | null | undefined {
  if(input===undefined)return;
  const v=weekly.safeParse(input);
  if(!v.success||Date.parse(v.data.asOf)>now+2000||new Set(v.data.agents.map(a=>a.nodeId)).size!==v.data.agents.length)return null;
  return v.data;
}
