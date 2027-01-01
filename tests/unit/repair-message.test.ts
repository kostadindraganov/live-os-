import { describe, expect, it } from "vitest";
import { repairMessage, type Problem, type Result } from "@/lib/repair";

const problem = { owner: "DevOps" } as Problem;
const receipt = { id: "#363", url: "https://board.example/task/363", status: "working", incident: "a".repeat(64) } as const;

describe("repair confirmation text", () => {
  it("names the task and who has it, never a bare id", () => {
    const result: Result = { state: "recorded", receipt, problem };
    expect(repairMessage(result)).toBe("Агент работи · задача #363 · DevOps");
  });

  it("still names the task when the owner is unknown", () => {
    expect(repairMessage({ state: "recorded", receipt })).toBe("Агент работи · задача #363");
  });

  it("says plainly when there is no confirmation yet", () => {
    expect(repairMessage({ state: "unconfirmed" })).toContain("Няма потвърждение");
    expect(repairMessage({ state: "not_connected" })).toContain("няма достъп до борда");
  });
});
