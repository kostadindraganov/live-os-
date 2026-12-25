export type Target = { kind: "node" | "task"; id: string };
export const REPAIR_LABEL = {
  created: "Задача създадена", working: "Агент работи", done: "Готово", blocked: "Блокирано", awaiting_approval: "Чака одобрение",
};
export type Receipt = { id: string; url: string; status: keyof typeof REPAIR_LABEL; incident: string };
export type Result = { receipt?: Receipt; state: "available" | "not_connected" | "unconfirmed" | "changed" | "recorded" };
