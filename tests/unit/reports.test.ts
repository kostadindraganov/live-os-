import { expect, it } from "vitest";
import { weekFrom } from "../../collector/reports.mts";
import { readWeek } from "@/server/agent-week";

const asOf = Date.parse("2026-12-25T12:00:00Z");
const base = { run_key: "r1", agent_id: "a", status: "running", started_at: new Date(asOf-60000).toISOString(), task_id: "123" };
it("a task can have several runs; take each run's last state, not its history, and preserve real zero cost", () => {
  const done = { ...base, updated_at: new Date(asOf).toISOString(), status: "done", tokens: 42, cost_usd: 0 };
  const rows = [done, base, done, { ...done, run_key: "r2", task_id: "#123", status: "failed", tokens: 7 },
    { ...done, run_key:"old", started_at:new Date(asOf-7*86400000).toISOString() }];
  const week = readWeek(weekFrom({ asOf, complete:true, rows },asOf),asOf);
  expect(week?.agents).toEqual([{nodeId:"archestra/agent/a",tasks:1,runs:2,done:1,failed:1,running:0,blocked:0,tokens:49,costUsd:0}]);
  expect(JSON.stringify(week)).not.toContain("run_key");
});
it("a missing measure is unknown and a conflicting run cannot become a success", () => {
  const rows=[base,{...base,status:"done"},{...base,agent_id:"b",run_key:"r2",status:"blocked",task_id:null}];
  rows.push({ ...base, updated_at: new Date(asOf).toISOString(), status: "done" } as typeof base);
  for (const ordered of [rows, rows.toReversed()]) {
    const week=weekFrom({asOf,complete:true,rows:ordered},asOf);
    expect(week.complete).toBe(false);expect(week.agents).toHaveLength(1);
    expect(week.agents[0]).toMatchObject({blocked:1,tasks:null,costUsd:null,tokens:null});
  }
});
