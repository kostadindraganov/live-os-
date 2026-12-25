import { expect, test } from "@playwright/test";
import { login } from "./helpers";

test("Observability keeps eleven old problems out of the two recent ones until expanded", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.route("**/api/activity", async (route) => {
    const response = await route.fetch();
    const at = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
    const call = { from: "actions", result: "failed", what: "Ползва инструмент" };
    const events = [
      { ...call, id: "call/1", at: at(1), who: "ops-scripts", why: "Няма credential за този MCP" },
      { ...call, id: "call/2", at: at(2) },
      { ...call, id: "call/3", at: at(3), result: "allowed" },
      ...Array.from({ length: 11 }, (_, i) => ({ ...call, id: `call/${10 + i}`, at: at(72 + i) })),
    ];
    await route.fulfill({ response, json: { ...await response.json(), events } });
  });
  await login(page, "", "/?node=archestra");
  const log = page.locator('[data-part="log"]');
  const rows = log.locator("[data-event]");
  const older = log.getByRole("button", { name: "Стари проблеми: 11" });
  await log.locator("summary").click();
  await expect(log.getByTitle("Проблеми през последните 24 часа")).toHaveText("2");
  await expect(older).toHaveAttribute("aria-expanded", "false");
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText("ops-scripts");
  await expect(rows.nth(1)).toContainText("Не се знае кой");
  await older.click();
  await expect(older).toHaveAttribute("aria-expanded", "true");
  await expect(log.locator("ul").first().locator("[data-event]")).toHaveCount(2);
  await expect(log.locator("ul").last().locator("[data-event]")).toHaveCount(11);
  await older.click();
  await expect(rows).toHaveCount(2);
  await log.getByRole("button", { name: "Покажи всичко (14)" }).click();
  await expect(rows).toHaveCount(14);
  await log.getByRole("button", { name: "Само проблемите" }).click();
  await expect(rows).toHaveCount(2);
});
