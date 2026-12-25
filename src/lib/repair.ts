/** Send identifiers, never a diagnosis, an owner, a board URL or instructions to the agent. */
export const PROBLEM_KINDS = ["node", "task", "event", "feed", "supply", "sight"] as const;
export type Target = { kind: typeof PROBLEM_KINDS[number]; id: string };
export type ProblemRef = Target & { incident?: string };
export type ProblemStatus = "success" | "error" | "suspicious" | "blocked" | "unknown";
export type Problem = Target & {
  source: string;
  nodeId?: string;
  title: string;
  error: string;
  at: string;
  severity: "info" | "attention" | "blocked";
  status: ProblemStatus;
  incident: string;
  owner: string;
  approval: boolean;
  repairable: boolean;
};
/** "later" and "task" both put an unassigned task on the board and start nobody. Only the title there differs. */
export type RepairAction = "fix" | "later" | "task";
export type RepairRequest = ProblemRef & { action?: RepairAction };
export const REPAIR_LABEL = {
  created: "Задача създадена", working: "Агент работи", done: "Готово", blocked: "Блокирано",
  awaiting_approval: "Чака одобрение", deferred: "Проблем за оправяне",
};
export type Receipt = { id: string; url: string; status: keyof typeof REPAIR_LABEL; incident: string };
export type Result = { problem?: Problem; receipt?: Receipt; state: "available" | "not_connected" | "unconfirmed" | "changed" | "recorded" };
