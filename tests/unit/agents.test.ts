import { expect, it } from "vitest";
import { Bot } from "lucide-react";
import { agentProfile } from "../../collector/readers.mts";
import { roleIcon } from "@/components/agent-roster";
import { SnapshotKeeper } from "@/server/keepers";

it("projects only displayed profile fields, no prompts, unrelated account fields or tool configuration", () => {
  const notForDisplay = "omit-this-record";
  const profile = agentProfile({ roleName: "Architect", description: "Проверява проекта", model: { name: "Combo A", vendor: notForDisplay },
    toolsCount: 23, tools: [{ tool: { name: "reports__find", settings: notForDisplay } }, { name: "foo__read" }], status: "active",
    email: notForDisplay, systemPrompt: notForDisplay });
  expect(profile).toMatchObject({ role: "Architect", modelName: "Combo A", toolsCount: 23 });
  expect(profile).not.toHaveProperty("toolNames");
  expect(JSON.stringify(profile)).not.toContain("reports__find");
  expect(JSON.stringify(profile)).not.toContain(notForDisplay);
  expect(agentProfile({ tools: [] }).toolsCount).toBeUndefined();
  expect(agentProfile({ toolsCount: 0 }).toolsCount).toBe(0);
  const disabled = agentProfile({ enabled: false });
  expect(disabled.state).toBe("stopped");
  expect(disabled.archived).toBeUndefined();
  expect(agentProfile({ status: "stopped" })).toMatchObject({ state: "stopped", archived: undefined });
});
it("drops a legacy tool list instead of displaying even redaction placeholders", () => {
  const keeper = new SnapshotKeeper();const at = new Date().toISOString();
  keeper.ingest({ version: 1, generatedAt: at, nodes: [{ id: "a", parentId: "archestra", label: "A", kind: "agent", state: "ok", observedAt: at,
    toolsCount: 2, toolNames: ["old_tool", "[скрито]"] }] });
  const agent = keeper.view().nodes.find((n) => n.id === "a");
  expect(agent?.toolsCount).toBe(2);
  expect(agent).not.toHaveProperty("toolNames");
});
it("keeps a missing profile honest and drops tool names from an older collector", () => {
  const keeper = new SnapshotKeeper();const at = new Date().toISOString();
  keeper.ingest({ version: 1, generatedAt: at, nodes: [{ id: "a", parentId: "archestra", label: "A", kind: "agent", state: "ok", observedAt: at,
    ...agentProfile({ tools: [{ name: "a" }] }), toolNames: ["reports__find"] }] });
  const agent = keeper.view().nodes.find((n) => n.id === "a");
  expect(agent).toMatchObject({ catalogOnly: true, toolsCount: 1 });expect(agent).not.toHaveProperty("toolNames");
});
it("uses distinct role symbols and falls back to a neutral bot", () => {
  const names = ["Jarvis", "Плановик", "Архитект", "Research", "Analyst", "SQL", "DevOps", "Developer", "QA", "Security", "Integration", "Design", "Автор", "Editor", "Превод", "Marketing", "Sales", "Support", "Finance", "Legal", "Watch", "Network", "Archive"];
  expect(new Set(names.map(roleIcon)).size).toBe(23);
  expect(roleIcon("N/A")).toBe(Bot);
});

it("archived profiles are stopped even when the catalogue lists them as active", () => {
  for (const entry of [{ name: "[ARCHIVED] Old" }, { archived: true }, { status: "archived" }, { isArchived: true }, { archived_at: "2026-12-27T12:00:00Z" }]) {
    expect(agentProfile({ status: "active", ...entry })).toMatchObject({ state: "stopped", archived: true });
  }
});

it.each(["blocked", "error"])("preserves the failure when an archived agent reports %s", (status) => {
  expect(agentProfile({ status, archived: true })).toMatchObject({ state: "blocked", archived: true, catalogOnly: false });
});

it("preserves the archive flag and recognizes legacy labels without overwriting a live failure", () => {
  const keeper = new SnapshotKeeper();
  const at = new Date().toISOString();
  const row = { parentId: "archestra", kind: "agent", observedAt: at, label: "[ARCHIVED] Old", active: true };
  keeper.ingest({ version: 1, generatedAt: at, nodes: [
    { ...row, id: "a", state: "ok" }, { ...row, id: "b", state: "blocked" },
    { ...row, id: "c", state: "stopped" },
    { ...row, id: "d", label: "No prefix", ...agentProfile({ name: "No prefix", archived: true }) },
  ] });
  const view = keeper.view();
  for (const id of ["a", "c", "d"]) {
    expect(view.nodes.find((n) => n.id === id)).toMatchObject({ state: "stopped", active: false, archived: true });
  }
  expect(view.nodes.find((n) => n.id === "b")).toMatchObject({ state: "blocked", archived: true });
});
