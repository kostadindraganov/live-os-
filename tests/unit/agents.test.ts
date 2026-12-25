import { expect, it } from "vitest";
import { Bot } from "lucide-react";
import { agentProfile } from "../../collector/readers.mts";
import { roleIcon } from "@/components/agent-roster";
import { SnapshotKeeper } from "@/server/keepers";

it("projects only displayed profile fields, no prompts, unrelated account fields or tool configuration", () => {
  const notForDisplay = "omit-this-record";
  const profile = agentProfile({ roleName: "Architect", description: "Проверява проекта", model: { name: "Combo A", vendor: notForDisplay },
    tools: [{ tool: { name: "reports__find", settings: notForDisplay } }, { name: "foo__read" }], status: "active",
    email: notForDisplay, systemPrompt: notForDisplay });
  expect(profile).toMatchObject({ role: "Architect", modelName: "Combo A", toolsCount: 2, toolNames: ["reports__find", "foo__read"] });
  expect(JSON.stringify(profile)).not.toContain(notForDisplay);
  expect(agentProfile({}).toolsCount).toBeUndefined();
  expect(agentProfile({ toolsCount: 0 }).toolsCount).toBe(0);
  expect(agentProfile({ enabled: false }).state).toBe("stopped");
});
it("keeps a missing profile honest and does not expose a key-shaped tool label", () => {
  const keeper = new SnapshotKeeper();const at = new Date().toISOString();
  keeper.ingest({ version: 1, generatedAt: at, nodes: [{ id: "a", parentId: "archestra", label: "A", kind: "agent", state: "ok", observedAt: at,
    ...agentProfile({ tools: ["sk-" + "z".repeat(21)] }) }] });
  expect(keeper.view().nodes.find((n) => n.id === "a")).toMatchObject({ catalogOnly: true, toolNames: ["[скрито]"] });
});
it("uses distinct role symbols and falls back to a neutral bot", () => {
  const names = ["Jarvis", "Плановик", "Архитект", "Research", "Analyst", "SQL", "DevOps", "Developer", "QA", "Security", "Integration", "Design", "Автор", "Editor", "Превод", "Marketing", "Sales", "Support", "Finance", "Legal", "Watch", "Network", "Archive"];
  expect(new Set(names.map(roleIcon)).size).toBe(23);
  expect(roleIcon("N/A")).toBe(Bot);
});
