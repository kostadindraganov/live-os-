/** Only totals for one stable agent ID cross into the UI. No run keys, task IDs or prompts. */
export interface AgentWeek {
  nodeId: string;
  runs: number;
  tasks: number | null;
  done: number;
  failed: number;
  running: number;
  blocked: number;
  tokens: number | null;
  costUsd: number | null;
}
export interface AgentWeeks {
  table: "agent_reports";
  asOf: string;
  complete: boolean;
  agents: AgentWeek[];
}
